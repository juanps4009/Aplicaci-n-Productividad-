"use strict";
/* Lectura: el libro que el dueño está leyendo y en qué capítulo va, conectado con su resumen.
   Lógica pura (sin DOM ni red), probada con Node.

   Campos opcionales de un resumen (viajan con el libro; versiones anteriores los conservan sin tocarlos):
     reading: "" (sin empezar) · "reading" (leyendo) · "done" (terminado)
     chapter: capítulo en el que va (1..999)   chapters: total de capítulos (0 = no lo sabe)   doneAt: "AAAA-MM" */
(function (root) {
  const STATUSES = ["", "reading", "done"];
  const STATUS_LABEL = { "": "Sin empezar", reading: "Leyendo", done: "Terminado" };
  const MAX = 999, MAX_NOTE = 600;
  const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  const int = (v, min, max, def) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
  const pad = (n) => String(n).padStart(2, "0");
  const month = (now) => { const d = new Date(now); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };

  /* Datos de lectura saneados de un libro (nunca falla con datos viejos o dañados) */
  function info(b) {
    const status = STATUSES.includes(b && b.reading) ? b.reading : "";
    const chapters = int(b && b.chapters, 0, MAX, 0);
    const chapter = int(b && b.chapter, 1, chapters || MAX, 1);
    const doneAt = typeof (b && b.doneAt) === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(b.doneAt) ? b.doneAt : "";
    // capítulos ya leídos: los anteriores al actual (o todos si terminó)
    const pct = chapters ? Math.round(((status === "done" ? chapters : chapter - 1) / chapters) * 100) : null;
    return { status, chapter, chapters, doneAt, pct };
  }
  const monthText = (ym) => { const [y, m] = ym.split("-").map(Number); return `${MONTHS[m - 1]} ${y}`; };
  function progressText(b) {
    const r = info(b);
    if (r.status === "done") return r.doneAt ? `Terminado · ${monthText(r.doneAt)}` : "Terminado";
    if (r.status === "reading") return r.chapters ? `Capítulo ${r.chapter} de ${r.chapters}` : `Capítulo ${r.chapter}`;
    return "";
  }

  /* Cada cambio devuelve los campos a aplicar al libro (no lo modifica) */
  function setStatus(b, status, now) {
    if (!STATUSES.includes(status)) return null;
    const r = info(b);
    if (status === "done") return { reading: "done", doneAt: r.doneAt || month(now) };
    return { reading: status, doneAt: "" };
  }
  function step(b, delta) {
    const r = info(b);
    const chapter = Math.min(r.chapters || MAX, Math.max(1, r.chapter + int(delta, -MAX, MAX, 0)));
    return { chapter, reading: r.status === "done" ? "done" : "reading" };
  }
  function setTotal(b, total) {
    const chapters = int(total, 0, MAX, 0);
    const r = info(b);
    return { chapters, chapter: chapters ? Math.min(r.chapter, chapters) : r.chapter };
  }

  /* Guarda lo que dejó el capítulo actual dentro del resumen y pasa al siguiente.
     «Por bloques»: una línea nueva en el cuadro «Notas / Resumen por capítulos». «Libre»: un párrafo al final. */
  function addChapterNote(b, text, now, uid) {
    const t = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NOTE);
    const r = info(b);
    const out = {};
    if (t) {
      const line = `Capítulo ${r.chapter}: ${t}`;
      if (b.template === "free") out.doc = [...(Array.isArray(b.doc) ? b.doc : []), { id: uid, type: "p", text: line }];
      else out.notes = b.notes ? `${String(b.notes).replace(/\n+$/, "")}\n${line}` : line;
    }
    if (r.chapters && r.chapter >= r.chapters) Object.assign(out, { reading: "done", doneAt: r.doneAt || month(now) });
    else Object.assign(out, { chapter: r.chapter + 1, reading: "reading" });
    return out;
  }

  /* Capítulos dentro de un resumen. Las notas son una lista de bloques { type, text }: los renglones del cuadro «Notas»
     o los de la hoja libre. Un capítulo empieza en un renglón «Capítulo 5: …» o en un título «Capítulo 5»,
     y sigue hasta el próximo capítulo o título grande. Lo que no pertenece a ninguno queda en «rest». */
  const CAP = /^\s*cap(?:[ií]tulo|\.)?\s*(\d{1,3})\s*(?:[:.)–—-]\s*|$)/i, CAP_TITLE = /^\s*cap(?:[ií]tulo|\.)?\s*(\d{1,3})(?!\d)\s*[:.)–—-]?\s*/i;
  const isTitle = (x) => /^h\d$/.test(x.type || "");
  function chapters(blocks) {
    const found = new Map(), rest = [];
    let cur = null;
    (Array.isArray(blocks) ? blocks : []).forEach((x, i) => {
      const text = String(x.text || ""), m = (isTitle(x) ? CAP_TITLE : CAP).exec(text), n = m ? +m[1] : 0;
      if (n) {
        if (!found.has(n)) found.set(n, { n, lines: [] });
        cur = found.get(n);
        cur.lines.push({ i, skip: m[0].length });
      } else if (x.type === "h1") { cur = null; rest.push(i); }
      else if (cur) cur.lines.push({ i, skip: 0 });
      else rest.push(i);
    });
    const list = [...found.values()].sort((a, b) => a.n - b.n)
      .map((c) => ({ ...c, text: c.lines.map((l) => String(blocks[l.i].text || "").slice(l.skip)).join("\n").trim() }));
    return { list, rest };
  }

  /* Escribe (o borra, si va vacío) el resumen del capítulo n y devuelve la lista de bloques nueva.
     Solo toca lo que cambió: «change(bloque, desde, hasta, texto)» permite conservar el formato del resto del renglón. */
  const plainChange = (x, from, to, str) => ({ ...x, text: x.text.slice(0, from) + str + x.text.slice(to) });
  function setChapter(blocks, n, text, uid, change = plainChange) {
    const src = (Array.isArray(blocks) ? blocks : []).map((x) => ({ ...x, text: String(x.text || "") }));
    const t = String(text ?? "").replace(/\r/g, "").trim(), next = t ? t.split("\n").map((x) => x.trimEnd()) : [];
    const all = chapters(src).list, cap = all.find((c) => c.n === n), p = (str) => ({ id: uid(), type: "p", text: str });
    if (!cap) {
      if (!next.length) return src;
      const prev = all.filter((c) => c.n < n).pop(), later = all.find((c) => c.n > n), titled = all.length && isTitle(src[all[0].lines[0].i]);
      const fresh = titled ? [{ id: uid(), type: "h1", text: `Capítulo ${n}` }, ...next.map(p)] : [p(`Capítulo ${n}: ${next[0]}`), ...next.slice(1).map(p)];
      let at = later ? later.lines[0].i : src.length;
      if (prev) { at = prev.lines[prev.lines.length - 1].i + 1; }
      while (at > 0 && !src[at - 1].text.trim()) at--; // sin dejar renglones vacíos en medio
      src.splice(at, 0, ...fresh);
      return src;
    }
    // un título «Capítulo 5» solo no es texto: se conserva mientras haya resumen
    const only = (l) => isTitle(src[l.i]) && !src[l.i].text.slice(l.skip).trim();
    if (!next.length) { const gone = new Set(cap.lines.map((l) => l.i)); return src.filter((_, i) => !gone.has(i)); }
    const old = cap.lines.filter((l) => !only(l)), was = old.map((l) => src[l.i].text.slice(l.skip));
    const min = Math.min(was.length, next.length);
    let a = 0, b = 0;
    while (a < min && was[a] === next[a]) a++;
    while (b < min - Math.max(a, 1) && was[was.length - 1 - b] === next[next.length - 1 - b]) b++; // el primer renglón lleva el nombre del capítulo: nunca se quita
    const drop = new Set(), add = [], midOld = old.slice(a, old.length - b), midNew = next.slice(a, next.length - b);
    midOld.forEach((l, k) => {
      if (k >= midNew.length) { drop.add(l.i); return; }
      const x = src[l.i].text.slice(l.skip), y = midNew[k];
      let i = 0, j = 0;
      while (i < x.length && i < y.length && x[i] === y[i]) i++;
      while (j < x.length - i && j < y.length - i && x[x.length - 1 - j] === y[y.length - 1 - j]) j++;
      if (x !== y) src[l.i] = change(src[l.i], l.skip + i, l.skip + x.length - j, y.slice(i, y.length - j));
    });
    midNew.slice(midOld.length).forEach((str) => add.push(p(str)));
    const last = midOld.length ? midOld[Math.min(midOld.length, midNew.length) - 1]?.i : a ? old[a - 1].i : cap.lines[0].i;
    const out = [];
    src.forEach((x, i) => { if (!drop.has(i)) out.push(x); if (i === last) out.push(...add); });
    return out;
  }

  /* La frase que se destaca: la primera del cuadro «Citas», o la última cita de la hoja libre */
  function quote(b) {
    const q = b.template === "free" ? [...(b.doc || [])].reverse().find((x) => x.type === "quote" && String(x.text || "").trim())?.text
      : String(b.quotes || "").split("\n").find((x) => x.trim());
    return String(q || "").trim().replace(/^[“"«]+|[”"»]+$/g, "");
  }

  const reading = (books) => books.filter((b) => info(b).status === "reading");
  const counts = (books) => ({ reading: reading(books).length, done: books.filter((b) => info(b).status === "done").length });
  /* Filtro de la lista: "all" · "reading" · "done" */
  const filter = (books, f) => (f === "reading" || f === "done" ? books.filter((b) => info(b).status === f) : books);

  /* El libro en el que va: el último que tocó entre los que está leyendo */
  const current = (books) => reading(books).sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0))[0] || null;

  const api = { STATUSES, STATUS_LABEL, MAX, info, progressText, monthText, setStatus, step, setTotal, addChapterNote, chapters, setChapter, quote, reading, current, counts, filter };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Reading = api;
})(typeof self !== "undefined" ? self : this);

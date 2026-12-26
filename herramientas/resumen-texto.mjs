/* Texto de un resumen libre (el editor «Libre» de la app) ↔ un archivo de texto sencillo, parecido a Markdown.
   Lo usa herramientas/rutina.mjs en «resumen agregar» y «resumen ver». Lógica pura: se prueba con Node.

   Un bloque por línea (las líneas vacías no cuentan):
     # Título            ## Subtítulo          - Lista (también «* »)          > Cita          (lo demás es texto)
     Al final de la línea, {centro} o {derecha} cambia la alineación del bloque.
   Formato dentro del texto:
     **negrita**
     [texto]{rojo}                         color de letra
     [texto]{resaltado=amarillo}           color de resaltado
     [texto]{subrayado=azul}               subrayado de color
     [texto]{grande}                       tamaño: pequeño, grande o enorme
     [texto]{negrita morado enorme}        se pueden juntar, separados por espacios (y llevar **…** dentro)
   Colores: rojo, naranja, amarillo, verde, turquesa, azul, morado, rosa (la paleta de la app) o #rrggbb.
   Para escribir uno de los signos * [ ] { } \ tal cual, ponle \ delante. */
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const RT = require(join(dirname(fileURLToPath(import.meta.url)), "..", "richtext.js"));

export class FormatoError extends Error {}
const fail = (msg) => { throw new FormatoError(msg); };

const plain = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const COLOR_BY_NAME = Object.fromEntries(RT.COLORS.map((c) => [plain(c.name), c.hex]));
const NAME_BY_COLOR = Object.fromEntries(RT.COLORS.map((c) => [c.hex, plain(c.name)]));
const SIZE_BY_NAME = { pequeno: -1, pequena: -1, chico: -1, normal: 0, grande: 1, enorme: 2 };
const NAME_BY_SIZE = { "-1": "pequeño", "1": "grande", "2": "enorme" };
const ALIGN_BY_NAME = { centro: "center", centrado: "center", derecha: "right" };
const NAME_BY_ALIGN = { center: "centro", right: "derecha" };
const PREFIX = [["## ", "h2"], ["# ", "h1"], ["- ", "ul"], ["* ", "ul"], ["> ", "quote"]];
const PREFIX_OUT = { h1: "# ", h2: "## ", ul: "- ", quote: "> ", p: "" };
export const TYPES = ["h1", "h2", "p", "ul", "quote"];

function color(v, where) {
  const t = plain(v);
  if (COLOR_BY_NAME[t]) return COLOR_BY_NAME[t];
  if (/^#[0-9a-f]{6}$/.test(t)) return t;
  fail(`${where}: color desconocido «${v}». Usa ${RT.COLORS.map((c) => plain(c.name)).join(", ")} o #rrggbb.`);
}

/* «{rojo grande resaltado=amarillo}» → estilo de richtext.js */
function parseStyle(spec, where) {
  const st = {};
  for (const word of spec.trim().split(/\s+/).filter(Boolean)) {
    const [k, v] = word.includes("=") ? word.split("=", 2) : [null, word];
    const key = k === null ? null : plain(k);
    if (key === null) {
      const w = plain(v);
      if (w === "negrita") st.b = 1;
      else if (SIZE_BY_NAME[w] !== undefined) { if (SIZE_BY_NAME[w]) st.z = SIZE_BY_NAME[w]; }
      else st.c = color(v, where);
    } else if (key === "color" || key === "letra") st.c = color(v, where);
    else if (key === "resaltado" || key === "fondo") st.h = color(v, where);
    else if (key === "subrayado") st.u = color(v, where);
    else if (key === "tamano") {
      const z = SIZE_BY_NAME[plain(v)];
      if (z === undefined) fail(`${where}: tamaño desconocido «${v}». Usa pequeño, normal, grande o enorme.`);
      if (z) st.z = z;
    } else fail(`${where}: no entiendo «${word}». Usa color=…, resaltado=…, subrayado=…, tamaño=… o negrita.`);
  }
  return st;
}

/* Texto con **…** y […]{…} → { text, marks } */
export function parseInline(src, where = "Línea") {
  let text = "";
  const marks = [];
  let i = 0;
  const bold = [];   // posiciones de inicio de **…** abiertos
  const spans = [];  // posiciones de inicio de […] abiertos
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\" && i + 1 < src.length && "*[]{}\\".includes(src[i + 1])) { text += src[i + 1]; i += 2; continue; }
    if (ch === "*" && src[i + 1] === "*") {
      if (bold.length) marks.push({ s: bold.pop(), e: text.length, b: 1 }); else bold.push(text.length);
      i += 2; continue;
    }
    if (ch === "[") { spans.push(text.length); i++; continue; }
    if (ch === "]" && spans.length) {
      if (src[i + 1] !== "{") fail(`${where}: después de «]» falta el formato entre llaves, como [texto]{rojo}.`);
      const end = src.indexOf("}", i + 2);
      if (end < 0) fail(`${where}: falta cerrar la llave «}».`);
      const st = parseStyle(src.slice(i + 2, end), where);
      marks.push({ s: spans.pop(), e: text.length, ...st });
      i = end + 1; continue;
    }
    text += ch; i++;
  }
  if (bold.length) fail(`${where}: falta cerrar una negrita «**».`);
  if (spans.length) fail(`${where}: falta cerrar un «[».`);
  return { text, marks: RT.clean(text, marks) };
}

/* Archivo entero → bloques { type, text, marks?, align? } (sin id; los pone quien los guarda) */
export function parseDoc(src) {
  const blocks = [];
  String(src ?? "").replace(/\r\n?/g, "\n").split("\n").forEach((raw, n) => {
    let line = raw.replace(/\s+$/, "");
    if (!line.trim()) return;
    const where = `Línea ${n + 1}`;
    let align = "";
    const a = /\s*(?<!\\)\{\s*(centro|centrado|derecha)\s*\}$/i.exec(line);
    if (a) { align = ALIGN_BY_NAME[plain(a[1])]; line = line.slice(0, a.index); }
    let type = "p";
    if (/^\\[#>-]/.test(line)) line = line.slice(1); // «\# …», «\- …», «\> …»: texto normal que empieza con ese signo
    else for (const [p, t] of PREFIX) if (line.startsWith(p)) { type = t; line = line.slice(p.length); break; }
    const m = RT.trim(parseInline(line, where));
    if (!m.text) return;
    const b = { type, text: m.text };
    if (m.marks.length) b.marks = m.marks;
    if (align) b.align = align;
    blocks.push(b);
  });
  return blocks;
}

const escText = (s) => s.replace(/[\\*[\]{}]/g, (c) => "\\" + c);

function styleSpec(st) {
  const w = [];
  if (st.b) w.push("negrita");
  if (st.c) w.push(NAME_BY_COLOR[st.c] || st.c);
  if (st.h) w.push("resaltado=" + (NAME_BY_COLOR[st.h] || st.h));
  if (st.u) w.push("subrayado=" + (NAME_BY_COLOR[st.u] || st.u));
  if (st.z) w.push(NAME_BY_SIZE[st.z]);
  return w.join(" ");
}

/* { text, marks } → texto con **…** y […]{…} (lo contrario de parseInline) */
export function formatInline(text, marks) {
  text = String(text ?? "");
  const runs = [];
  const clean = RT.clean(text, marks);
  let pos = 0;
  for (const m of clean) {
    if (m.s > pos) runs.push([text.slice(pos, m.s), null]);
    const { s, e, ...st } = m;
    runs.push([text.slice(s, e), st]);
    pos = e;
  }
  if (pos < text.length) runs.push([text.slice(pos), null]);
  return runs.map(([seg, st]) => {
    const t = escText(seg);
    if (!st) return t;
    const keys = Object.keys(st);
    if (keys.length === 1 && st.b) return `**${t}**`;
    return `[${t}]{${styleSpec(st)}}`;
  }).join("");
}

/* Bloques → archivo (lo contrario de parseDoc) */
export function formatDoc(doc) {
  return (doc || []).filter((b) => b && String(b.text || "").trim()).map((b) => {
    const type = TYPES.includes(b.type) ? b.type : "p";
    let line = formatInline(b.text, b.marks);
    if (type === "p" && /^(#{1,2} |[-*] |> )/.test(line)) line = "\\" + line; // que no se lea como otro tipo
    const align = NAME_BY_ALIGN[RT.cleanAlign(b.align)];
    return PREFIX_OUT[type] + line + (align ? ` {${align}}` : "");
  }).join("\n");
}

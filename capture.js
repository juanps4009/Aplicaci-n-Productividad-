"use strict";
/* Captura rápida: un botón «Anotar» (y Ctrl+K o «/» en el computador) abre una hoja con un solo campo que entiende
   frases como «mañana 9am llamar a Ana !!» (quickparse.js), dice qué entendió y lo guarda donde corresponde:
   Pendientes, Rutina, Oportunidades o Ingresos (si la app ya los tiene). Usa las funciones de app.js (cargar después de app.js). */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const DOW = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
  const MON3 = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  const ICON = { x: '<path d="M7 7l10 10M17 7L7 17"/>', plus: '<path d="M12 5v14M5 12h14"/>' };
  const ic = (n) => `<svg viewBox="0 0 24 24" class="qc-i" aria-hidden="true">${ICON[n]}</svg>`;

  /* ---------- adaptador con app.js ---------- */
  const has = (name) => { try { return typeof eval(name) !== "undefined"; } catch { return false; } }; // eslint-disable-line no-eval
  const todayKey = () => QuickParse.dateKey(new Date());
  const KINDS = [
    { k: "task", label: "Pendiente", tab: "tasks", ok: () => has("state") && has("persistTasks") },
    { k: "routine", label: "Rutina", tab: "routine", ok: () => has("Routine") && has("commitRoutine") },
    { k: "opp", label: "Oportunidad", tab: "work", ok: () => has("Work") && has("commitRoutine") },
    { k: "income", label: "Ingreso", tab: "work", ok: () => has("Work") && typeof Work.addIncome === "function" },
  ];
  const money = (n) => "$ " + Math.round(n).toLocaleString("es-CO").replace(/,/g, ".");
  const kindOf = (k) => KINDS.find((x) => x.k === k);
  const rerender = (tab) => {
    if (tab === "tasks" && has("renderTasks")) renderTasks();
    if (tab === "routine" && has("renderRoutine")) renderRoutine();
    if (tab === "work" && has("renderWork")) renderWork();
    if (window.AppHooks && typeof AppHooks.render === "function") { try { AppHooks.render(); } catch (e) { console.warn(e); } }
  };
  const goTab = (tab) => { if (has("showTab")) showTab(tab); };

  function addTask(p, raw) {
    const due = p.due || (p.time || p.remind ? todayKey() : "");
    const task = { id: uid(), text: (p.title || raw).slice(0, 200), done: false, priority: p.priority || "medium", due, reminders: [] };
    if (p.time || p.remind) {
      const at = `${due}T${p.time || "09:00"}`;
      if (Reminders.localMs(at) > Date.now()) addReminder(task, { id: uid(), kind: "once", at, created: Date.now() });
    }
    state.tasks.unshift(task);
    persistTasks();
    if (has("runReminders")) runReminders();
    return { id: task.id, undo: () => { state.tasks = state.tasks.filter((t) => t.id !== task.id); persistTasks(); } };
  }
  function addRoutine(p, raw) {
    const rec = Routine.addItem(state.routine, { text: p.title || raw, freq: p.rec ? p.rec.freq : "daily", days: p.rec ? p.rec.days : [] }, Date.now(), uid());
    if (!rec) return null;
    commitRoutine(); rerender("routine");
    return { id: rec.id, undo: () => { Routine.removeItem(state.routine, rec.id); commitRoutine(); rerender("routine"); } };
  }
  function addOpp(p, raw) {
    const rec = Work.add(state.work, { title: p.title || raw, url: p.url, closes: p.closes || p.due, source: p.url ? "" : "Anotada a mano" }, Date.now(), uid());
    if (!rec) return null;
    commitRoutine(); rerender("work");
    return { id: rec.id, undo: () => { Work.remove(state.work, rec.id); commitRoutine(); rerender("work"); } };
  }
  function addIncome(p, raw) {
    if (!p.amount) return null;
    const rec = Work.addIncome(state.work, { client: p.title || "Cliente", amount: p.amount, date: p.due || todayKey(), type: p.itype || "claude" }, Date.now(), uid());
    if (!rec) return null;
    commitRoutine(); rerender("work");
    return { id: rec.id, undo: () => { state.work = state.work.filter((r) => r.id !== rec.id); commitRoutine(); rerender("work"); } };
  }
  const SAVE = { task: addTask, routine: addRoutine, opp: addOpp, income: addIncome };

  /* ---------- aviso con «Deshacer» (lo usa también swipe.js) ---------- */
  let toastTimer;
  function toast(msg, actionLabel, action) {
    if (actionLabel === "Deshacer" && typeof showUndo === "function") { showUndo(msg, action); return; } // el aviso de app.js, si existe
    let el = $("#qc-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "qc-toast"; el.className = "qc-toast"; el.setAttribute("role", "status");
      el.innerHTML = '<span></span><button type="button"></button>';
      document.body.append(el);
    }
    el.querySelector("span").textContent = msg;
    const b = el.querySelector("button");
    b.hidden = !actionLabel; b.textContent = actionLabel || "";
    b.onclick = () => { el.classList.remove("show"); if (action) action(); };
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 5000);
  }

  /* ---------- etiquetas ---------- */
  const parseKey = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  function dateLabel(s) {
    const d = parseKey(s), n = Math.round((d - parseKey(todayKey())) / 864e5);
    if (n === 0) return "Hoy"; if (n === 1) return "Mañana"; if (n === -1) return "Ayer";
    if (n > 1 && n < 7) return DOW[d.getDay()].charAt(0).toUpperCase() + DOW[d.getDay()].slice(1);
    return `${d.getDate()} ${MON3[d.getMonth()]}`;
  }
  function recLabel(rec) {
    if (!rec || rec.freq === "daily" && !rec.days.length) return "Cada día";
    if (rec.freq === "weekly") return "Cada semana"; if (rec.freq === "monthly") return "Cada mes";
    if (rec.days.join() === "1,2,3,4,5") return "Lunes a viernes"; if (rec.days.join() === "6,7") return "Fines de semana";
    return "Cada " + rec.days.map((d) => DOW[d % 7]).join(", ");
  }

  /* ---------- la hoja ---------- */
  const EXAMPLES = ["mañana 9am llamar a Ana !!", "cada lunes revisar ofertas en Workana", "viernes a las 4 entregar transcripción recuérdame", "oferta traductor remoto cierra el viernes"];
  const NOMBRE = { date: "la fecha", time: "la hora", rem: "el aviso", rut: "la repetición", money: "el monto", url: "el enlace" };
  let override = null, nivel = "", moviendo = false; // lo que se cambió a mano: destino y prioridad
  const sheet = document.createElement("div");
  sheet.id = "qc-sheet"; sheet.className = "sheet-backdrop qc-backdrop hidden";
  sheet.innerHTML = `<div class="sheet qc-sheet" role="dialog" aria-modal="true" aria-label="Anotar algo nuevo">
    <div id="qc-body"></div>
    <div class="qc-field"><textarea id="qc-input" class="qc-input" rows="1" aria-label="Qué quieres anotar" autocomplete="off" autocapitalize="sentences" enterkeyhint="done"></textarea>
      <button type="button" class="qc-save" id="qc-save" aria-label="Guardar">${ic("plus")}</button></div>
  </div>`;
  const fab = document.createElement("button");
  fab.type = "button"; fab.id = "qc-fab"; fab.className = "qc-fab";
  fab.setAttribute("aria-label", "Anotar algo nuevo");
  fab.innerHTML = `<span></span><kbd aria-hidden="true">/</kbd><i>${ic("plus")}</i>`;
  document.body.append(sheet, fab);
  const input = $("#qc-input", sheet), body = $("#qc-body", sheet), saveBtn = $("#qc-save", sheet);

  const isOpen = () => !sheet.classList.contains("hidden");
  function open(prefill = "") {
    override = null; nivel = ""; moviendo = false;
    input.value = prefill;
    if (typeof openSheet === "function") openSheet("#qc-sheet"); else sheet.classList.remove("hidden");
    update();
    requestAnimationFrame(() => { input.focus(); input.setSelectionRange(input.value.length, input.value.length); });
  }
  function close() {
    if (!isOpen()) return;
    if (typeof closeSheet === "function") closeSheet("#qc-sheet"); else sheet.classList.add("hidden");
    input.blur();
  }

  /* La frase leída, con lo que se haya cambiado a mano */
  function leer(raw) {
    const p = QuickParse.parse(raw), kind = override || p.kind, k = kindOf(kind);
    if (nivel) p.priority = nivel;
    return { p, kind: k && k.ok() ? kind : "task" };
  }
  function donde(p, kind) {
    const dia = (s) => dateLabel(s).toLowerCase();
    if (kind === "routine") return "Va a Rutina, " + recLabel(p.rec).toLowerCase();
    if (kind === "income") return p.amount ? `Va a Ingresos, ${money(p.amount)}, ${p.due ? dia(p.due) : "hoy"}${p.itype === "presencial" ? ", presencial" : ""}` : "Va a Ingresos. Falta el monto, por ejemplo $150.000";
    if (kind === "opp") return `Va a Oportunidades, ${p.closes || p.due ? "cierra " + dia(p.closes || p.due) : "sin fecha de cierre"}`;
    const hora = p.time || (p.remind ? "09:00" : "");
    return `Va a Pendientes, ${p.due || hora ? (p.due ? dia(p.due) : "hoy") : "sin fecha"}${hora ? ` a las ${Reminders.fmtHora(hora).replace(" ", "\u00a0")}` : ""}`;
  }

  function update() {
    const v = input.value;
    input.style.height = "auto"; input.style.height = input.scrollHeight + "px";
    saveBtn.disabled = !v.trim();
    if (!v.trim()) {
      body.innerHTML = `<p class="nota">Escribe como hablas. Toca un ejemplo</p>${EXAMPLES.map((x) => `<button type="button" class="qc-example" data-qc="example" data-v="${esc(x)}">${esc(x)}</button>`).join("")}`;
      return;
    }
    const { p, kind } = leer(v);
    const quitar = p.spans.filter((x) => NOMBRE[x.type]).map((x) => { const t = esc(v.slice(x.s, x.e).trim()); return `<button type="button" class="qc-quitar" data-qc="unspan" data-s="${x.s}" data-e="${x.e}" aria-label="Quitar ${NOMBRE[x.type]}: ${t}"><span>${t}</span>${ic("x")}</button>`; }).join("");
    body.innerHTML = `<div class="qc-destino"><p class="qc-preview" aria-live="polite"><strong>${esc(p.title || (kind === "task" ? v.trim() : "Sigue escribiendo"))}</strong><span>${esc(donde(p, kind))}</span></p>${moviendo ? "" : '<button type="button" class="accion" data-qc="mover" aria-label="Guardarlo en otro lugar">Cambiar</button>'}</div>
      ${moviendo ? `<div class="qc-mover" role="radiogroup" aria-label="Dónde se guarda">${KINDS.filter((x) => x.ok()).map((x) => `<button type="button" class="accion" role="radio" data-qc="kind" data-v="${x.k}" aria-checked="${x.k === kind}">${x.label}</button>`).join("")}</div>` : ""}
      ${kind === "task" ? `<div class="niveles seg" role="radiogroup" aria-label="Prioridad">${prioChipsHTML(p.priority || "medium", "anotar")}</div>` : ""}${quitar ? `<div class="qc-leido">${quitar}</div>` : ""}`;
  }

  function save() {
    const raw = input.value.trim();
    if (!raw) return;
    const { p, kind } = leer(raw);
    if (!p.title && kind !== "task") p.title = raw;
    let res = null;
    try { res = SAVE[kind](p, raw); } catch (e) { console.error(e); }
    if (!res) { toast(kind === "income" ? "Falta el monto. Escribe, por ejemplo, «cobré $150.000 Ana»." : "No se pudo guardar. Revisa el texto e inténtalo de nuevo."); return; }
    close();
    const tab = kindOf(kind).tab;
    const msg = kind === "task" ? `Añadido a Pendientes${p.due ? " · " + dateLabel(p.due).toLowerCase() : ""}${p.time ? " " + Reminders.fmtHora(p.time) : ""}`
      : kind === "routine" ? "Añadido a tu rutina · " + recLabel(p.rec).toLowerCase()
      : kind === "income" ? `Ingreso de ${money(p.amount)} guardado` : "Oferta guardada · por revisar";
    if (typeof state !== "undefined" && state.tab !== tab) goTab(tab);
    toast(msg, "Deshacer", () => { res.undo(); toast("Listo, no se guardó"); });
  }

  sheet.addEventListener("click", (e) => {
    if (e.target === sheet) { close(); return; }
    const n = e.target.closest(".prio-chip");
    if (n) { nivel = n.dataset.prio; update(); input.focus(); return; }
    const b = e.target.closest("[data-qc]");
    if (!b) return;
    if (b.dataset.qc === "mover") { moviendo = true; update(); $(".qc-mover [aria-checked=true]", body)?.focus({ preventScroll: true }); }
    if (b.dataset.qc === "example") { input.value = b.dataset.v; update(); input.focus(); }
    if (b.dataset.qc === "kind") { override = b.dataset.v; moviendo = false; update(); input.focus(); }
    if (b.dataset.qc === "unspan") {
      input.value = (input.value.slice(0, +b.dataset.s) + input.value.slice(+b.dataset.e)).replace(/\s{2,}/g, " ").replace(/^\s+/, "");
      update(); input.focus();
    }
  });
  body.addEventListener("mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); }); // elegir una opción no cierra el teclado
  input.addEventListener("input", () => { override = null; moviendo = false; update(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); save(); }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
  });
  saveBtn.addEventListener("click", save);
  fab.addEventListener("click", () => open());

  document.addEventListener("keydown", (e) => {
    if (document.body.classList.contains("widget-mode")) return; // el widget de escritorio es de solo lectura
    const t = document.activeElement;
    const typing = t && (/INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.isContentEditable);
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") { e.preventDefault(); isOpen() ? close() : open(); return; }
    if (!typing && e.key === "/" && !isOpen() && !document.querySelector(".sheet-backdrop:not(.hidden):not(body.con-ficha #task-menu), .page:not(.hidden)")) { // la ficha fija del computador no tapa nada
      e.preventDefault(); open(); }
  });

  function ejemplo(texto) { // el campo propone algo de la sección en la que estás
    fab.querySelector("span").textContent = input.placeholder = `Anotar: ${texto || "mañana comprar pan"}`;
  }
  if (typeof EJEMPLOS !== "undefined" && typeof state !== "undefined") ejemplo(EJEMPLOS[state.tab]);
  window.QuickCapture = { open, close, toast, ejemplo };
})();

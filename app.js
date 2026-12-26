"use strict";

/* ---------- Almacenamiento ---------- */
const APP_VERSION = "0.24.0-beta";

const KEYS = {
  tasks: "prod.tasks", books: "prod.books", filter: "prod.filter", tab: "prod.tab",
  settings: "prod.settings", collapsed: "prod.collapsed",
  remstate: "prod.remstate", sync: "prod.sync", tomb: "prod.tomb", routine: "prod.routine",
};

function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch { return fallback; }
}
let storageWarned = false;
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); storageWarned = false; }
  catch { /* almacenamiento lleno o bloqueado: se avisa una vez, sin detener la app */
    if (storageWarned || !document.body) return;
    storageWarned = true;
    const n = document.createElement("div");
    n.setAttribute("role", "alert");
    n.style.cssText = "position:fixed;left:1rem;right:1rem;top:calc(env(safe-area-inset-top) + 0.75rem);z-index:200;padding:0.75rem 1rem;border-radius:0.85rem;background:var(--danger);color:var(--on-danger);font-weight:600;cursor:pointer";
    n.textContent = "No se pudo guardar en este dispositivo: el espacio está lleno o bloqueado. Sincroniza o libera espacio para no perder cambios. (Toca para cerrar)";
    n.onclick = () => n.remove();
    document.body.append(n);
  }
}

/* El servidor solo conoce «tasks» y «books»: la rutina se sube como «books» con este prefijo en el id
   (el widget de Android ignora «books», y así no hay que cambiar nada en el servidor). */
const ROUTINE_PREFIX = "rt:";

const TYPE_FROM_ENTRY = { title: "h1", subtitle: "h2", text: "p" };
const migrateTask = (t) => {
  const task = { priority: "medium", due: "", reminders: [], ...t };
  if (!Array.isArray(task.reminders)) task.reminders = [];
  delete task.notified;
  if (!task.doc) { // formato antiguo: texto plano → bloques de texto
    task.doc = (task.notes || "").split("\n").filter((l) => l.trim()).map((l) => ({ id: uid(), type: "p", text: l }));
  }
  delete task.notes;
  return task;
};
const migrateBook = (b) => {
  const book = { ...b };
  if (!book.doc) {
    book.doc = (book.entries || []).map((e) => ({ id: e.id, type: TYPE_FROM_ENTRY[e.type] || "p", text: e.text }));
  }
  delete book.entries;
  return book;
};

/* Migra una lista guardada; un elemento dañado se descarta en vez de romper la app */
function loadList(key, migrate) {
  const raw = load(key, []);
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (!item || typeof item !== "object" || !item.id) return [];
    try { return [migrate(item)]; } catch { return []; }
  });
}

const state = {
  // Migración: tareas de la v1 no tenían prioridad, fecha ni aviso
  tasks: loadList(KEYS.tasks, migrateTask),
  books: loadList(KEYS.books, migrateBook),
  routine: [],             // rutina: ítems, marcas por periodo y comentarios semanales (se llena con setRoutine)
  work: [],                // trabajo: oportunidades (viajan por el mismo canal que la rutina)
  workAll: false,          // en «Trabajo», mostrar también las descartadas
  workView: "opps",        // en «Trabajo»: "opps" (oportunidades) o "income" (ingresos)
  incMonth: null,          // mes que se mira en Ingresos, "AAAA-MM" (null = el actual)
  routineOther: [],        // registros de ese canal que esta versión no entiende: se conservan y sincronizan sin tocarlos
  routineView: "today",    // "today" o "week" (resumen semanal)
  bookFilter: "all",       // lista de resúmenes: "all", "reading" o "done"
  chapterBook: null,       // libro cuyo capítulo se está resumiendo (hoja «Resumir capítulo»)
  routineWeek: null,       // semana que se mira en el resumen (null = la actual)
  routineEdit: false,      // modo «editar rutina»
  filter: load(KEYS.filter, "all"),
  tab: load(KEYS.tab, "tasks"),
  settings: { theme: "", estilo: "sobrio", priorityStyle: "dot", groupBy: "date", notifyHere: true, ...load(KEYS.settings, {}) },
  remState: load(KEYS.remstate, {}),   // qué avisos ya sonaron EN ESTE dispositivo (no se sincroniza)
  sync: { code: "", space: "", lastSeq: 0, lastPushAt: 0, ...load(KEYS.sync, {}) },
  tombs: load(KEYS.tomb, []),          // borrados pendientes de propagar
  collapsed: { done: true, ...load(KEYS.collapsed, {}) },
  newPriority: "medium",
  editing: new Set(),      // ids de resúmenes en edición
  openBook: null,          // id del resumen abierto a página completa
  drafts: new Map(),       // copias de trabajo de los resúmenes en edición
  remTask: null,           // tarea abierta en la hoja de recordatorios
  remDraft: null,          // recordatorio que se está creando
  menuTask: null,          // tarea del menú ⋮
  notesTask: null,         // tarea abierta en notas
  editingTask: null,       // id de tarea en edición
};

/* Reparte los registros del canal de la rutina: la rutina (saneada) a state.routine, oportunidades e ingresos a state.work
   y lo que esta versión no entiende a routineOther */
function setRoutine(all) {
  state.routine = [];
  state.work = [];
  state.routineOther = [];
  (Array.isArray(all) ? all : []).forEach((r) => {
    const c = Routine.clean(r), w = c ? null : Work.clean(r);
    if (c) state.routine.push(c);
    else if (w) state.work.push(w);
    else if (r && typeof r === "object" && typeof r.id === "string" && r.id) state.routineOther.push(r);
  });
}
const routineAll = () => [...state.routine, ...state.work, ...state.routineOther];
setRoutine(load(KEYS.routine, []));

/* Migraciones de datos guardados por versiones anteriores */
(function migrateStorage() {
  const st = state.settings;
  if (st.estilo !== "vivo" && st.estilo !== "sobrio") st.estilo = "sobrio";
  if (!st.serverUrl && st.pushUrl) st.serverUrl = st.pushUrl; // antes la dirección era solo para avisos
  delete st.pushUrl;
  // La rutina viaja por el servidor como «resúmenes» con id "rt:…"; una versión anterior pudo guardarlos como libros
  const strays = state.books.filter((b) => typeof b.id === "string" && b.id.startsWith(ROUTINE_PREFIX));
  if (strays.length) {
    state.books = state.books.filter((b) => !strays.includes(b));
    strays.forEach((b) => {
      const rec = Routine.clean({ ...b, id: b.id.slice(ROUTINE_PREFIX.length) });
      if (rec && !state.routine.some((r) => r.id === rec.id)) state.routine.push(rec);
    });
  }
  state.tasks.forEach((t) => t.reminders.forEach((r) => { // el estado de avisos pasa a ser local de cada dispositivo
    if (r.lastFired !== undefined || r.acked !== undefined) {
      if (!state.remState[r.id]) state.remState[r.id] = { lastFired: r.lastFired || 0, acked: !!r.acked };
      delete r.lastFired; delete r.acked;
    }
  }));
})();

function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
const APP = window.APP_CONFIG || {};
/* Servidor efectivo: el propio del usuario (avanzado) o el de la app, sin que nadie cree nada */
const serverUrl = () => state.settings.serverUrl || APP.server || "";
const tracker = Sync.newTracker();
// Pendientes de subir: se guardan con los datos de sincronización para no perderlos al recargar
if (state.sync.dirty && typeof state.sync.dirty === "object") tracker.dirty = state.sync.dirty;
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

/* Atributo de alineación (centro/derecha) para un párrafo o campo; nada si va a la izquierda */
const alignAttr = (a) => (RT.cleanAlign(a) ? ` data-align="${RT.cleanAlign(a)}"` : "");

function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}


/* ---------- Tema (claro / oscuro con interruptor) y aspecto (Sobrio / Vivo) ---------- */
const hostTheme = document.documentElement.dataset.theme || ""; // el visor de betas puede fijar uno
function initTheme() { // la primera vez toma el tema del sistema y queda fijo
  if (state.settings.theme === "light" || state.settings.theme === "dark") return;
  state.settings.theme = hostTheme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  save(KEYS.settings, state.settings);
}
function applyTheme() {
  const dark = state.settings.theme === "dark";
  const vivo = state.settings.estilo === "vivo";
  document.documentElement.dataset.theme = state.settings.theme;
  document.documentElement.dataset.estilo = vivo ? "vivo" : "sobrio";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? (vivo ? "#0b0d13" : "#0d0f14") : (vivo ? "#f7f5f0" : "#f3f4f6");
}

/* ---------- Diálogo de confirmación propio (confirm() no funciona en todos los visores) ---------- */
function askConfirm(message, okLabel = "Eliminar") {
  return new Promise((resolve) => {
    $("#confirm-msg").textContent = message;
    $("#confirm-ok").textContent = okLabel;
    const box = $("#confirm");
    box.classList.remove("hidden");
    const done = (v) => { box.classList.add("hidden"); box.onclick = null; resolve(v); };
    $("#confirm-ok").onclick = () => done(true);
    $("#confirm-cancel").onclick = () => done(false);
    box.onclick = (e) => { if (e.target === box) done(false); };
  });
}

/* ---------- Navegación ---------- */
const TITLES = { home: "Inicio", tasks: "Pendientes", routine: "Rutina", work: "Trabajo", books: "Resúmenes" };
const HEADER_ICONS = {
  edit: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="var(--icon-stroke, 2)" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="var(--icon-stroke, 2)" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
};

function renderHeaderActions() {
  const box = $("#header-tab-actions");
  const editingRoutine = state.tab === "routine" && state.routineView === "today" && state.routineEdit;
  document.body.classList.toggle("rt-editing", editingRoutine);
  if (!box) return;
  if (state.tab === "routine") {
    box.innerHTML = editingRoutine
      ? `<button type="button" class="header-text-btn" data-action="rt-edit">Listo</button>`
      : `<button type="button" class="icon-btn" data-action="rt-edit" aria-label="Editar rutina">${HEADER_ICONS.edit}</button>`;
  } else if (state.tab === "work") {
    box.innerHTML = state.workView === "income"
      ? `<button type="button" class="header-add-btn" data-action="inc-add" aria-label="Añadir ingreso">${HEADER_ICONS.plus}<span class="header-add-label">Añadir ingreso</span></button>`
      : `<button type="button" class="header-add-btn" data-action="wk-add" aria-label="Añadir oportunidad">${HEADER_ICONS.plus}<span class="header-add-label">Añadir oportunidad</span></button>`;
  } else if (state.tab === "books") {
    box.innerHTML = `<button type="button" id="new-book" class="header-add-btn" data-action="bk-add" aria-label="Nuevo resumen">${HEADER_ICONS.plus}<span class="header-add-label">Nuevo resumen</span></button>`;
  } else {
    box.innerHTML = "";
  }
}

$("#header-tab-actions")?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  switch (btn.dataset.action) {
    case "rt-edit":
      if (state.routineView === "week") { state.routineView = "today"; state.routineEdit = true; }
      else state.routineEdit = !state.routineEdit;
      renderRoutine();
      break;
    case "wk-add": openWorkSheet(null); break;
    case "inc-add": openIncomeSheet(null); break;
    case "bk-add": createNewBook(); break;
  }
});

function showTab(tab) {
  if (!TITLES[tab]) tab = "tasks";
  state.tab = tab;
  save(KEYS.tab, tab);
  document.body.dataset.tab = tab;
  $("#tab-home").classList.toggle("hidden", tab !== "home");
  $("#tab-tasks").classList.toggle("hidden", tab !== "tasks");
  $("#tab-routine").classList.toggle("hidden", tab !== "routine");
  $("#tab-books").classList.toggle("hidden", tab !== "books");
  $("#tab-work").classList.toggle("hidden", tab !== "work");
  if (tab === "routine") renderRoutine();
  if (tab === "work") renderWork();
  $$(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  const eb = $("#page-eyebrow");
  if (eb && tab !== "home") { eb.classList.add("hidden"); eb.textContent = ""; }
  $("#page-title").textContent = TITLES[tab];
  if (typeof renderHome === "function") { if (tab === "home") renderHome(); else homeKeep.clear(); }
  $("#open-filter")?.classList.add("hidden");
  renderHeaderActions();
  window.scrollTo(0, 0);
}

$$(".nav-btn").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));

/* ---------- Pendientes ---------- */
const PRIORITIES = [
  { key: "high", label: "Alta" },
  { key: "medium", label: "Media" },
  { key: "low", label: "Baja" },
];
const PRIO_RANK = { high: 0, medium: 1, low: 2 };

const pad = (n) => String(n).padStart(2, "0");
function dateStr(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
const today = () => dateStr(new Date());

function dueLabel(due) {
  if (!due) return "";
  const t = new Date(today() + "T00:00:00");
  const diff = Math.round((new Date(due + "T00:00:00") - t) / 86400000);
  if (diff === 0) return "Hoy";
  if (diff === 1) return "Mañana";
  if (diff === -1) return "Ayer";
  return new Date(due + "T00:00:00").toLocaleDateString("es", { day: "numeric", month: "short", year: diff < -300 || diff > 300 ? "numeric" : undefined }).replace(/\./g, "");
}

function prioChipsHTML(selected, name) {
  return PRIORITIES.map((p) => `
    <button type="button" class="prio-chip ${p.key === selected ? "active" : ""}" data-prio="${p.key}"
            role="radio" aria-checked="${p.key === selected}" ${name ? `data-for="${name}"` : ""}>
      <span class="dot"></span>${p.label}
    </button>`).join("");
}

const NOTEBOOK_ICON = `<svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6z"/><path d="M6 3v18M10 8h5M10 12h5M10 16h3"/></svg>`;
const MORE_ICON = `<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.75"/><circle cx="12" cy="12" r="1.75"/><circle cx="19" cy="12" r="1.75"/></svg>`;

const metaSvg = (name, d) => `<svg class="meta-i" data-i="${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const META_ICON = {
  cal: metaSvg("cal", "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM16 3v4M8 3v4M3 10h18"),
  bell: metaSvg("bell", "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0"),
};

function taskHTML(t) {
  if (state.editingTask === t.id) {
    return `
    <li class="task-item editing" data-id="${t.id}" data-prio="${t.priority}">
      <div class="field rt-edit rt-line" contenteditable="true" role="textbox" data-edit="text" data-max="200" data-ph="Texto de la tarea" aria-label="Texto de la tarea" spellcheck="true"${alignAttr(t.align)}>${RT.toHTML(t.text, t.marks)}</div>
      <div class="flex flex-wrap items-center gap-2">
        <div class="prio-chips" role="radiogroup" data-edit="prio" data-value="${t.priority}">${prioChipsHTML(t.priority, "edit")}</div>
        <input type="date" class="field due-field" data-edit="due" value="${esc(t.due)}" aria-label="Fecha límite">
      </div>
      <div class="flex gap-2">
        <button data-action="cancel-task" class="btn-secondary flex-1">Cancelar</button>
        <button data-action="save-task" class="btn-primary flex-1">Guardar</button>
      </div>
    </li>`;
  }
  const overdue = t.due && !t.done && t.due < today();
  const hasNotes = (t.doc || []).some((b) => b.text.trim());
  const next = t.done ? null : Reminders.nextFires(t, Date.now(), 60, 1, deviceId())[0];
  const dueTxt = t.due ? (overdue ? `Vencida · ${dueLabel(t.due)}` : dueLabel(t.due)) : "";
  const remTxt = next ? `${META_ICON.bell}${Reminders.fmtStamp(next.ms)}` : "";
  const meta = [dueTxt, remTxt].filter(Boolean).join(" · ");
  const prioLabel = PRIORITIES.find((p) => p.key === t.priority)?.label ?? "";
  return `
    <li class="task-item ${t.done ? "done" : ""}" data-id="${t.id}" data-prio="${t.priority}">
      <input type="checkbox" ${t.done ? "checked" : ""} aria-label="Completada">
      <div class="task-main">
        <div class="task-text"${alignAttr(t.align)}>${RT.toHTML(t.text, t.marks)}</div>
        ${meta ? `<div class="due-label ${overdue ? "overdue" : ""}">${meta}</div>` : ""}
      </div>
      <span class="dot" aria-label="Prioridad ${prioLabel}"></span>
      <button class="icon-btn task-notes-btn ${hasNotes ? "has-notes" : ""}" data-action="notes-task" aria-label="Notas de la tarea">${NOTEBOOK_ICON}</button>
      <button class="icon-btn task-more-btn" data-action="menu-task" aria-label="Más opciones">${MORE_ICON}</button>
    </li>`;
}

function sortTasks(list) {
  return [...list].sort((a, b) =>
    (a.due || "9999") < (b.due || "9999") ? -1 : (a.due || "9999") > (b.due || "9999") ? 1
      : PRIO_RANK[a.priority] - PRIO_RANK[b.priority]);
}

function buildGroups(active) {
  const now = today();
  if (state.settings.groupBy === "priority") {
    return PRIORITIES.map((p) => ({ key: p.key, label: p.label, tasks: sortTasks(active.filter((t) => t.priority === p.key)) }));
  }
  return [
    { key: "overdue", label: "Vencidas", cls: "overdue", tasks: sortTasks(active.filter((t) => t.due && t.due < now)) },
    { key: "today", label: "Hoy", tasks: sortTasks(active.filter((t) => t.due === now)) },
    { key: "upcoming", label: "Próximas", tasks: sortTasks(active.filter((t) => t.due > now)) },
    { key: "nodate", label: "Sin fecha", tasks: sortTasks(active.filter((t) => !t.due)) },
  ];
}

function groupHTML(g, forceOpen) {
  const collapsed = !forceOpen && !!state.collapsed[g.key];
  return `
    <section class="group ${collapsed ? "collapsed" : ""}" data-group="${g.key}">
      <button class="group-head ${g.cls || ""}" data-action="toggle-group" aria-expanded="${!collapsed}">
        <span>${g.label}</span><span class="count">${g.tasks.length}</span><span class="chevron">▾</span>
      </button>
      ${collapsed ? "" : `<ul class="group-list">${g.tasks.map(taskHTML).join("")}</ul>${g.extra || ""}`}
    </section>`;
}

function renderTasks() {
  document.body.classList.toggle("style-border", state.settings.priorityStyle === "border");
  $$("#filters button").forEach((b) => b.classList.toggle("active", b.dataset.filter === state.filter));
  $$("#task-filter button").forEach((b) => {
    const on = b.dataset.filter === state.filter;
    b.classList.toggle("active", on);
    b.setAttribute("aria-checked", String(on));
  });
  $("#filter-badge").classList.toggle("hidden", state.filter === "all");

  const active = state.tasks.filter((t) => !t.done);
  const done = state.tasks.filter((t) => t.done);
  const groups = [];

  if (state.filter !== "done") {
    groups.push(...buildGroups(active).filter((g) => g.tasks.length));
  }
  if (state.filter !== "pending" && done.length) {
    groups.push({
      key: "done", label: "Completadas", cls: "", tasks: done,
      extra: `<button class="clear-done" data-action="clear-done">Borrar completadas</button>`,
    });
  }

  $("#task-groups").innerHTML = groups.map((g) => groupHTML(g, g.key === "done" && state.filter === "done")).join("");
  const emptyEl = $("#task-empty");
  emptyEl.classList.toggle("hidden", groups.length > 0);
  if (!groups.length) {
    emptyEl.innerHTML = state.filter === "done"
      ? `<span>Todavía no hay tareas hechas.</span>`
      : `<span>Nada pendiente.</span><span aria-hidden="true">·</span><button type="button" class="link-accent" data-action="task-qc">Anotar algo</button>`;
  }
  $("#task-counter").textContent = "";
  $("#new-priority").innerHTML = prioChipsHTML(state.newPriority, "new");
  renderAttention();
  renderWidget();
  if (typeof renderHome === "function") { renderTaskProgress(); renderHome(); }
}

/* Modo widget de escritorio (#widget): ventana pequeña con solo los pendientes, de solo lectura */
const WIDGET_MODE = location.hash.startsWith("#widget");
function renderWidget() {
  if (!WIDGET_MODE) return;
  const list = state.tasks.filter((t) => !t.done);
  const now = today();
  const rows = sortTasks(list).map((t) => {
    const overdue = t.due && t.due < now;
    return `<li class="widget-item" role="button" data-id="${esc(t.id)}" data-prio="${esc(t.priority)}" tabindex="0">
      <span class="dot"></span>
      <div class="task-main"><div class="task-text">${RT.toHTML(t.text, t.marks)}</div>
      ${t.due ? `<div class="due-label ${overdue ? "overdue" : ""}">${dueLabel(t.due)}</div>` : ""}</div></li>`;
  }).join("");
  const overdueCount = list.filter((t) => t.due && t.due < now).length;
  $("#widget-view").innerHTML = `
    <div class="widget-head"><strong>Pendientes · <span class="${overdueCount ? "overdue" : ""}">${list.length}</span></strong>
      <button class="icon-btn" data-widget="open" aria-label="Abrir la app completa" title="Abrir la app completa">↗</button></div>
    ${rows ? `<ul class="widget-list">${rows}</ul>` : `<p class="muted widget-empty">Sin pendientes 🎉<br><small>¿No ves tus tareas? Toca ↗ y conecta la sincronización.</small></p>`}`;
}
if (WIDGET_MODE) {
  document.body.classList.add("widget-mode");
  $("#widget-view").classList.remove("hidden");
  // dentro de la ventana sin marco del escritorio (WebView2): el encabezado sirve para arrastrarla
  const host = window.chrome && window.chrome.webview;
  if (host) {
    document.body.classList.add("widget-frameless");
    let dragging = false;
    $("#widget-view").addEventListener("mousedown", (e) => {
      if (e.button !== 0 || !e.target.closest(".widget-head") || e.target.closest("button")) return;
      dragging = true;
      host.postMessage(`drag:start:${e.screenX},${e.screenY}`);
    });
    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      if (e.buttons === 0) dragging = false; // soltó el botón fuera de la ventana
      else host.postMessage(`drag:move:${e.screenX},${e.screenY}`);
    });
    window.addEventListener("mouseup", () => { dragging = false; });
  }
  const openFull = (hash) => window.open(location.pathname + location.search + hash, "_blank");
  $("#widget-view").addEventListener("click", (e) => {
    if (e.target.closest("[data-widget=open]")) return openFull("");
    const li = e.target.closest(".widget-item");
    if (li) openFull("#task=" + encodeURIComponent(li.dataset.id));
  });
  $("#widget-view").addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("widget-item")) e.target.click();
  });
  // la app principal (otra ventana) guardó cambios: traerlos al instante
  window.addEventListener("storage", (e) => {
    if (e.key === KEYS.settings) {
      state.settings = { theme: "", estilo: "sobrio", priorityStyle: "dot", groupBy: "date", notifyHere: true, ...load(KEYS.settings, {}) };
      if (state.settings.estilo !== "vivo" && state.settings.estilo !== "sobrio") state.settings.estilo = "sobrio";
      applyTheme();
      renderTasks();
      return;
    }
    if (e.key !== KEYS.tasks) return;
    state.tasks = loadList(KEYS.tasks, migrateTask);
    renderTasks();
  });
}

/* Guardar = estampar cambios (para sincronizar) + persistir + programar subidas */
function commitTasks() {
  Sync.stampChanges("tasks", state.tasks, tracker, state.tombs, Date.now());
  save(KEYS.tasks, state.tasks);
  save(KEYS.tomb, state.tombs);
  saveSync();
  schedulePushSync();
  scheduleSync();
}
function commitBooks() {
  Sync.stampChanges("books", state.books, tracker, state.tombs, Date.now());
  save(KEYS.books, state.books);
  save(KEYS.tomb, state.tombs);
  saveSync();
  scheduleSync();
}
function persistTasks() { commitTasks(); renderTasks(); }

$("#task-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("#task-input");
  const { text, marks } = RT.trim(RE.getLine(input));
  if (!text) return;
  const task = {
    id: uid(), text, done: false, priority: state.newPriority,
    due: $("#task-due").value, reminders: [],
  };
  if (marks.length) task.marks = marks;
  if (RE.getAlign(input)) task.align = RE.getAlign(input);
  state.tasks.unshift(task);
  RE.clearLine(input);
  $("#task-due").value = "";
  renderQuickDue();
  persistTasks();
  runReminders();
});

/* Enter en un campo de texto de una línea: añadir tarea, guardar la edición o pasar al siguiente campo */
document.addEventListener("rt-enter", (e) => {
  const el = e.target;
  if (el.id === "task-input") $("#task-form").requestSubmit();
  else if (el.dataset.edit === "text") el.closest("li")?.querySelector("[data-action='save-task']")?.click();
  else if (el.dataset.field === "title") $('#book-detail [data-field="author"]')?.focus();
});

$("#new-priority").addEventListener("click", (e) => {
  const chip = e.target.closest("[data-prio]");
  if (!chip) return;
  state.newPriority = chip.dataset.prio;
  $("#new-priority").innerHTML = prioChipsHTML(state.newPriority, "new");
});

/* Hojas emergentes: se cierran tocando el fondo */
function openSheet(id) { $(id).classList.remove("hidden"); registrarCapa(id); }
function closeSheet(id) { $(id).classList.add("hidden"); soltarCapa(id); }

/* Capas superpuestas (hojas y páginas): cada una añade una entrada al historial para que
   Atrás de Android y Escape la cierren en vez de salir de la app, y al cerrar devuelven el foco. */
const capas = [];              // ids abiertos con entrada en el historial, la última es la de arriba
const focoCapa = new Map();    // id -> elemento que tenía el foco al abrir
let ignorarPop = 0;            // popstate causados por nuestro propio history.back() al cerrar por la interfaz
let enPop = false;             // estamos cerrando desde el manejador de popstate
let capasPendientes = [];      // capas abiertas mientras un history.back() propio aún no terminó
function registrarCapa(id) {
  if (capas.includes(id)) return;
  capas.push(id);
  focoCapa.set(id, document.activeElement);
  const el = $(id);
  (el.getAttribute("role") === "dialog" ? el : el.querySelector('[role="dialog"]'))?.setAttribute("aria-modal", "true");
  if (ignorarPop) capasPendientes.push(id); // el historial se está moviendo: se añade al terminar
  else history.pushState({ capa: id }, "");
}
function soltarCapa(id) {
  const i = capas.indexOf(id);
  if (i < 0) return;
  capas.splice(i, 1);
  capasPendientes = capasPendientes.filter((x) => x !== id);
  const foco = focoCapa.get(id);
  focoCapa.delete(id);
  if (foco && foco.isConnected && typeof foco.focus === "function") foco.focus({ preventScroll: true });
  if (!enPop && history.state && history.state.capa === id) { ignorarPop++; history.back(); }
}
/* La MISMA función de cierre que usa la interfaz para cada capa (guarda borradores, etc.) */
function cerrarLibroActual() {
  const id = state.openBook;
  if (id && state.editing.has(id)) { // «Listo»: guardar y terminar la edición
    const book = state.books.find((b) => b.id === id);
    saveBookDraft(id);
    endEdit(id);
    if (book && book.isNew) { state.books = state.books.filter((b) => b.id !== id); state.openBook = null; }
    renderBooks();
  } else closeBook();
}
function cerrarCapa(id) {
  if (id === "#notes-page") closeNotes();
  else if (id === "#book-page") cerrarLibroActual();
  else if (id === "#routine-sheet") closeRoutineSheet();
  else if (id === "#work-sheet") closeWorkSheet();
  else if (id === "#work-status") { closeSheet(id); workStatusId = null; }
  else if (id === "#chapter-sheet") closeChapterSheet();
  else if (id === "#claude-sheet") { if (typeof endClaudeCall === "function") endClaudeCall(""); closeSheet(id); } // Atrás durante una llamada: cuelga
  else closeSheet(id);
  soltarCapa(id); // por si la función de cierre no lo hizo
}
function cerrarCapaSuperior() {
  const id = capas[capas.length - 1];
  if (!id) return false;
  cerrarCapa(id);
  return true;
}
window.addEventListener("popstate", () => {
  if (ignorarPop) {
    if (--ignorarPop === 0) { // terminó nuestro history.back(): añadir las capas que se abrieron mientras tanto
      const pend = capasPendientes; capasPendientes = [];
      pend.forEach((id) => { if (capas.includes(id)) history.pushState({ capa: id }, ""); });
    }
    return;
  }
  enPop = true; // Atrás ya sacó la entrada del historial: cerrar sin volver a llamar a history.back()
  try { cerrarCapaSuperior(); } finally { enPop = false; }
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  const bmenu = $("#book-menu");
  if (bmenu && !bmenu.classList.contains("hidden")) { e.preventDefault(); closeBookMenu(); return; }
  if (!capas.length) return;
  const menu = $("#slash-menu");
  if (menu && !menu.classList.contains("hidden")) return; // el menú «/» se cierra solo con Escape
  const aviso = $("#confirm");
  if (aviso && !aviso.classList.contains("hidden")) return; // un aviso de confirmación va por encima
  e.preventDefault();
  cerrarCapaSuperior();
});
["#filter-sheet", "#task-menu"].forEach((id) =>
  $(id).addEventListener("click", (e) => { if (e.target === $(id)) closeSheet(id); }));

$("#open-filter").addEventListener("click", () => openSheet("#filter-sheet"));
$("#filters").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-filter]");
  if (!btn) return;
  state.filter = btn.dataset.filter;
  save(KEYS.filter, state.filter);
  closeSheet("#filter-sheet");
  renderTasks();
});
$("#task-filter")?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-filter]");
  if (!btn) return;
  state.filter = btn.dataset.filter;
  save(KEYS.filter, state.filter);
  renderTasks();
});
$("#task-empty")?.addEventListener("click", (e) => {
  if (!e.target.closest("[data-action='task-qc']")) return;
  if (window.QuickCapture && !matchMedia("(min-width: 1024px)").matches) QuickCapture.open();
  else $("#task-input")?.focus();
});

$("#menu-edit").addEventListener("click", () => {
  state.editingTask = state.menuTask;
  closeSheet("#task-menu");
  renderTasks();
});
$("#menu-notes").addEventListener("click", () => {
  const task = state.tasks.find((t) => t.id === state.menuTask);
  closeSheet("#task-menu");
  if (task) openNotes(task);
});
$("#menu-delete").addEventListener("click", () => {
  const before = state.tasks;
  state.tasks = state.tasks.filter((t) => t.id !== state.menuTask);
  closeSheet("#task-menu");
  persistTasks();
  showUndo("Tarea eliminada", () => restoreTasks(before));
});
$("#menu-postpone").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-postpone]");
  const task = btn && state.tasks.find((t) => t.id === state.menuTask);
  if (!task) return;
  closeSheet("#task-menu");
  postponeTask(task, btn.dataset.postpone === "" ? null : +btn.dataset.postpone);
});

/* Fecha a N días de hoy (N = null: sin fecha) */
function daysFromToday(n) {
  if (n == null) return "";
  const d = new Date();
  d.setDate(d.getDate() + n);
  return dateStr(d);
}
function postponeTask(task, days) {
  const prev = task.due || "";
  task.due = daysFromToday(days);
  persistTasks();
  runReminders();
  showUndo(task.due ? `Pasada a ${dueLabel(task.due).toLowerCase()}` : "Sin fecha", () => {
    task.due = prev;
    persistTasks();
    runReminders();
  });
}
/* Vuelve a poner las tareas quitadas, en su sitio (conserva lo añadido mientras tanto) */
function restoreTasks(before) {
  const ids = new Set(before.map((t) => t.id));
  const cur = new Map(state.tasks.map((t) => [t.id, t]));
  state.tasks = [...state.tasks.filter((t) => !ids.has(t.id)), ...before.map((t) => cur.get(t.id) || t)];
  persistTasks();
}

/* Aviso abajo con «Deshacer» durante unos segundos */
let undoTimer = null;
function showUndo(message, onUndo, ms = 5000) {
  const box = $("#undo-toast");
  $("#undo-msg").textContent = message;
  box.classList.remove("hidden");
  clearTimeout(undoTimer);
  const hide = () => { box.classList.add("hidden"); $("#undo-btn").onclick = null; };
  $("#undo-btn").onclick = () => { clearTimeout(undoTimer); hide(); onUndo(); };
  undoTimer = setTimeout(hide, ms);
}

$("#quick-due").addEventListener("click", (e) => {
  const chip = e.target.closest("[data-quick]");
  if (!chip) return;
  const due = daysFromToday(+chip.dataset.quick);
  $("#task-due").value = $("#task-due").value === due ? "" : due;
  renderQuickDue();
});
$("#task-due").addEventListener("input", () => renderQuickDue());
function renderQuickDue() {
  $$("#quick-due [data-quick]").forEach((b) => b.classList.toggle("active", $("#task-due").value === daysFromToday(+b.dataset.quick)));
}


$("#task-groups").addEventListener("click", (e) => {
  const chip = e.target.closest(".prio-chip[data-for='edit']");
  if (chip) {
    const box = chip.closest("[data-edit='prio']");
    box.dataset.value = chip.dataset.prio;
    box.innerHTML = prioChipsHTML(chip.dataset.prio, "edit");
    return;
  }
  const btn = e.target.closest("[data-action]");
  if (!btn) {
    const main = e.target.closest(".task-main");
    const li = main && !e.target.closest("a, button, input, [contenteditable='true']") && main.closest("li[data-id]:not(.editing)");
    const task = li && state.tasks.find((t) => t.id === li.dataset.id);
    if (task) {
      state.menuTask = task.id;
      $("#task-menu-title").textContent = task.text;
      openSheet("#task-menu");
    }
    return;
  }
  const li = btn.closest("li[data-id]");
  const task = li && state.tasks.find((t) => t.id === li.dataset.id);

  switch (btn.dataset.action) {
    case "toggle-group": {
      const key = btn.closest("[data-group]").dataset.group;
      state.collapsed[key] = !state.collapsed[key];
      save(KEYS.collapsed, state.collapsed);
      renderTasks();
      break;
    }
    case "clear-done": {
      const n = state.tasks.filter((t) => t.done).length;
      askConfirm(`¿Borrar ${n} tarea${n === 1 ? "" : "s"} completada${n === 1 ? "" : "s"}?`, "Borrar").then((ok) => {
        if (!ok) return;
        const before = state.tasks;
        state.tasks = state.tasks.filter((t) => !t.done);
        persistTasks();
        showUndo(`${n} tarea${n === 1 ? "" : "s"} borrada${n === 1 ? "" : "s"}`, () => restoreTasks(before));
      });
      break;
    }
    case "menu-task":
      if (task) {
        state.menuTask = task.id;
        $("#task-menu-title").textContent = task.text;
        openSheet("#task-menu");
      }
      break;
    case "notes-task":
      if (task) openNotes(task);
      break;
    case "cancel-task":
      state.editingTask = null;
      renderTasks();
      scheduleSync(500);
      break;
    case "save-task": {
      if (!task) break;
      const field = li.querySelector("[data-edit='text']");
      const { text, marks } = RT.trim(RE.getLine(field));
      if (!text) break;
      if (RE.getAlign(field)) task.align = RE.getAlign(field); else delete task.align;
      const due = li.querySelector("[data-edit='due']").value;
      task.text = text;
      if (marks.length) task.marks = marks; else delete task.marks;
      task.due = due;
      task.priority = li.querySelector("[data-edit='prio']").dataset.value;
      state.editingTask = null;
      persistTasks();
      runReminders();
      break;
    }
  }
});

$("#task-groups").addEventListener("change", (e) => {
  const li = e.target.closest("li[data-id]");
  const task = li && state.tasks.find((t) => t.id === li.dataset.id);
  if (!task || e.target.type !== "checkbox") return;
  task.done = e.target.checked;
  if (task.done && state.settings.estilo === "vivo" && navigator.vibrate) navigator.vibrate(8);
  persistTasks();
});

/* ---------- Ajustes ---------- */
let codeShown = false;
let notifyBlockedNote = false;

function renderSettings() {
  $("#app-version").textContent = `Versión ${APP_VERSION}`;
  $$(".seg[data-setting]").forEach((seg) => {
    const current = state.settings[seg.dataset.setting];
    seg.querySelectorAll("button").forEach((b) => {
      const on = b.dataset.value === current;
      b.classList.toggle("active", on);
      b.setAttribute("aria-checked", String(on));
    });
  });
  $("#theme-switch").setAttribute("aria-checked", String(state.settings.theme === "dark"));

  const hasNotif = "Notification" in window;
  const permDenied = hasNotif && Notification.permission === "denied";
  if (permDenied && state.settings.notifyHere) {
    state.settings.notifyHere = false;
    save(KEYS.settings, state.settings);
  }
  const notifyOn = !!state.settings.notifyHere && !permDenied;
  $("#notify-switch").setAttribute("aria-checked", String(notifyOn));
  const noteEl = $("#notify-note");
  if (noteEl) {
    if (permDenied || notifyBlockedNote) {
      noteEl.textContent = "Bloqueado por el navegador. Actívalo en el candado de la barra de direcciones.";
      noteEl.classList.remove("hidden");
    } else if (!hasNotif) {
      noteEl.textContent = "Este navegador no admite notificaciones.";
      noteEl.classList.remove("hidden");
    } else {
      noteEl.textContent = "";
      noteEl.classList.add("hidden");
    }
  }

  const push = $("#push-switch");
  push.setAttribute("aria-checked", String(!!state.settings.pushOn));
  push.disabled = pushStatus.kind === "busy" || (!notifyOn && !state.settings.pushOn);
  $("#push-row")?.classList.toggle("is-dimmed", !notifyOn);
  const ps = $("#push-status");
  ps.textContent = pushStatus.text || (state.settings.pushOn ? "Activo" : serverUrl()
    ? "Apagado: los avisos solo suenan con la app abierta."
    : "Necesita tu servidor (abajo). Sin él, los avisos suenan con la app abierta.");
  ps.classList.toggle("rem-error", pushStatus.kind === "error");

  if (document.activeElement !== $("#server-url")) $("#server-url").value = state.settings.serverUrl || "";
  const adv = $("#server-adv");
  if (!APP.server) { adv.open = true; $("#sync-card").open = true; } // sin servidor de la app, esta es la única forma de conectarse
  $("#server-connect").textContent = state.settings.serverUrl ? "Guardar dirección" : "Conectar";
  $("#server-reset").classList.toggle("hidden", !(state.settings.serverUrl && APP.server));
  const ss = $("#server-status");
  ss.textContent = serverStatus.text || (state.settings.serverUrl ? "Usando tu servidor." : APP.server ? "Usando el servidor de la app." : "Sin servidor: todo funciona, pero solo en este dispositivo.");
  ss.classList.toggle("rem-error", serverStatus.kind === "error");
  renderSyncBody();
  renderWidgetBlock();
  renderSyncIcon();
}

$("#open-settings").addEventListener("click", () => { codeShown = false; renderSettings(); openSheet("#settings"); });
$("#open-sync").addEventListener("click", () => { // atajo desde la cabecera: abre Ajustes en la tarjeta de sincronización
  codeShown = false;
  renderSettings();
  $("#sync-card").open = true;
  openSheet("#settings");
  $("#sync-card").scrollIntoView({ block: "start" });
});
$("#close-settings").addEventListener("click", () => { codeShown = false; closeSheet("#settings"); });
$("#settings").addEventListener("click", (e) => { if (e.target.id === "settings") { codeShown = false; closeSheet("#settings"); } });

$$(".seg[data-setting]").forEach((seg) => seg.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-value]");
  if (!b) return;
  state.settings[seg.dataset.setting] = b.dataset.value;
  save(KEYS.settings, state.settings);
  applyTheme();
  renderSettings();
  renderTasks();
}));

$("#theme-switch").addEventListener("click", () => {
  state.settings.theme = state.settings.theme === "dark" ? "light" : "dark";
  save(KEYS.settings, state.settings);
  applyTheme();
  renderSettings();
});

$("#notify-switch").addEventListener("click", async () => {
  if (state.settings.notifyHere) {
    state.settings.notifyHere = false;
    notifyBlockedNote = false;
  } else if ("Notification" in window) {
    if (Notification.permission === "default") {
      try { await Notification.requestPermission(); } catch { /* sin soporte */ }
    }
    if (Notification.permission === "denied") {
      state.settings.notifyHere = false;
      notifyBlockedNote = true;
    } else {
      state.settings.notifyHere = true;
      notifyBlockedNote = false;
    }
  } else {
    state.settings.notifyHere = true;
  }
  save(KEYS.settings, state.settings);
  schedulePushSync();
  renderSettings();
  runReminders();
});

/* ---------- Recordatorios por tarea ---------- */
const PLAN_KINDS = [
  { kind: "once", label: "Fecha y hora" },
  { kind: "before", label: "Antes del vencimiento" },
  { kind: "daily", label: "Todos los días" },
  { kind: "weekly", label: "Cada semana" },
  { kind: "every", label: "Cada X horas" },
];
const WEEKDAY_CHIPS = [[1, "L"], [2, "M"], [3, "X"], [4, "J"], [5, "V"], [6, "S"], [0, "D"]];
const pad2 = (n) => String(n).padStart(2, "0");
const toInputValue = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
/* Un recordatorio creado aquí empieza a contar desde su creación (no dispara lo anterior) */
function addReminder(task, rem) {
  task.reminders.push(rem);
  state.remState[rem.id] = { lastFired: rem.created, acked: true };
  save(KEYS.remstate, state.remState);
}
const remTask = () => state.tasks.find((t) => t.id === state.remTask);
const toMinutes = (hm) => { const [h, m] = (hm || "0:0").split(":").map(Number); return h * 60 + m; };

function defaultDraft(task, kind) {
  const d = { kind, time: "09:00", weekday: 1, days: 1, everyHours: 2, winFrom: "08:00", winTo: "20:00", error: "" };
  if (kind === "once") { // por defecto: 2 días antes del vencimiento a las 3 pm, o mañana a las 9 am
    let t = task.due ? Reminders.localMs(`${task.due}T15:00`) - 2 * Reminders.DAY : 0;
    if (t <= Date.now()) { const x = new Date(Date.now() + Reminders.DAY); x.setHours(9, 0, 0, 0); t = x.getTime(); }
    d.at = toInputValue(t);
  }
  return d;
}

function readDraftFields() {
  const d = state.remDraft;
  if (!d) return;
  const val = (id) => document.querySelector(id)?.value;
  if (val("#rem-at") !== undefined) d.at = val("#rem-at");
  if (val("#rem-time") !== undefined) d.time = val("#rem-time");
  if (val("#rem-days") !== undefined) d.days = Number(val("#rem-days"));
  if (val("#rem-every") !== undefined) d.everyHours = Number(val("#rem-every"));
  if (val("#rem-from") !== undefined) d.winFrom = val("#rem-from");
  if (val("#rem-to") !== undefined) d.winTo = val("#rem-to");
}

function draftFormHTML(task, d) {
  const chips = PLAN_KINDS.map((p) => {
    const off = p.kind === "before" && !task.due;
    return `<button type="button" class="plan-chip ${d.kind === p.kind ? "active" : ""}" data-action="rem-kind" data-kind="${p.kind}" ${off ? 'disabled title="La tarea no tiene fecha límite"' : ""}>${p.label}</button>`;
  }).join("");
  const timeField = `<label class="setting-label" for="rem-time">Hora</label><input id="rem-time" type="time" class="field" value="${d.time}">`;
  let fields = "";
  if (d.kind === "once") fields = `<label class="setting-label" for="rem-at">Cuándo</label><input id="rem-at" type="datetime-local" class="field" value="${d.at}">`;
  if (d.kind === "before") fields = `
    <label class="setting-label" for="rem-days">Avisar</label>
    <select id="rem-days" class="field">${[0, 1, 2, 3, 7].map((n) => `<option value="${n}" ${d.days === n ? "selected" : ""}>${n === 0 ? "El mismo día del vencimiento" : `${n} día${n === 1 ? "" : "s"} antes`}</option>`).join("")}</select>${timeField}`;
  if (d.kind === "daily") fields = timeField;
  if (d.kind === "weekly") fields = `
    <p class="setting-label">Día de la semana</p>
    <div class="day-chips">${WEEKDAY_CHIPS.map(([n, l]) => `<button type="button" class="day-chip ${d.weekday === n ? "active" : ""}" data-action="rem-day" data-day="${n}" aria-label="${Reminders.DAYS_ES[n]}">${l}</button>`).join("")}</div>${timeField}`;
  if (d.kind === "every") fields = `
    <label class="setting-label" for="rem-every">Repetir</label>
    <select id="rem-every" class="field">${[1, 2, 3, 4, 6, 8].map((n) => `<option value="${n}" ${d.everyHours === n ? "selected" : ""}>Cada ${n} hora${n === 1 ? "" : "s"}</option>`).join("")}</select>
    <div class="flex gap-2">
      <div class="flex-1"><label class="setting-label" for="rem-from">Desde</label><input id="rem-from" type="time" class="field" value="${d.winFrom}"></div>
      <div class="flex-1"><label class="setting-label" for="rem-to">Hasta</label><input id="rem-to" type="time" class="field" value="${d.winTo}"></div>
    </div>
    <p class="muted text-xs">Se repite dentro de ese horario hasta que completes la tarea.</p>`;
  return `
    <div class="rem-form">
      <div class="plan-chips">${chips}</div>
      <div class="rem-fields">${fields}</div>
      ${d.error ? `<p class="rem-error" role="alert">${esc(d.error)}</p>` : ""}
      <div class="flex gap-2">
        <button data-action="rem-cancel" class="btn-secondary flex-1 py-3">Cancelar</button>
        <button data-action="rem-save" class="btn-primary flex-1 py-3">Guardar</button>
      </div>
    </div>`;
}

function permissionNote() {
  if (!("Notification" in window)) return `<p class="muted mt-3 text-xs">Este navegador no permite notificaciones; verás los avisos dentro de la app.</p>`;
  if (Notification.permission === "denied") return `<p class="rem-error mt-3 text-xs">Las notificaciones están bloqueadas. Actívalas en los ajustes del navegador o de la app instalada para recibir avisos.</p>`;
  if (Notification.permission === "default") return `<p class="muted mt-3 text-xs">Al guardar te pediremos permiso para enviar notificaciones.</p>`;
  return "";
}

function renderReminderSheet() {
  const task = remTask();
  if (!task) return;
  $("#rem-title").textContent = task.text;
  const rows = task.reminders.filter((r) => !r.onlyDevice || r.onlyDevice === deviceId()).map((rem) => {
    const nx = Reminders.nextFires({ ...task, done: false, reminders: [rem] }, Date.now(), 60, 1, deviceId())[0];
    return `
      <div class="rem-row">
        <div class="min-w-0"><b>${esc(Reminders.describe(rem))}</b><small>${nx ? `Próximo: ${Reminders.fmtStamp(nx.ms)}` : "Sin próximos avisos"}</small></div>
        <button class="icon-btn danger" data-action="rem-del" data-id="${rem.id}" aria-label="Quitar recordatorio">✕</button>
      </div>`;
  }).join("");
  const d = state.remDraft;
  $("#rem-body").innerHTML =
    (rows || `<p class="muted text-sm">Esta tarea aún no tiene recordatorios.</p>`) +
    (d ? draftFormHTML(task, d) : `<button class="btn-secondary mt-3 w-full py-3" data-action="rem-add">+ Añadir recordatorio</button>`) +
    permissionNote();
}

function closeReminders() {
  state.remDraft = null;
  state.remTask = null;
  closeSheet("#reminder-sheet");
}

async function saveDraft() {
  readDraftFields();
  const d = state.remDraft, task = remTask();
  if (!d || !task) return;
  const fail = (msg) => { d.error = msg; renderReminderSheet(); };
  const rem = { id: uid(), kind: d.kind, created: Date.now() };
  if (d.kind !== "once" && d.kind !== "every" && !d.time) return fail("Elige una hora.");
  if (d.kind === "once") {
    if (!d.at) return fail("Elige fecha y hora.");
    if (Reminders.localMs(d.at) <= Date.now()) return fail("Esa fecha y hora ya pasó. Elige una futura.");
    rem.at = d.at;
  } else if (d.kind === "before") {
    Object.assign(rem, { days: d.days, time: d.time });
    if (!Reminders.occurrences(rem, task, Date.now(), Date.now() + 400 * Reminders.DAY).length) {
      return fail("Ese aviso ya quedó en el pasado. Prueba con menos días de anticipación.");
    }
  } else if (d.kind === "daily") rem.time = d.time;
  else if (d.kind === "weekly") Object.assign(rem, { weekday: d.weekday, time: d.time });
  else if (d.kind === "every") {
    if (!d.winFrom || !d.winTo || toMinutes(d.winFrom) >= toMinutes(d.winTo)) return fail("La hora final debe ser después de la inicial.");
    Object.assign(rem, { everyHours: d.everyHours, winFrom: d.winFrom, winTo: d.winTo });
  }
  // el permiso se pide dentro del toque del usuario
  if ("Notification" in window && Notification.permission === "default") {
    try { await Notification.requestPermission(); } catch { /* sin soporte */ }
  }
  addReminder(task, rem);
  state.remDraft = null;
  persistTasks();
  renderReminderSheet();
  renderSettings();
  runReminders();
}

$("#menu-remind").addEventListener("click", () => {
  state.remTask = state.menuTask;
  state.remDraft = null;
  closeSheet("#task-menu");
  renderReminderSheet();
  openSheet("#reminder-sheet");
});
$("#rem-close").addEventListener("click", closeReminders);
$("#reminder-sheet").addEventListener("click", (e) => {
  if (e.target.id === "reminder-sheet") return closeReminders();
  const btn = e.target.closest("[data-action]");
  const task = remTask();
  if (!btn || !task) return;
  switch (btn.dataset.action) {
    case "rem-add": state.remDraft = defaultDraft(task, "once"); renderReminderSheet(); break;
    case "rem-kind":
      if (state.remDraft.kind !== btn.dataset.kind) state.remDraft = defaultDraft(task, btn.dataset.kind);
      renderReminderSheet();
      break;
    case "rem-day": readDraftFields(); state.remDraft.weekday = Number(btn.dataset.day); renderReminderSheet(); break;
    case "rem-cancel": state.remDraft = null; renderReminderSheet(); break;
    case "rem-save": saveDraft(); break;
    case "rem-del":
      task.reminders = task.reminders.filter((r) => r.id !== btn.dataset.id);
      persistTasks();
      renderReminderSheet();
      break;
  }
});

/* Avisos por atender: recordatorios que ya sonaron (o se perdieron con la app cerrada), una fila por tarea */
const pendingOf = (task) => task.reminders.filter((r) => { const st = state.remState[r.id]; return st && st.lastFired && !st.acked; });

function renderAttention() {
  const items = state.tasks
    .filter((t) => !t.done && pendingOf(t).length)
    .map((task) => ({ task, last: Math.max(...pendingOf(task).map((r) => state.remState[r.id].lastFired)) }))
    .sort((a, b) => b.last - a.last);
  const box = $("#attention");
  box.classList.toggle("hidden", !items.length);
  box.innerHTML = items.map(({ task, last }) => `
    <div class="att-row" data-task="${task.id}">
      <div class="min-w-0"><b>🔔 ${RT.toHTML(task.text, task.marks)}</b><small>Sonó ${Reminders.fmtStamp(last)}</small></div>
      <div class="att-actions">
        <button data-action="att-snooze" data-min="10">10 min</button>
        <button data-action="att-snooze" data-min="60">1 h</button>
        <button data-action="att-tomorrow">Mañana</button>
        <button data-action="att-ok">Listo</button>
      </div>
    </div>`).join("");
}

function acknowledge(task) {
  const pending = pendingOf(task);
  pending.forEach((r) => { state.remState[r.id].acked = true; });
  task.reminders = task.reminders.filter((r) => !(pending.includes(r) && r.kind === "once"));
  save(KEYS.remstate, state.remState);
}

$("#attention").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action]");
  const row = btn && btn.closest("[data-task]");
  const task = row && state.tasks.find((t) => t.id === row.dataset.task);
  if (!task) return;
  const action = btn.dataset.action;
  acknowledge(task);
  if (action === "att-snooze" || action === "att-tomorrow") {
    let at;
    if (action === "att-tomorrow") { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); at = d.getTime(); }
    else at = Math.ceil((Date.now() + Number(btn.dataset.min) * 60000) / 60000) * 60000;
    addReminder(task, { id: uid(), kind: "once", atMs: at, created: Date.now(), auto: true, onlyDevice: deviceId() }); // solo suena en este dispositivo
  }
  persistTasks();
});

/* Planificador local: dispara lo que ya tocaba (la app abierta, en segundo plano reciente o al abrirla) */
async function showNotice(title, body, tag) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const opts = { body, tag, icon: "icons/icon-192.png", badge: "icons/icon-192.png" };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) return await reg.showNotification(title, opts);
  } catch { /* sin service worker: usar la API directa */ }
  try { new Notification(title, opts); } catch { /* algunos móviles exigen service worker */ }
}

function runReminders() {
  const now = Date.now();
  const dev = deviceId();
  let changed = false;
  state.tasks.forEach((task) => {
    task.reminders.forEach((rem) => { // visto por primera vez aquí (p. ej. llegó por sincronización): empieza desde ahora
      if (!state.remState[rem.id]) { state.remState[rem.id] = { lastFired: now, acked: true }; changed = true; }
    });
    Reminders.dueFires(task, now, state.remState, dev).forEach(({ rem, ms }) => {
      const st = state.remState[rem.id];
      st.lastFired = ms;
      st.acked = !state.settings.notifyHere; // sin avisos en este dispositivo: se descartan en silencio
      changed = true;
      if (state.settings.notifyHere && now - ms <= 3 * 60000) { // si se perdió hace rato, solo queda en "avisos por atender"
        showNotice(task.text, task.due ? `Vence ${dueLabel(task.due)}` : "Recordatorio", `r-${rem.id}-${ms}`);
      }
    });
  });
  if (changed) {
    const live = new Set(state.tasks.flatMap((t) => t.reminders.map((r) => r.id)));
    Object.keys(state.remState).forEach((id) => { if (!live.has(id)) delete state.remState[id]; });
    save(KEYS.remstate, state.remState);
    renderTasks();
  }
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) { runReminders(); schedulePushSync(); scheduleSync(200); return; }
  flushEdits(); // al ocultar o cerrar la app: guardar lo que esté a medio escribir y subirlo ya
  clearTimeout(syncTimer);
  syncNow();
});
window.addEventListener("pagehide", () => { flushEdits(); });
// Al volver a la ventana, al recuperar la conexión o al restaurar la página: traer lo nuevo enseguida
["focus", "online", "pageshow"].forEach((ev) => window.addEventListener(ev, () => { if (!document.hidden) scheduleSync(200); }));

/* ---------- Avisos con la app cerrada (servidor de avisos / push) ---------- */
/* La app le manda al servidor los próximos avisos; el servidor los entrega a la hora exacta aunque
   la app esté cerrada. Ver worker/README.md. Sin servidor configurado todo sigue funcionando en local. */
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const b64uToBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
let pushStatus = { kind: "idle", text: "" };
let pushTimer = null;

/* Clave por dispositivo para cifrar el texto de los avisos que pasan por el servidor.
   Se guarda también en IndexedDB para que el service worker pueda descifrarlos con la app cerrada. */
function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("prod-keys", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbPut(key, value) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").put(value, key);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => reject(tx.error);
  });
}
async function pushCryptoKey() {
  if (!state.settings.pushKey) {
    state.settings.pushKey = Sync.b64u.enc(crypto.getRandomValues(new Uint8Array(32)));
    save(KEYS.settings, state.settings);
  }
  const raw = Sync.b64u.dec(state.settings.pushKey);
  await idbPut("pushKey", raw);
  return Sync.importRawKey(raw);
}

function deviceId() {
  if (!state.settings.deviceId) {
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    state.settings.deviceId = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
    save(KEYS.settings, state.settings);
  }
  return state.settings.deviceId;
}

function setPushStatus(kind, text) { pushStatus = { kind, text }; renderSettings(); }

async function pushGet(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`El servidor respondió ${res.status}`);
  return res.json();
}

async function enablePush() {
  const url = serverUrl();
  if (!url) return setPushStatus("error", "No hay servidor configurado. Conecta uno en «Servidor propio (avanzado)».");
  if (!pushSupported()) return setPushStatus("error", "Este navegador no admite avisos con la app cerrada. Instala la app desde su dirección web.");
  setPushStatus("busy", "Conectando…");
  try {
    if (Notification.permission === "default") await Notification.requestPermission();
    if (Notification.permission !== "granted") throw new Error("Falta el permiso de notificaciones. Actívalo en los ajustes del navegador.");
    const { publicKey } = await pushGet(`${url}/vapid`);
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && state.settings.vapidKey !== publicKey) { await sub.unsubscribe(); sub = null; } // servidor nuevo: otra clave
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(publicKey) });
    await pushCryptoKey();
    Object.assign(state.settings, { pushOn: true, vapidKey: publicKey });
    save(KEYS.settings, state.settings);
    await syncPush();
  } catch (err) {
    const msg = err && err.name === "TypeError" ? "No pude conectar con esa dirección. Revisa que sea correcta." : (err && err.message) || "Error desconocido";
    setPushStatus("error", msg);
  }
}

async function disablePush() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
    if (serverUrl()) {
      await fetch(`${serverUrl()}/unsync`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ device: deviceId() }) }).catch(() => {});
    }
  } catch { /* ya estaba desactivado */ }
  state.settings.pushOn = false;
  save(KEYS.settings, state.settings);
  setPushStatus("idle", "");
}

function schedulePushSync() {
  if (!state.settings.pushOn) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(syncPush, 1500);
}

async function syncPush() {
  const { pushOn } = state.settings;
  const server = serverUrl();
  if (!pushOn || !server) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) throw new Error("La suscripción se perdió. Desactiva y vuelve a activar los avisos.");
    const now = Date.now();
    const items = [];
    const pk = await pushCryptoKey();
    for (const task of (state.settings.notifyHere ? state.tasks : [])) {
      for (const { ms, remId } of Reminders.nextFires(task, now, 14, 100, deviceId())) {
        const tag = `r-${remId}-${ms}`;
        const text = JSON.stringify({ t: task.text.slice(0, 120), b: task.due ? `Vence ${dueLabel(task.due)}` : "Recordatorio" });
        items.push({ id: `${remId}:${ms}`, fireAt: ms, title: await Sync.encryptText(pk, text, tag), body: "", tag }); // el servidor no puede leer el texto
      }
    }
    items.sort((a, b) => a.fireAt - b.fireAt);
    items.length = Math.min(items.length, 300);
    const res = await fetch(`${server}/sync`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device: deviceId(), subscription: sub.toJSON(), items }),
    });
    if (!res.ok) throw new Error(`El servidor respondió ${res.status}`);
    setPushStatus("ok", `Activo · ${items.length} aviso${items.length === 1 ? "" : "s"} programado${items.length === 1 ? "" : "s"} · sincronizado ${new Date(now).toLocaleTimeString("es", { hour: "numeric", minute: "2-digit" })}`);
  } catch (err) {
    setPushStatus("error", (err && err.name === "TypeError") ? "Sin conexión con el servidor; se reintentará al abrir la app." : err.message);
  }
}

$("#push-switch").addEventListener("click", () => (state.settings.pushOn ? disablePush() : enablePush()));

/* ---------- Servidor y sincronización entre dispositivos ---------- */
let serverStatus = { kind: "idle", text: "" };
let syncInfo = { kind: "idle", text: "", at: 0 };
let syncTimer = null, syncing = false, syncFails = 0, qrOpen = false;

const syncLinked = () => !!(serverUrl() && state.sync.space);
const saveSync = () => { state.sync.dirty = tracker.dirty; save(KEYS.sync, state.sync); };

async function connectServer() {
  const url = $("#server-url").value.trim().replace(/\/+$/, "");
  const fail = (text) => { serverStatus = { kind: "error", text }; renderSettings(); };
  if (!/^https:\/\/[^/]+/.test(url)) return fail("Escribe la dirección completa, empezando con https://");
  serverStatus = { kind: "busy", text: "Conectando…" };
  renderSettings();
  try {
    const res = await fetch(`${url}/`);
    const txt = await res.text();
    if (!res.ok || !txt.includes("funcionando")) return fail("Esa dirección no responde como tu servidor de avisos.");
    if (state.settings.serverUrl !== url) { // servidor distinto: hay que volver a subir todo
      state.settings.serverUrl = url;
      Object.assign(state.sync, { lastSeq: 0, lastPushAt: 0 });
      saveSync();
      save(KEYS.settings, state.settings);
    }
    serverStatus = { kind: "ok", text: "Conectado" };
    renderSettings();
    scheduleSync(0);
  } catch (err) {
    fail(err && err.name === "TypeError" ? "No pude conectar. Revisa que la dirección sea correcta." : (err && err.message) || "Error desconocido");
  }
}
$("#server-connect").addEventListener("click", connectServer);
$("#server-reset").addEventListener("click", () => {
  delete state.settings.serverUrl;
  Object.assign(state.sync, { lastSeq: 0, lastPushAt: 0 });
  saveSync();
  save(KEYS.settings, state.settings);
  serverStatus = { kind: "idle", text: "" };
  renderSettings();
  scheduleSync(0);
});

function agoText(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  return m < 1 ? "hace un momento" : m < 60 ? `hace ${m} min` : `hace ${Math.floor(m / 60)} h`;
}

function qrSvg() {
  const url = `${location.origin}${location.pathname}#sync=${state.sync.code}&server=${encodeURIComponent(serverUrl())}`;
  const qr = qrcode(0, "M");
  qr.addData(url);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

function renderSyncBody() {
  const box = $("#sync-body");
  const typed = $("#sync-code-in") ? $("#sync-code-in").value : "";
  if (!serverUrl()) {
    box.innerHTML = `<p class="setting-note">No hay servidor configurado. Conecta uno en «Servidor propio (avanzado)», más abajo. Sin servidor, tus datos solo viven en este dispositivo.</p>`;
    return;
  }
  if (!state.sync.space) {
    box.innerHTML = `
      <div class="sync-unlinked">
        <p class="setting-note">Usa el mismo código en tu celular y tu computador. Tus datos se cifran en tu dispositivo: nadie más puede leerlos.</p>
        <button type="button" class="btn-secondary" data-action="sync-create">Crear código nuevo</button>
        <input id="sync-code-in" class="field" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX" aria-label="Código de sincronización" value="${esc(typed)}">
        <button type="button" class="btn-secondary" data-action="sync-join">Unirme con este código</button>
        ${syncInfo.kind === "error" ? `<p class="setting-note rem-error" role="alert">${esc(syncInfo.text)}</p>` : ""}
      </div>`;
    return;
  }
  const status = syncInfo.kind === "busy" ? "Sincronizando…"
    : syncInfo.kind === "ok" ? `Sincronizado ${agoText(syncInfo.at)} · ${state.tasks.length} tarea${state.tasks.length === 1 ? "" : "s"} · ${state.books.filter((b) => !b.isNew).length} resumen${state.books.length === 1 ? "" : "es"}`
      : syncInfo.text || "Conectado";
  const formatted = Sync.formatCode(state.sync.code);
  const masked = "••••-••••-••••-••••-••••";
  box.innerHTML = `
    <div class="sync-row-item">
      <span class="setting-label">Estado</span>
      <span class="sync-state-val ${syncInfo.kind === "error" ? "rem-error" : ""}" role="status" aria-live="polite">${esc(status)}</span>
    </div>
    <div class="sync-row-item">
      <div class="setting-text">
        <span class="setting-label">Código</span>
        <span class="code-box ${codeShown ? "" : "is-masked"}" aria-label="${codeShown ? `Código ${formatted}` : "Código oculto"}">${codeShown ? formatted : masked}</span>
      </div>
      <button type="button" class="link-accent" data-action="sync-show" aria-pressed="${codeShown}">${codeShown ? "Ocultar" : "Mostrar"}</button>
    </div>
    <div class="sync-btn-row">
      <button type="button" class="btn-secondary" data-action="sync-copy">Copiar</button>
      <button type="button" class="btn-secondary" data-action="sync-qr" aria-expanded="${qrOpen}">${qrOpen ? "Ocultar QR" : "Código QR"}</button>
      <button type="button" class="btn-secondary sync-now-btn" data-action="sync-now" ${syncing ? "disabled" : ""}>${syncing ? "Sincronizando…" : "Sincronizar ahora"}</button>
    </div>
    ${qrOpen ? `<div class="qr-box">${qrSvg()}<p class="setting-note">Escanéalo con la cámara de tu otro dispositivo.</p></div>` : ""}
    <div class="sync-links">
      <button type="button" class="link-danger" data-action="sync-unlink">Desvincular este dispositivo</button>
      <button type="button" class="link-muted" data-action="sync-erase">Borrar mis datos del servidor</button>
    </div>`;
}

async function joinSpace(code) {
  state.sync = { code, space: await Sync.spaceId(code), lastSeq: 0, lastPushAt: 0, v: 2 };
  syncKeyPromise = null;
  saveSync();
  qrOpen = false;
  codeShown = false;
  syncInfo = { kind: "busy", text: "", at: 0 };
  renderSettings();
  await syncNow();
}

$("#sync-body").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  switch (btn.dataset.action) {
    case "sync-create":
      await joinSpace(Sync.makeCode(crypto.getRandomValues(new Uint8Array(20))));
      break;
    case "sync-join": {
      const code = Sync.normalizeCode($("#sync-code-in").value);
      if (!Sync.isValidCode(code)) { syncInfo = { kind: "error", text: "El código debe tener 20 letras y números (por ejemplo K7QM-2XPD-9RVA-4HNT-B3WE).", at: 0 }; renderSettings(); break; }
      await joinSpace(code);
      break;
    }
    case "sync-show":
      codeShown = !codeShown;
      renderSyncBody();
      break;
    case "sync-copy":
      try { await navigator.clipboard.writeText(Sync.formatCode(state.sync.code)); btn.textContent = "Copiado"; }
      catch { btn.textContent = "No se pudo copiar"; }
      setTimeout(() => { if (btn.isConnected) btn.textContent = "Copiar"; }, 1800);
      break;
    case "sync-qr": qrOpen = !qrOpen; renderSettings(); break;
    case "sync-now": syncNow(); break;
    case "sync-erase":
      if (await askConfirm("¿Borrar tus datos del servidor? Se quedan en este dispositivo, pero los demás dispositivos con este código dejarán de recibir cambios.", "Borrar")) {
        try {
          const res = await fetch(`${serverUrl()}/space/delete`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ space: state.sync.space }) });
          if (!res.ok) throw new Error(`El servidor respondió ${res.status}`);
          state.sync = { code: "", space: "", lastSeq: 0, lastPushAt: 0 };
          syncKeyPromise = null;
          saveSync();
          syncInfo = { kind: "idle", text: "", at: 0 };
          qrOpen = false;
          codeShown = false;
        } catch (err) {
          syncInfo = { kind: "error", at: 0, text: err && err.name === "TypeError" ? "Sin conexión: no se pudo borrar. Inténtalo de nuevo." : err.message };
        }
        renderSettings();
      }
      break;
    case "sync-unlink":
      if (await askConfirm("¿Desvincular este dispositivo? Tus datos se quedan aquí, pero dejan de sincronizarse.", "Desvincular")) {
        state.sync = { code: "", space: "", lastSeq: 0, lastPushAt: 0 };
        syncKeyPromise = null;
        saveSync();
        syncInfo = { kind: "idle", text: "", at: 0 };
        qrOpen = false;
        codeShown = false;
        renderSettings();
      }
      break;
  }
});

/* ---------- Widget de Android: un toque conecta el widget con tus datos ---------- */
const isAndroid = /Android/i.test(navigator.userAgent);

function widgetLink() {
  const q = new URLSearchParams({ code: state.sync.code, server: serverUrl(), app: location.origin + location.pathname });
  const fallback = encodeURIComponent(APP.widgetDownload || "");
  return `intent://link?${q.toString()}#Intent;scheme=${APP.widgetScheme || "pendientes"};package=${APP.widgetPackage || "app.productividad.widget"};S.browser_fallback_url=${fallback};end`;
}

function renderWidgetBlock() {
  const box = $("#widget-block");
  if (!isAndroid) {
    box.innerHTML = `<p class="setting-note">El widget de pantalla de inicio es solo para Android. Abre esta app desde tu celular Android para conectarlo.</p>`;
  } else if (!syncLinked()) {
    box.innerHTML = `<p class="setting-note">El widget lee tus tareas desde tu código de sincronización. Primero crea tu código (arriba) y vuelve aquí.</p>`;
  } else {
    box.innerHTML = `
      <p class="setting-note">Muestra tus tareas pendientes con su prioridad en la pantalla de inicio. Al tocar una, se abre aquí.</p>
      <a class="btn-secondary" id="widget-connect" href="${esc(widgetLink())}">Conectar el widget</a>
      <ol class="steps">
        <li>Toca «Conectar el widget». Si aún no lo tienes, se descarga solo.</li>
        <li>Al terminar, toca <b>Abrir</b> y luego <b>Instalar</b> (si Android lo pide, permite instalar desde este navegador).</li>
        <li>Vuelve aquí y toca «Conectar el widget» otra vez. Después, mantén pulsada la pantalla de inicio → Widgets → Pendientes.</li>
      </ol>
      <a id="widget-update" href="${esc(APP.widgetDownload || "#")}" download="pendientes-widget.apk">Descargar la última versión del widget</a>
      <ol class="steps">
        <li>Ábrelo cuando termine y toca <b>Instalar</b> (se instala encima, sin borrar nada).</li>
        <li>Quita de la pantalla de inicio el widget que ya tenías (mantenlo pulsado → Quitar) y añádelo otra vez desde Widgets → Pendientes. Así Android toma los tamaños nuevos.</li>
        <li>Mantenlo pulsado y arrastra los bordes para achicarlo (2x2) o agrandarlo.</li>
      </ol>`;
  }
}

/* Lo que se está escribiendo ahora mismo no se pisa con datos que llegan: esperan unos segundos a que dejes de teclear.
   (Antes un resumen o unas notas abiertas bloqueaban lo que llegaba hasta cerrarlos.) */
const TYPING_MS = 4000;
const lastTyped = {};
const touchTyping = (id) => { if (id) lastTyped[id] = Date.now(); };
const isTyping = (id) => Date.now() - (lastTyped[id] || 0) < TYPING_MS;
const busyIds = () => new Set([state.editingTask, ...[state.notesTask, ...state.editing].filter((id) => id && isTyping(id))].filter(Boolean));

function scheduleSync(delay = 800) {
  if (!syncLinked()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, delay);
}

/* Icono de nube de la cabecera: muestra si está sincronizando, al día o con error (sin abrir Ajustes) */
function renderSyncIcon() {
  const btn = $("#open-sync");
  const linked = syncLinked();
  const error = linked && syncInfo.kind === "error";
  btn.classList.toggle("is-syncing", linked && syncing);
  btn.classList.toggle("is-error", error && !syncing);
  btn.classList.toggle("is-quiet", linked && !syncing && !error); // al día: no hace falta a la vista
  $("#sync-badge").classList.toggle("hidden", !linked);
  const label = !linked ? "Sincronizar mis dispositivos" : syncing ? "Sincronizando…" : error ? `Sin sincronizar: ${syncInfo.text}` : "Sincronizado";
  btn.setAttribute("aria-label", label);
  btn.title = label;
}

/* Registros abiertos en un editor (notas de una tarea, resúmenes en edición) con su sello, para saber si cambiaron al sincronizar */
function openStamps() {
  const out = {};
  const t = state.notesTask && state.tasks.find((x) => x.id === state.notesTask);
  if (state.notesTask) out["t:" + state.notesTask] = t ? t.updatedAt : 0;
  state.editing.forEach((id) => { const b = state.books.find((x) => x.id === id); out["b:" + id] = b ? b.updatedAt : 0; });
  return out;
}

/* Si llegó una versión más nueva de algo que está abierto, se vuelve a dibujar con lo nuevo */
function refreshOpenEditors(before) {
  if (state.notesTask) {
    const task = state.tasks.find((x) => x.id === state.notesTask);
    if (!task) closeNotes(); // lo borraron en otro dispositivo
    else if (task.updatedAt !== before["t:" + task.id]) { clearTimeout(notesTimer); fillNotes(task); }
  }
  [...state.editing].forEach((id) => {
    const book = state.books.find((x) => x.id === id);
    if (!book) { endEdit(id); if (state.openBook === id) state.openBook = null; renderBooks(); return; }
    if (book.updatedAt === before["b:" + id]) return;
    clearTimeout(bookTimer); bookTimerId = null;
    state.drafts.set(id, { template: "blocks", doc: [], ...clone(book) });
    if (state.openBook === id) renderBookPage();
  });
}

let syncKeyPromise = null;
const getSyncKey = () => (syncKeyPromise ||= Sync.deriveKey(state.sync.code));

const SYNC_ERRORS = {
  413: "Tus datos superan el límite gratuito por código.",
  429: "El servidor está ocupado; se reintentará en un momento.",
  503: "El servicio está lleno por ahora; tus datos siguen a salvo en este dispositivo.",
};

async function syncNow() {
  if (!syncLinked()) return;
  if (syncing) return scheduleSync(1500);
  syncing = true;
  renderSyncIcon();
  const t0 = Date.now();
  const server = serverUrl();
  let retry = 0;
  try {
    commitTasksQuiet();
    const key = await getSyncKey();
    if (state.sync.v !== 2) { // datos subidos sin cifrar por versiones anteriores: bajar todo y volver a subirlo cifrado
      Object.assign(state.sync, { lastSeq: 0, lastPushAt: 0, v: 2 });
    }
    const pending = Sync.collectPush(state.tasks, state.books, state.tombs, state.sync.lastPushAt, tracker, { routine: routineAll() });
    const pushed = [...pending];
    const open = openStamps();
    // La rutina viaja como «books» con prefijo en el id (el servidor solo conoce tasks y books)
    const toWire = (r) => (r.col === "routine" ? { ...r, col: "books", id: ROUTINE_PREFIX + r.id } : r);
    const fromWire = (r) => (r.col === "books" && r.id.startsWith(ROUTINE_PREFIX) ? { ...r, col: "routine", id: r.id.slice(ROUTINE_PREFIX.length) } : r);
    let since = state.sync.lastSeq, deferred = 0, changed = false, routineChanged = false, more = false;
    do {
      const chunk = await Promise.all(pending.splice(0, 100).map(toWire).map(async (r) => (
        r.deleted ? r : { ...r, data: await Sync.encryptText(key, r.data, `${r.id}|${r.col}`) })));
      const body = JSON.stringify({ space: state.sync.space, since, records: chunk });
      const res = await fetch(`${server}/space/sync`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body,
        keepalive: document.hidden && body.length < 60000, // al cerrar la app, que la subida termine igual
      });
      if (!res.ok) throw new Error(SYNC_ERRORS[res.status] || `El servidor respondió ${res.status}`);
      const data = await res.json();
      // descifrar lo que llega; lo que no se pueda descifrar (otra clave o alterado) se ignora
      const incoming = [];
      for (const r of data.records) {
        if (r.deleted) { incoming.push(r); continue; }
        const plain = await Sync.decryptText(key, r.data, `${r.id}|${r.col}`);
        if (plain !== null) incoming.push({ ...r, data: plain });
      }
      data.records = incoming.map(fromWire);
      const busy = busyIds();
      const rt = Sync.mergeIncoming("tasks", state.tasks, data.records, tracker, state.tombs, busy);
      const rb = Sync.mergeIncoming("books", state.books, data.records, tracker, state.tombs, busy);
      const all = routineAll();
      if (Sync.mergeIncoming("routine", all, data.records, tracker, state.tombs, new Set([routineDraft?.id, workDraft?.id].filter(Boolean))).changed) { setRoutine(all); routineChanged = true; }
      deferred += rt.deferred.length + rb.deferred.length;
      changed = changed || rt.changed || rb.changed;
      since = data.seq;
      more = data.more;
    } while (pending.length || more);
    if (!deferred) state.sync.lastSeq = since; // si algo quedó en espera, se vuelve a pedir después
    else retry = TYPING_MS + 500;              // …en cuanto dejes de teclear
    state.sync.lastPushAt = t0;
    Sync.clearPushed(tracker, pushed);
    state.tombs = Sync.purgeTombs(state.tombs, Date.now(), 60);
    saveSync();
    save(KEYS.tasks, state.tasks);
    save(KEYS.books, state.books);
    save(KEYS.routine, routineAll());
    save(KEYS.tomb, state.tombs);
    syncInfo = { kind: "ok", text: "", at: Date.now() };
    syncFails = 0;
    if (routineChanged && state.tab === "routine" && $("#routine-sheet").classList.contains("hidden")) renderRoutine();
    if (routineChanged && state.tab === "work" && !workDraft) renderWork();
    if (changed) {
      if (pendingFocus && focusTask(pendingFocus)) pendingFocus = null;
      runReminders();
      if (state.editingTask === null) renderTasks();
      if (state.editing.size) renderBookList(); else renderBooks();
      refreshOpenEditors(open);
      schedulePushSync();
    }
  } catch (err) {
    syncInfo = { kind: "error", at: 0, text: err && err.name === "TypeError" ? "Sin conexión con el servidor; se reintentará." : err.message };
    syncFails++;
    retry = Math.min(60000, 4000 * 2 ** Math.min(syncFails, 4)); // reintento con espera creciente
  } finally {
    syncing = false;
    renderSettings();
    if (retry) scheduleSync(retry);
  }
}

/* Estampa y guarda sin programar otra sincronización */
function commitTasksQuiet() {
  const now = Date.now();
  Sync.stampChanges("tasks", state.tasks, tracker, state.tombs, now);
  Sync.stampChanges("books", state.books, tracker, state.tombs, now);
  Sync.stampChanges("routine", routineAll(), tracker, state.tombs, now);
}

/* Enlace directo a una tarea: #task=ID (lo usa el widget de Android) */
let pendingFocus = null;

function focusTask(id) {
  const task = state.tasks.find((t) => t.id === id);
  if (!task) return false;
  if (state.openBook) closeBook();
  if (state.notesTask) closeNotes();
  showTab("tasks");
  if (state.filter !== "all") { state.filter = "all"; save(KEYS.filter, state.filter); }
  // abrir la sección plegada que contiene la tarea
  const group = task.done ? "done" : buildGroups(state.tasks.filter((t) => !t.done)).find((g) => g.tasks.includes(task));
  const key = task.done ? "done" : group && group.key;
  if (key && state.collapsed[key]) { state.collapsed[key] = false; save(KEYS.collapsed, state.collapsed); }
  renderTasks();
  const el = document.querySelector(`li[data-id="${CSS.escape(id)}"]`);
  if (el) {
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 2400);
  }
  return true;
}

function handleTaskHash() {
  if (!location.hash.startsWith("#task=")) return;
  const id = decodeURIComponent(location.hash.slice(6)).trim();
  history.replaceState(history.state, "", location.pathname + location.search);
  if (!id || focusTask(id)) return;
  pendingFocus = id; // quizá aún no llegó por sincronización
  setTimeout(() => { pendingFocus = null; }, 15000);
}

/* Enlace de vinculación (el QR): https://…/#sync=CODIGO&server=URL */
function handleLinkHash() {
  if (!location.hash.startsWith("#sync=")) return;
  const params = new URLSearchParams(location.hash.slice(1));
  const code = Sync.normalizeCode(params.get("sync"));
  const server = (params.get("server") || "").replace(/\/+$/, "");
  history.replaceState(history.state, "", location.pathname + location.search); // el código no se queda en la barra de direcciones
  if (!Sync.isValidCode(code) || !/^https:\/\/[^/]+/.test(server) || state.sync.code === code) return;
  askConfirm(`¿Unir este dispositivo al código ${Sync.formatCode(code)}? Tus tareas y resúmenes de aquí se sumarán a los del otro dispositivo.`, "Unir").then(async (ok) => {
    if (!ok) return;
    if (serverUrl() !== server) { state.settings.serverUrl = server; save(KEYS.settings, state.settings); } // solo si es otro servidor
    renderSettings();
    $("#sync-card").open = true;
    openSheet("#settings");
    await joinSpace(code);
  });
}

/* ---------- Editor libre (estilo Notion) ---------- */
/* Un documento es una lista de bloques {id, type, text}. Lo que es título, subtítulo, lista o cita
   se decide con el comando "/" mientras escribes. */
const BLOCK_TYPES = [
  { type: "h1", label: "Título", hint: "Sección grande", icon: "T", keys: "titulo encabezado h1" },
  { type: "h2", label: "Subtítulo", hint: "Sección mediana", icon: "t", keys: "subtitulo h2" },
  { type: "p", label: "Texto", hint: "Párrafo normal", icon: "¶", keys: "texto parrafo normal" },
  { type: "ul", label: "Lista", hint: "Con viñetas", icon: "•", keys: "lista vineta bullet" },
  { type: "quote", label: "Cita", hint: "Frase destacada", icon: "”", keys: "cita quote" },
];
const norm = (t) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

function makeBlock(b) {
  const el = document.createElement("div");
  el.className = "blk";
  el.dataset.type = b.type || "p";
  el.dataset.id = b.id || uid();
  const align = RT.cleanAlign(b.align);
  if (align) el.dataset.align = align;
  if (b.text) el.innerHTML = RT.toHTML(b.text, b.marks);
  return el;
}

/* Un bloque guarda texto con formato: el texto de siempre más sus tramos (negrita, colores, tamaño) */
function blockText(el) {
  let t = "";
  el.childNodes.forEach((n) => { if (n.nodeType === 3) t += n.nodeValue; else if (n.nodeName !== "BR") t += n.textContent; });
  return RE.noZW(t); // sin las anclas invisibles del formato
}
const blockModel = (el) => RT.fromDOM(el);
function setBlockModel(el, m) { el.innerHTML = RT.toHTML(m.text, m.marks); }

function readDoc(root) {
  return [...root.children].map((el) => {
    const m = blockModel(el);
    const b = { id: el.dataset.id || (el.dataset.id = uid()), type: el.dataset.type || "p", text: m.text };
    if (m.marks.length) b.marks = m.marks;
    const align = RT.cleanAlign(el.dataset.align);
    if (align) b.align = align;
    return b;
  });
}
function trimDoc(doc) {
  const out = [...doc];
  while (out.length && !out[out.length - 1].text.trim()) out.pop();
  return out;
}

function docViewHTML(doc) {
  return `<div class="doc">${doc.filter((b) => b.text.trim()).map((b) =>
    `<div class="blk" data-type="${b.type}" data-id="${esc(b.id)}"${alignAttr(b.align)}>${RT.toHTML(b.text, b.marks)}</div>`).join("")}</div>`;
}

function currentBlock(root) {
  const sel = getSelection();
  if (!sel.rangeCount || !root.contains(sel.anchorNode)) return null;
  let n = sel.anchorNode;
  if (n === root) return root.children[Math.min(sel.anchorOffset, root.children.length - 1)] || null;
  while (n && n.parentNode !== root) n = n.parentNode;
  return n && n.nodeType === 1 ? n : null;
}

function caretOffset(blk) {
  const sel = getSelection();
  if (!sel.rangeCount) return 0;
  const r = sel.getRangeAt(0);
  const pre = document.createRange();
  pre.selectNodeContents(blk);
  pre.setEnd(r.endContainer, r.endOffset);
  return RE.noZW(pre.toString()).length;
}

function setCaret(blk, offset) {
  const range = document.createRange();
  const [node, i] = RE.place(blk, offset);
  range.setStart(node, i);
  range.collapse(true);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function normalizeRoot(root) {
  [...root.childNodes].forEach((n) => {
    const isBlk = n.nodeType === 1 && n.classList.contains("blk");
    if (!isBlk) {
      const el = makeBlock({ type: "p", text: n.textContent });
      root.replaceChild(el, n);
      setCaret(el, el.textContent.length);
      return;
    }
    if (n.innerHTML === "<br>") n.innerHTML = "";
    else if (!RT.isClean(n)) { // el navegador metió etiquetas ajenas: se vuelve a dibujar con nuestros tramos, conservando el cursor
      const inside = root.contains(getSelection().anchorNode) && n.contains(getSelection().anchorNode);
      const off = inside ? caretOffset(n) : 0;
      setBlockModel(n, blockModel(n));
      if (inside) setCaret(n, off);
    }
  });
  if (!root.firstChild) root.appendChild(makeBlock({ type: "p" }));
}

function refreshEmpty(root) {
  root.classList.toggle("is-empty", root.children.length <= 1 && !blockText(root.firstElementChild || root).trim());
}

/* Menú "/" */
const slash = { open: false, root: null, blk: null, start: 0, q: "", items: [], index: 0 };

function closeSlash() {
  slash.open = false;
  $("#slash-menu").classList.add("hidden");
}

function checkSlash(root) {
  const blk = currentBlock(root);
  const sel = getSelection();
  if (!blk || !sel.isCollapsed) return closeSlash();
  const off = caretOffset(blk);
  const m = /(^|\s)\/([^\s/]{0,20})$/.exec(blockText(blk).slice(0, off));
  if (!m) return closeSlash();
  const q = norm(m[2]);
  const starts = (b) => (norm(b.label).startsWith(q) ? 0 : 1);
  const items = BLOCK_TYPES.filter((b) => !q || norm(b.label + " " + b.keys).includes(q)).sort((a, b) => starts(a) - starts(b));
  if (!items.length) return closeSlash();

  if (!slash.open || slash.q !== q) slash.index = 0;
  Object.assign(slash, { open: true, root, blk, start: off - m[2].length - 1, q, items });
  slash.index = Math.min(slash.index, items.length - 1);

  const menu = $("#slash-menu");
  menu.innerHTML = items.map((it, i) => `
    <button type="button" data-i="${i}" class="slash-item ${i === slash.index ? "active" : ""}" role="option">
      <span class="slash-icon">${it.icon}</span>
      <span><b>${it.label}</b><small>${it.hint}</small></span>
    </button>`).join("");
  menu.classList.remove("hidden");

  let rect = sel.getRangeAt(0).getBoundingClientRect();
  if (!rect.height) rect = blk.getBoundingClientRect();
  const vv = window.visualViewport;
  const viewTop = vv ? vv.offsetTop : 0, viewBottom = viewTop + (vv ? vv.height : innerHeight);
  const h = menu.offsetHeight, w = menu.offsetWidth;
  let top = rect.bottom + 6;
  if (top + h > viewBottom - 8) top = Math.max(viewTop + 8, rect.top - h - 6);
  menu.style.top = `${top}px`;
  menu.style.left = `${Math.min(Math.max(12, rect.left), innerWidth - w - 12)}px`;
}

function applySlash(i) {
  const { root, blk, start, items } = slash;
  const item = items[i];
  if (!item || !blk.isConnected) return closeSlash();
  const off = caretOffset(blk);
  setBlockModel(blk, RT.replace(blockModel(blk), start, off, ""));
  blk.dataset.type = item.type;
  closeSlash();
  root.focus();
  setCaret(blk, start);
  root.dispatchEvent(new Event("input", { bubbles: true }));
}

$("#slash-menu").addEventListener("pointerdown", (e) => {
  e.preventDefault(); // no perder el foco del editor
  const btn = e.target.closest("[data-i]");
  if (btn) applySlash(Number(btn.dataset.i));
});
document.addEventListener("selectionchange", () => { if (slash.open) checkSlash(slash.root); });

function splitBlock(root, blk) {
  const sel = getSelection();
  if (!sel.isCollapsed) { sel.deleteFromDocument(); normalizeRoot(root); blk = currentBlock(root) || blk; }
  const m = blockModel(blk), text = m.text, off = caretOffset(blk), type = blk.dataset.type;
  if (type === "ul" && !text) { blk.dataset.type = "p"; setCaret(blk, 0); return; }
  const align = blk.dataset.align; // el párrafo nuevo sigue con la misma alineación
  if (off === 0 && text) { blk.before(makeBlock({ type: type === "ul" ? "ul" : "p", align })); setCaret(blk, 0); return; }
  setBlockModel(blk, RT.slice(m, 0, off));
  const rest = RT.slice(m, off, text.length);
  const nb = makeBlock({ type: type === "ul" ? "ul" : "p", text: rest.text, marks: rest.marks, align });
  blk.after(nb);
  setCaret(nb, 0);
  nb.scrollIntoView({ block: "nearest" });
}

function backspaceAtStart(blk) {
  if (blk.dataset.type !== "p") { blk.dataset.type = "p"; return; }
  const prev = blk.previousElementSibling;
  if (!prev) return;
  const len = blockText(prev).length;
  setBlockModel(prev, RT.concat(blockModel(prev), blockModel(blk)));
  blk.remove();
  setCaret(prev, len);
}

/* opts.plain: sin menú "/" (cuadros de los resúmenes por bloques: solo párrafos, una idea por línea) */
function mountEditor(root, blocks, onChange = () => {}, opts = {}) {
  // El editor de notas es siempre el mismo elemento: al volver a montarlo se quitan los escuchas anteriores
  if (root._mount) root._mount.abort();
  const signal = (root._mount = new AbortController()).signal;
  root.innerHTML = "";
  (blocks.length ? blocks : [{ type: "p", text: "" }]).forEach((b) => root.appendChild(makeBlock(b)));
  refreshEmpty(root);
  const changed = () => { refreshEmpty(root); onChange(); };

  root.addEventListener("beforeinput", (e) => {
    const t = e.inputType;
    const blk = currentBlock(root);
    if (!blk) return;
    if (t === "insertParagraph" || t === "insertLineBreak") {
      e.preventDefault();
      if (slash.open && slash.root === root) applySlash(slash.index);
      else { splitBlock(root, blk); changed(); }
    } else if (t === "deleteContentBackward" && getSelection().isCollapsed && caretOffset(blk) === 0) {
      e.preventDefault();
      backspaceAtStart(blk);
      changed();
    }
  }, { signal });
  root.addEventListener("input", () => { normalizeRoot(root); if (!opts.plain) checkSlash(root); changed(); }, { signal });
  root.addEventListener("keydown", (e) => {
    if (!slash.open || slash.root !== root) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = slash.items.length;
      slash.index = (slash.index + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
      checkSlash(root);
    } else if (e.key === "Escape") { e.preventDefault(); closeSlash(); }
  }, { signal });
  root.addEventListener("blur", closeSlash, { signal });
  root.addEventListener("paste", (e) => {
    e.preventDefault();
    const txt = (e.clipboardData || window.clipboardData).getData("text/plain").replace(/\r/g, "");
    if (!txt || !currentBlock(root)) return;
    const sel = getSelection();
    if (!sel.isCollapsed) { sel.deleteFromDocument(); normalizeRoot(root); }
    const blk = currentBlock(root);
    if (!blk) return;
    const lines = txt.split("\n"), m = blockModel(blk), off = caretOffset(blk);
    if (lines.length === 1) {
      setBlockModel(blk, RT.replace(m, off, off, lines[0]));
      setCaret(blk, off + lines[0].length);
    } else {
      const after = RT.slice(m, off, m.text.length);
      setBlockModel(blk, RT.concat(RT.slice(m, 0, off), { text: lines[0], marks: [] }));
      let last = blk;
      lines.slice(1).forEach((l, i) => {
        const mm = i === lines.length - 2 ? RT.concat({ text: l, marks: [] }, after) : { text: l, marks: [] };
        const nb = makeBlock({ type: "p", text: mm.text, marks: mm.marks });
        last.after(nb);
        last = nb;
      });
      setCaret(last, lines[lines.length - 1].length);
    }
    changed();
  }, { signal });
}

/* ---------- Página de notas de una tarea (editor con comandos "/") ---------- */
let notesTimer = null;

function saveNotes() {
  const task = state.tasks.find((t) => t.id === state.notesTask);
  if (!task) return;
  task.doc = trimDoc(readDoc($("#notes-editor")));
  commitTasks();
}

/* Dibuja la página de notas con los datos de la tarea (también cuando llega una versión más nueva de otro dispositivo) */
function fillNotes(task) {
  $("#notes-title").innerHTML = RT.toHTML(task.text, task.marks);
  const label = PRIORITIES.find((p) => p.key === task.priority)?.label ?? "";
  $("#notes-meta").innerHTML = `
    <span class="chip"><span class="dot" style="--prio:var(--${task.priority})"></span>Prioridad ${label.toLowerCase()}</span>
    ${task.due ? `<span class="chip">📅 ${dueLabel(task.due)}</span>` : ""}`;
  mountEditor($("#notes-editor"), task.doc || [], () => {
    touchTyping(task.id);
    clearTimeout(notesTimer);
    notesTimer = setTimeout(saveNotes, 250);
  });
}

function openNotes(task) {
  state.notesTask = task.id;
  fillNotes(task);
  const editor = $("#notes-editor");
  $("#notes-page").classList.remove("hidden");
  registrarCapa("#notes-page");
  $("#notes-page").scrollTop = 0;
  document.body.classList.add("no-scroll");
  if (!(task.doc || []).length) { editor.focus(); setCaret(editor.firstElementChild, 0); }
}

function closeNotes() {
  clearTimeout(notesTimer);
  saveNotes();
  closeSlash();
  $("#notes-page").classList.add("hidden");
  soltarCapa("#notes-page");
  document.body.classList.remove("no-scroll");
  state.notesTask = null;
  renderTasks();
  scheduleSync(500);
}
$("#notes-back").addEventListener("click", closeNotes);

/* ---------- Resúmenes de libros ---------- */
const SECTIONS = [
  { key: "ideas", cls: "ideas", label: "Ideas clave", hint: "Una idea por línea…" },
  { key: "notes", cls: "notes", label: "Notas / Resumen por capítulos", hint: "Capítulo 1: …" },
  { key: "quotes", cls: "quotes", label: "Citas destacadas", hint: "“Cita” — página" },
  { key: "conclusion", cls: "conclusion", label: "Conclusión personal", hint: "¿Qué te llevas de este libro?" },
];

const clone = (o) => JSON.parse(JSON.stringify(o));

/* Puntos del carril: un punto por subtítulo (p. ej. cada regla de un capítulo) si hay al menos dos;
   si no, uno por título, como antes. */
function railHeads(doc) {
  const subs = doc.filter((x) => x.type === "h2");
  return subs.length >= 2 ? subs : doc.filter((x) => x.type === "h1");
}

function freeViewHTML(b) {
  const doc = (b.doc || []).filter((x) => x.text.trim());
  if (!doc.length) return `<p class="book-notes-empty"><span>Aún no has escrito notas.</span><span aria-hidden="true">·</span><button type="button" class="link-accent" data-action="edit">Editar resumen</button></p>`;
  const titles = railHeads(doc);
  const rail = titles.length >= 2 ? `
    <nav class="dot-rail${titles.length > 12 ? " dense" : ""}" aria-label="Secciones del resumen">
      ${titles.map((t) => `<button data-action="goto" data-target="${esc(t.id)}" title="${esc(t.text)}" aria-label="Ir a ${esc(t.text)}"></button>`).join("")}
    </nav>` : "";
  return `<div class="free-body">${docViewHTML(doc)}${rail}</div>`;
}

function bookPageViewHTML(b) {
  const filled = SECTIONS.filter((s) => b[s.key] && String(b[s.key]).trim());
  const boxes = filled.length
    ? `<div class="grid-gap">${filled.map((s) => `
      <div class="box ${s.cls}">
        <h3>${s.label}</h3>
        <p>${linesToBlocks(b[s.key], b[s.key + "Marks"], b[s.key + "Aligns"]).map((l) =>
          `<span class="ln"${alignAttr(l.align)}>${RT.toHTML(l.text, l.marks) || "<br>"}</span>`).join("")}</p>
      </div>`).join("")}</div>`
    : `<p class="book-notes-empty"><span>Aún no has escrito notas.</span><span aria-hidden="true">·</span><button type="button" class="link-accent" data-action="edit">Editar resumen</button></p>`;
  return `
    <h2 class="page-title"${alignAttr(b.titleAlign)}>${RT.toHTML(b.title, b.titleMarks) || "Sin título"}</h2>
    ${b.author ? `<p class="muted book-page-author"${alignAttr(b.authorAlign)}>${RT.toHTML(b.author, b.authorMarks)}</p>` : ""}
    ${readingPanelHTML(b)}
    <div class="book-divider"></div>
    ${b.template === "free" ? freeViewHTML(b) : boxes}`;
}

function bookEditHTML(d) {
  const free = d.template === "free";
  const editor = free
    ? `<div class="editor-box"><div class="editor doc" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Contenido del resumen"></div></div>`
    : SECTIONS.map((s) => `
    <div class="box ${s.cls} block">
      <h3>${s.label}</h3>
      <div class="field editor doc sec-editor" contenteditable="true" role="textbox" aria-multiline="true" aria-label="${esc(s.label)}" data-section="${s.key}"></div>
    </div>`).join("");
  return `
    <div class="grid-gap">
      <div class="field rt-edit rt-line" contenteditable="true" role="textbox" data-field="title" data-max="200" data-ph="Título del libro" aria-label="Título"${alignAttr(d.titleAlign)}>${RT.toHTML(d.title, d.titleMarks)}</div>
      <div class="field rt-edit rt-line" contenteditable="true" role="textbox" data-field="author" data-max="200" data-ph="Autor" aria-label="Autor"${alignAttr(d.authorAlign)}>${RT.toHTML(d.author, d.authorMarks)}</div>
      <div>
        <p class="setting-label">Plantilla</p>
        <div class="seg" role="radiogroup" aria-label="Plantilla del resumen">
          <button data-action="template" data-value="blocks" class="${free ? "" : "active"}">Por bloques</button>
          <button data-action="template" data-value="free" class="${free ? "active" : ""}">Libre</button>
        </div>
      </div>
      ${editor}
      <button data-action="done" class="btn-primary w-full py-3">Listo</button>
    </div>`;
}

function renderBooks() {
  closeSlash();
  renderBookList();
  renderBookPage();
}

/* Portada de color fija para cada libro (sale de su id) */
const COVERS = [["#1f3a5f", "#f7e7c6"], ["#e8d5b5", "#3b2a14"], ["#7a2e3a", "#fbe9e7"], ["#2f5d50", "#e9f5ec"], ["#4b3f72", "#efeafb"], ["#c8553d", "#fff4ec"], ["#22313f", "#d9f0ff"], ["#d9c8f0", "#2e1d4f"]];
function bookCover(b) {
  let h = 0;
  for (const ch of String(b.id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const [bg, fg] = COVERS[h % COVERS.length];
  return `--cover:${bg};--cover-ink:${fg}`;
}

function bookCoverHTML(b, size = "") {
  const title = String(b.title || "").trim() || "Sin título";
  return `<span class="book-cover ${size}" style="${bookCover(b)}" aria-hidden="true"><span class="book-cover-spine"></span><span class="book-cover-title">${esc(title)}</span></span>`;
}

function readingBarHTML(r) {
  return r.pct === null ? "" : `<span class="read-bar" role="progressbar" aria-valuenow="${r.pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Avance del libro"><i style="--p:${r.pct / 100}"></i></span>`;
}

/* «Leyendo ahora»: el libro en curso (única caja), con su capítulo y atajos para avanzar o resumir */
function readingNowHTML() {
  const list = Reading.reading(state.books.filter((b) => !b.isNew))
    .sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0));
  const b = list[0];
  if (!b) return "";
  const r = Reading.info(b);
  const prog = Reading.progressText(b);
  const aLabel = [b.title || "Sin título", b.author, prog].filter(Boolean).join(", ") + ". Abrir";
  return `
    <section class="reading-card" data-book="${b.id}" aria-label="Leyendo ahora">
      <button type="button" class="reading-open" data-action="open" aria-label="${esc(aLabel)}">
        ${bookCoverHTML(b, "big")}
        <span class="reading-main">
          <span class="reading-title">${RT.toHTML(b.title, b.titleMarks) || "Sin título"}</span>
          ${b.author ? `<span class="reading-author">${RT.toHTML(b.author, b.authorMarks)}</span>` : ""}
          <span class="reading-prog">${esc(prog)}</span>
          ${readingBarHTML(r)}
        </span>
      </button>
      <div class="reading-actions">
        <button type="button" class="btn-secondary" data-action="chap-inc" ${r.chapters && r.chapter >= r.chapters ? "disabled" : ""}>+1 capítulo</button>
        <button type="button" class="btn-secondary" data-action="chap-note">Resumir el ${r.chapter}</button>
      </div>
    </section>`;
}

function renderBookList() {
  const books = state.books;
  const c = Reading.counts(books);
  if (!c.reading && !c.done) state.bookFilter = "all";
  const shown = Reading.filter(books, state.bookFilter);
  $("#reading-now").innerHTML = readingNowHTML();
  $("#book-filter").innerHTML = c.reading || c.done ? [["all", "Todos"], ["reading", "Leyendo"], ["done", "Terminados"]]
    .map(([k, label]) => `<button type="button" class="bk-chip ${state.bookFilter === k ? "active" : ""}" data-filter="${k}" role="radio" aria-checked="${state.bookFilter === k}"><span>${label}</span></button>`).join("") : "";
  const filterEmptyMsg = state.bookFilter === "reading" ? "No estás leyendo ningún libro." : "Aún no terminas ningún libro.";
  $("#book-list").innerHTML = shown.map((b) => {
    const r = Reading.info(b), prog = Reading.progressText(b) || "Sin empezar";
    const aLabel = [b.title || "Sin título", b.author, prog].filter(Boolean).join(", ") + ". Abrir";
    return `
    <article class="book-card" data-book="${b.id}" style="${bookCover(b)}">
      <button type="button" class="book-open" data-action="open" aria-label="${esc(aLabel)}">
        <span class="book-open-inner">
          ${bookCoverHTML(b)}
          <span class="book-row-main">
            <span class="book-row-title">${RT.toHTML(b.title, b.titleMarks) || "Sin título"}</span>
            ${b.author ? `<span class="book-row-author">${RT.toHTML(b.author, b.authorMarks)}</span>` : ""}
            <span class="book-row-prog ${r.status}">${esc(prog)}</span>
          </span>
        </span>
      </button>
    </article>`;
  }).join("") || (books.length ? `<p class="bk-filter-empty">${filterEmptyMsg}</p>` : "");
  $("#book-empty").classList.toggle("hidden", books.length > 0);
}
$("#book-filter").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-filter]");
  if (!btn) return;
  state.bookFilter = btn.dataset.filter;
  renderBookList();
});

const CHAP_ICONS = {
  minus: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="var(--icon-stroke, 2)" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="var(--icon-stroke, 2)" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
};

/* Panel de lectura en la página del resumen (sin caja): estado, capítulo actual y total */
function readingPanelHTML(b) {
  const r = Reading.info(b);
  const seg = `<div class="tab-rail read-seg" role="radiogroup" aria-label="Estado de lectura">${Reading.STATUSES.map((k) =>
    `<button type="button" data-action="read-status" data-value="${k}" role="radio" aria-checked="${r.status === k}" class="${r.status === k ? "active" : ""}"><span>${Reading.STATUS_LABEL[k]}</span></button>`).join("")}</div>`;
  if (r.status === "done") return `<div class="read-panel">${seg}<p class="read-done">✓ ${esc(Reading.progressText(b))}</p>${readingBarHTML(r)}</div>`;
  if (r.status !== "reading") return `<div class="read-panel">${seg}</div>`;
  return `
    <div class="read-panel">${seg}
      <div class="chap-row">
        <button type="button" class="icon-btn chap-step" data-action="chap-dec" aria-label="Capítulo anterior" ${r.chapter <= 1 ? "disabled" : ""}>${CHAP_ICONS.minus}</button>
        <p class="chap-now" aria-live="polite">Capítulo <b>${r.chapter}</b> de
          <input id="book-chapters" class="chap-total" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="3" value="${r.chapters || ""}" placeholder="?" aria-label="Total de capítulos"></p>
        <button type="button" class="icon-btn chap-step" data-action="chap-inc" aria-label="Capítulo siguiente" ${r.chapters && r.chapter >= r.chapters ? "disabled" : ""}>${CHAP_ICONS.plus}</button>
      </div>
      ${readingBarHTML(r)}
      <button type="button" class="btn-secondary read-sum-btn" data-action="chap-note">Resumir el capítulo ${r.chapter}</button>
    </div>`;
}

/* Aplica un cambio de lectura al libro (y al borrador si se está editando, para que el guardado no lo deshaga) */
function applyReading(book, patch) {
  if (!book || !patch) return;
  Object.assign(book, patch);
  if (!book.doneAt) delete book.doneAt;
  const d = state.drafts.get(book.id);
  if (d) { Object.assign(d, patch); if (!d.doneAt) delete d.doneAt; }
  commitBooks();
  renderBooks();
}

function openChapterSheet(book) {
  const r = Reading.info(book);
  state.chapterBook = book.id;
  $("#chapter-sheet-title").textContent = `Resumir el capítulo ${r.chapter}`;
  $("#chapter-sheet-book").textContent = book.title || "Sin título";
  $("#chapter-note").value = "";
  $("#chapter-save").textContent = r.chapters && r.chapter >= r.chapters ? "Guardar y terminar el libro" : `Guardar y pasar al ${r.chapter + 1}`;
  openSheet("#chapter-sheet");
  setTimeout(() => $("#chapter-note").focus(), 50);
}
function closeChapterSheet() { closeSheet("#chapter-sheet"); state.chapterBook = null; }
$("#chapter-save").addEventListener("click", () => {
  const book = state.books.find((b) => b.id === state.chapterBook);
  closeChapterSheet();
  if (book) applyReading(book, Reading.addChapterNote(book, $("#chapter-note").value, Date.now(), uid()));
});
$("#chapter-sheet-close").addEventListener("click", closeChapterSheet);
$("#chapter-sheet").addEventListener("click", (e) => { if (e.target === $("#chapter-sheet")) closeChapterSheet(); });
$("#book-page").addEventListener("change", (e) => {
  if (e.target.id !== "book-chapters") return;
  const book = state.books.find((b) => b.id === $("#book-page").dataset.book);
  applyReading(book, Reading.setTotal(book, e.target.value));
});

function closeBookMenu() {
  const m = $("#book-menu");
  if (m) m.classList.add("hidden");
  $("#book-more-btn")?.setAttribute("aria-expanded", "false");
}
function toggleBookMenu() {
  const m = $("#book-menu");
  if (!m) return;
  const open = m.classList.contains("hidden");
  m.classList.toggle("hidden", !open);
  $("#book-more-btn")?.setAttribute("aria-expanded", String(open));
}

function renderBookPage() {
  closeBookMenu();
  const page = $("#book-page");
  const book = state.books.find((b) => b.id === state.openBook);
  if (!book) { page.classList.add("hidden"); soltarCapa("#book-page"); document.body.classList.remove("no-scroll"); return; }
  const editing = state.editing.has(book.id);
  page.dataset.book = book.id;
  page.classList.remove("hidden");
  registrarCapa("#book-page");
  document.body.classList.add("no-scroll");
  $("#book-back").classList.toggle("hidden", editing);
  $("#book-bar-actions").classList.toggle("hidden", editing);
  $("#book-bar-label").textContent = editing ? "Se guarda automáticamente" : "";
  $("#book-detail").innerHTML = editing ? bookEditHTML(state.drafts.get(book.id)) : bookPageViewHTML(book);
  const draft = state.drafts.get(book.id);
  const ed = $("#book-detail .editor:not(.sec-editor)");
  const autosave = () => scheduleBookSave(book.id);
  if (ed) mountEditor(ed, draft.doc, autosave);
  $$("#book-detail .sec-editor").forEach((el) => { // los cuadros por bloques: una línea = un bloque de texto
    const s = SECTIONS.find((x) => x.key === el.dataset.section);
    el.style.setProperty("--ph", JSON.stringify(s.hint));
    mountEditor(el, linesToBlocks(draft[s.key], draft[s.key + "Marks"], draft[s.key + "Aligns"]), autosave, { plain: true });
  });
  updateActiveDots();
}

function openBook(id) {
  state.openBook = id;
  renderBooks();
  $("#book-page").scrollTop = 0;
}
function closeBook() {
  closeBookMenu();
  state.openBook = null;
  renderBooks();
}
$("#book-back").addEventListener("click", closeBook);

function persistBooks() { commitBooks(); renderBooks(); }

/* Punto activo del carril: el último título que ya pasó por la parte alta de la pantalla */
function updateActiveDots() {
  $$(".free-body").forEach((body) => {
    const ids = [...body.querySelectorAll(".dot-rail button")].map((b) => b.dataset.target);
    const heads = ids.map((id) => body.querySelector(`.blk[data-id="${CSS.escape(id)}"]`)).filter(Boolean);
    if (!heads.length) return;
    let current = heads[0].dataset.id;
    heads.forEach((h) => { if (h.getBoundingClientRect().top <= 120) current = h.dataset.id; });
    const scroller = body.closest(".page");
    const atBottom = scroller ? scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4
      : innerHeight + scrollY >= document.documentElement.scrollHeight - 4;
    if (atBottom && scroller && scroller.scrollTop > 0) current = heads[heads.length - 1].dataset.id;
    body.querySelectorAll(".dot-rail button").forEach((b) => b.classList.toggle("active", b.dataset.target === current));
  });
}
window.addEventListener("scroll", updateActiveDots, { passive: true });
$("#book-page").addEventListener("scroll", updateActiveDots, { passive: true });

function beginEdit(book) {
  state.drafts.set(book.id, { template: "blocks", doc: [], ...clone(book) });
  state.editing.add(book.id);
}

function endEdit(id) { state.editing.delete(id); state.drafts.delete(id); scheduleSync(500); }

/* Vuelca lo escrito en pantalla al borrador (antes de re-renderizar) */
function syncDraft(card, d) {
  card.querySelectorAll(".rt-line[data-field]").forEach((el) => {
    const m = RE.getLine(el);
    d[el.dataset.field] = m.text;
    d[el.dataset.field + "Marks"] = m.marks;
    d[el.dataset.field + "Align"] = RE.getAlign(el);
  });
  card.querySelectorAll(".sec-editor").forEach((el) => {
    const m = blocksToText(trimDoc(readDoc(el)));
    d[el.dataset.section] = m.text;
    d[el.dataset.section + "Marks"] = m.marks;
    d[el.dataset.section + "Aligns"] = m.aligns;
  });
  const ed = card.querySelector(".editor:not(.sec-editor)");
  if (ed) d.doc = readDoc(ed);
}

/* Los cuadros por bloques se guardan como texto con saltos de línea (+ tramos de formato); al editar, cada línea es un bloque */
function linesToBlocks(text, marks, aligns) {
  const m = { text: String(text || ""), marks };
  const out = [];
  let pos = 0;
  m.text.split("\n").forEach((line, i) => {
    const part = RT.slice(m, pos, pos + line.length);
    out.push({ type: "p", text: part.text, marks: part.marks, align: RT.cleanAlign(Array.isArray(aligns) ? aligns[i] : "") });
    pos += line.length + 1;
  });
  return out;
}
/* Devuelve { text, marks, aligns }: aligns lleva la alineación de cada línea (vacío si todas van a la izquierda) */
function blocksToText(blocks) {
  let m = { text: "", marks: [] };
  blocks.forEach((b, i) => {
    if (i) m = RT.concat(m, { text: "\n", marks: [] });
    m = RT.concat(m, { text: b.text, marks: b.marks || [] });
  });
  const aligns = blocks.map((b) => RT.cleanAlign(b.align));
  m.aligns = aligns.some(Boolean) ? aligns : [];
  return m;
}

function createNewBook() {
  const book = {
    id: uid(), title: "", author: "", template: state.settings.lastTemplate || "blocks",
    ideas: "", notes: "", quotes: "", conclusion: "", doc: [], collapsed: false, isNew: true,
  };
  state.books.unshift(book);
  beginEdit(book);
  openBook(book.id);
  $('#book-detail [data-field="title"]')?.focus();
}

$("#book-empty")?.addEventListener("click", (e) => {
  if (e.target.closest("[data-action='bk-add']")) createNewBook();
});

function onBookClick(e) {
  if (!e.target.closest("#book-more-btn") && !e.target.closest("#book-menu")) closeBookMenu();
  const card = e.target.closest("[data-book]");
  const btn = e.target.closest("[data-action]");
  if (!card || !btn) return;
  const book = state.books.find((b) => b.id === card.dataset.book);
  if (!book) return;
  const d = state.drafts.get(book.id);
  const action = btn.dataset.action;

  if (d && action === "template") {
    syncDraft(card, d);
    d.template = btn.dataset.value;
    renderBooks();
    scheduleBookSave(book.id);
    return;
  }

  switch (action) {
    case "open":
      openBook(book.id);
      break;
    case "book-more":
      toggleBookMenu();
      break;
    case "read-status":
      applyReading(book, Reading.setStatus(book, btn.dataset.value, Date.now()));
      break;
    case "chap-inc":
      if (btn.closest("#reading-now")) {
        const prev = { reading: book.reading || "", chapter: book.chapter || 1, doneAt: book.doneAt || "" };
        applyReading(book, Reading.step(book, 1));
        showUndo(`Vas en el capítulo ${Reading.info(book).chapter}`, () => applyReading(book, prev));
      } else {
        applyReading(book, Reading.step(book, 1));
      }
      break;
    case "chap-dec":
      applyReading(book, Reading.step(book, -1));
      break;
    case "chap-note":
      openChapterSheet(book);
      break;
    case "goto": {
      const target = card.querySelector(`.blk[data-id="${CSS.escape(btn.dataset.target)}"]`);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      break;
    }
    case "edit":
      closeBookMenu();
      beginEdit(book);
      renderBooks();
      break;
    case "delete":
      closeBookMenu();
      askConfirm(`¿Eliminar el resumen "${book.title || "Sin título"}"?`).then((ok) => {
        if (!ok) return;
        state.books = state.books.filter((b) => b.id !== book.id);
        endEdit(book.id);
        state.openBook = null;
        persistBooks();
      });
      break;
    case "done": // «Listo»: todo se guardó solo; aquí solo se termina la edición
      saveBookDraft(book.id);
      endEdit(book.id);
      if (book.isNew) { state.books = state.books.filter((b) => b.id !== book.id); state.openBook = null; } // quedó vacío: no se crea
      renderBooks();
      break;
  }
}

/* ---- Guardado automático de un resumen en edición (como las notas): se guarda y sincroniza mientras escribes ---- */
let bookTimer = null, bookTimerId = null;

function scheduleBookSave(id) {
  touchTyping(id);
  clearTimeout(bookTimer);
  bookTimerId = id;
  bookTimer = setTimeout(() => saveBookDraft(id), 500);
}

function saveBookDraft(id) {
  if (bookTimerId === id) { clearTimeout(bookTimer); bookTimerId = null; }
  const book = state.books.find((b) => b.id === id), d = state.drafts.get(id);
  if (!book || !d) return;
  const page = $("#book-page");
  if (page.dataset.book === id && !page.classList.contains("hidden") && state.editing.has(id)) syncDraft(page, d);
  // Se guarda una copia recortada; el borrador en pantalla no se toca (para no mover el cursor mientras escribes)
  const out = clone(d);
  delete out.updatedAt;
  const drop = (key) => { delete out[key]; delete book[key]; }; // campo opcional vacío: no se guarda
  ["title", "author", ...SECTIONS.map((s) => s.key)].forEach((k) => {
    const raw = out[k] || "";
    const lead = (/^\s*/.exec(raw)[0].match(/\n/g) || []).length; // líneas vacías al inicio que se recortan
    const m = RT.trim({ text: raw, marks: out[k + "Marks"] });
    out[k] = m.text;
    if (m.marks.length) out[k + "Marks"] = m.marks; else drop(k + "Marks");
    // alineación: del campo (título, autor) o de cada línea (cuadros)
    if (RT.cleanAlign(out[k + "Align"]) && m.text) out[k + "Align"] = RT.cleanAlign(out[k + "Align"]); else drop(k + "Align");
    const aligns = Array.isArray(out[k + "Aligns"]) ? out[k + "Aligns"].slice(lead, lead + m.text.split("\n").length).map(RT.cleanAlign) : [];
    if (m.text && aligns.some(Boolean)) out[k + "Aligns"] = aligns; else drop(k + "Aligns");
  });
  out.doc = trimDoc(out.doc || []);
  const hasContent = out.title || out.author || SECTIONS.some((s) => out[s.key]) || out.doc.length;
  if (book.isNew && !hasContent) return; // un resumen nuevo no existe (ni se sincroniza) hasta que tiene algo escrito
  delete out.isNew; delete book.isNew; delete d.isNew;
  Object.assign(book, out);
  if (state.settings.lastTemplate !== out.template) { state.settings.lastTemplate = out.template; save(KEYS.settings, state.settings); }
  commitBooks();
  renderBookList();
}

/* Título y autor (campos de una línea) también disparan el guardado automático */
$("#book-page").addEventListener("input", (e) => {
  if (e.target.id === "book-chapters") {
    e.target.value = e.target.value.replace(/\D/g, "").slice(0, 3);
    return;
  }
  const id = $("#book-page").dataset.book;
  if (id && state.editing.has(id) && e.target.closest(".rt-line[data-field]")) scheduleBookSave(id);
});
$("#book-page").addEventListener("keydown", (e) => {
  if (e.target.id === "book-chapters" && e.key === "Enter") { e.preventDefault(); e.target.blur(); }
});

/* Guarda ya lo que esté a medio escribir (al ocultar o cerrar la app) */
function flushEdits() {
  if (state.notesTask) { clearTimeout(notesTimer); saveNotes(); }
  if (bookTimerId) saveBookDraft(bookTimerId);
}
$("#book-list").addEventListener("click", onBookClick);
$("#reading-now").addEventListener("click", onBookClick);
$("#book-page").addEventListener("click", onBookClick);

/* ---------- Rutina: pendientes de cada día, semana y mes, y resumen semanal ----------
   La lógica (fechas, marcas, resumen) está en routine.js; aquí solo se dibuja y se guarda. */
function commitRoutine() {
  Sync.stampChanges("routine", routineAll(), tracker, state.tombs, Date.now());
  save(KEYS.routine, routineAll());
  save(KEYS.tomb, state.tombs);
  saveSync();
  scheduleSync();
}

const RT_GROUPS = [
  { freq: "daily", label: "Hoy", all: "Cada día", unit: "días" },
  { freq: "weekly", label: "Esta semana", all: "Cada semana", unit: "semanas" },
  { freq: "monthly", label: "Este mes", all: "Cada mes", unit: "meses" },
];
const RT_ICONS = {
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  grab: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true"><path d="M5 8h14M5 12h14M5 16h14"/></svg>`,
  edit: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/></svg>`,
  del: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  prev: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>`,
  next: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>`,
};
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const rtJustChecked = new Set();
function markRoutineJustChecked(key) {
  rtJustChecked.add(key);
  setTimeout(() => rtJustChecked.delete(key), 300);
}

function routineTodayHTML() {
  const date = today(), t = Routine.today(state.routine, date), edit = state.routineEdit;
  const all = Routine.items(state.routine);
  if (!all.length) {
    return `<p class="rt-empty"><span>Tu rutina está vacía.</span><span aria-hidden="true">·</span><button type="button" class="link-accent" data-action="rt-add">Crear hábito</button></p>`;
  }
  const pulse = edit ? "" : t.total ? `
    <div class="rt-pulse">
      <p class="rt-pulse-text" id="routine-count" aria-live="polite">${t.done} de ${t.total} hecho${t.total === 1 ? "" : "s"} hoy</p>
      <div class="bar rt-bar" role="progressbar" aria-label="Avance de hoy" aria-valuemin="0" aria-valuemax="${t.total}" aria-valuenow="${t.done}">
        <span style="--p:${t.done / t.total}"></span>
      </div>
    </div>` : `<div class="rt-pulse"><p class="rt-pulse-text" id="routine-count" aria-live="polite">Hoy no toca nada</p></div>`;
  const groups = RT_GROUPS.map((g) => {
    const rows = edit ? Routine.items(state.routine, g.freq).map((item) => ({ item, done: false })) : t[g.freq];
    if (!rows.length) return "";
    return `
      <section class="rt-group" data-freq="${g.freq}" aria-label="${edit ? g.all : g.label}">
        <h2 class="rt-group-head"><span>${edit ? g.all : g.label}</span></h2>
        <ul class="rt-list">${rows.map((r) => routineRowHTML(r.item, r.done, edit, date, g.unit)).join("")}</ul>
      </section>`;
  }).join("");
  const editAdd = edit ? `
    <div class="rt-edit-add">
      <button type="button" class="btn-secondary rt-add-btn" data-action="rt-add">${RT_ICONS.plus}Añadir hábito</button>
    </div>` : "";
  return `${pulse}<div class="rt-groups">${groups}${editAdd}</div>`;
}

function routineRowHTML(item, done, edit, date, unit) {
  const days = Routine.describeDays(item);
  const label = `<span class="rt-text">${esc(item.text)}${days ? `<small>${esc(days)}</small>` : ""}</span>`;
  if (edit) {
    return `
      <li class="rt-item editing" data-id="${esc(item.id)}">
        <div class="rt-edit-row">
          <button type="button" class="rt-grab" data-action="rt-grab" aria-label="Reordenar ${esc(item.text)}">${RT_ICONS.grab}</button>
          ${label}
          <div class="rt-edit-actions">
            <button type="button" class="icon-btn" data-action="rt-item-edit" aria-label="Editar ${esc(item.text)}">${RT_ICONS.edit}</button>
            <button type="button" class="icon-btn" data-action="rt-item-del" aria-label="Borrar ${esc(item.text)}">${RT_ICONS.del}</button>
          </div>
        </div>
      </li>`;
  }
  const streak = Routine.periodStreak(state.routine, item, date);
  const streakTxt = streak >= 2 ? `${streak} ${unit}` : "";
  return `
    <li class="rt-item ${done ? "done" : ""} ${rtJustChecked.has(item.id) ? "just-done" : ""}" data-id="${esc(item.id)}">
      <button type="button" class="rt-row" data-action="rt-toggle" role="checkbox" aria-checked="${done}" aria-label="${esc(item.text)}${streakTxt ? `, racha de ${streakTxt}` : ""}">
        <span class="rt-check" aria-hidden="true">${RT_ICONS.check}</span>
        ${label}
        ${streakTxt ? `<span class="rt-streak">${streakTxt}</span>` : ""}
      </button>
    </li>`;
}

const RT_CELL_LABEL = { done: "hecho", miss: "no se hizo", pending: "hoy, sin marcar", future: "aún no llega", na: "no tocaba" };

function routineWeekHTML() {
  const all = Routine.items(state.routine);
  if (!all.length) {
    return `<p class="rt-empty"><span>Tu rutina está vacía.</span><span aria-hidden="true">·</span><button type="button" class="link-accent" data-action="rt-add">Crear hábito</button></p>`;
  }
  const now = today();
  const wk = state.routineWeek || Routine.weekKey(now);
  const s = Routine.weekStats(state.routine, wk, now);
  const pulse = `
    <div class="rt-pulse">
      <p class="rt-pulse-text" aria-live="polite">${s.due ? `${s.done} de ${s.due} cumplido${s.due === 1 ? "" : "s"}` : "Sin datos en esta semana"}</p>
      ${s.due ? `<div class="bar rt-bar" role="progressbar" aria-label="Cumplimiento de la semana" aria-valuemin="0" aria-valuemax="${s.due}" aria-valuenow="${s.done}"><span style="--p:${s.done / s.due}"></span></div>` : ""}
    </div>`;
  const dailySec = s.daily.length ? `
    <section aria-label="Cada día">
      <h2 class="rt-week-head">Cada día</h2>
      <div class="rt-grid" role="table" aria-label="Cumplimiento por día">
        <div class="rt-grid-head" aria-hidden="true">
          <div class="rt-letters">${Routine.DAY_SHORT.map((d, i) => `<b class="${s.dates[i] === now ? "today" : ""}">${d}</b>`).join("")}</div>
        </div>
        ${s.daily.map((r) => `
          <div class="rt-grid-row" role="row" data-id="${esc(r.item.id)}">
            <div class="rt-grid-info">
              <span class="rt-grid-name">${esc(r.item.text)}</span>
              <span class="rt-grid-score" aria-label="${r.done} de ${r.due} días">${r.due ? `${r.done}/${r.due}` : "—"}</span>
            </div>
            <div class="rt-cells">
              ${r.cells.map((c, i) => {
                const active = c === "done" || c === "miss" || c === "pending";
                const dayNum = Number(s.dates[i].slice(8));
                const cellKey = `${r.item.id}|${s.dates[i]}`;
                return active
                  ? `<button type="button" class="rt-cell-btn ${rtJustChecked.has(cellKey) ? "just-done" : ""}" data-action="rt-cell" data-date="${s.dates[i]}" role="checkbox" aria-checked="${c === "done"}" aria-label="${esc(r.item.text)}, ${Routine.DAY_NAME[i]} ${dayNum}${c === "pending" ? " (hoy)" : ""}" title="${Routine.DAY_NAME[i]}: ${RT_CELL_LABEL[c]}"><i class="c-${c}" aria-hidden="true"></i></button>`
                  : `<button type="button" class="rt-cell-btn" disabled aria-hidden="true" tabindex="-1"><i class="c-${c}" aria-hidden="true"></i></button>`;
              }).join("")}
            </div>
          </div>`).join("")}
      </div>
    </section>` : "";
  const periodicSec = (label, rows, targetDate) => (rows.length ? `
    <section class="rt-per-sec" aria-label="${label}">
      <h2 class="rt-group-head"><span>${label}</span></h2>
      <ul class="rt-sum-list">${rows.map((r) => {
        const cellKey = `${r.item.id}|${targetDate}`;
        const c = r.done ? "done" : "pending";
        return `
          <li class="${r.done ? "ok" : ""}" data-id="${esc(r.item.id)}">
            <span class="rt-per-name">${esc(r.item.text)}</span>
            <button type="button" class="rt-cell-btn rt-per-btn ${rtJustChecked.has(cellKey) ? "just-done" : ""}" data-action="rt-per-toggle" data-date="${targetDate}" role="checkbox" aria-checked="${r.done}" aria-label="${esc(r.item.text)}${r.done ? ", hecho" : ", pendiente"}" ${s.started ? "" : "disabled"}>
              <i class="c-${c}" aria-hidden="true"></i>
            </button>
          </li>`;
      }).join("")}</ul>
    </section>` : "");
  const weeklyDate = s.dates[0];
  const monthlyDate = s.dates[6] < now ? s.dates[6] : now;
  const reviewBox = s.review ? `
    <section class="card rt-review" aria-label="Comentario de la semana">
      <h2 class="rt-review-head">Comentario de la semana</h2>
      <p class="rt-review-text">${esc(s.review.text)}</p>
      ${s.review.by ? `<p class="rt-review-by">— ${esc(s.review.by)}</p>` : ""}
    </section>` : "";
  return `
    <div class="rt-weeknav">
      <button type="button" class="icon-btn" data-action="rt-week-prev" aria-label="Semana anterior">${RT_ICONS.prev}</button>
      <p class="rt-week-title" aria-live="polite"><span id="routine-week-label">${esc(s.label)}</span><span class="rt-week-sub">${s.current ? "Esta semana" : esc(s.week)}</span></p>
      <button type="button" class="icon-btn" data-action="rt-week-next" aria-label="Semana siguiente" ${s.current ? "disabled" : ""}>${RT_ICONS.next}</button>
    </div>
    ${pulse}
    <div class="rt-week-sections">
      ${dailySec}
      ${periodicSec("Cada semana", s.weekly, weeklyDate)}
      ${periodicSec("Cada mes", s.monthly, monthlyDate)}
      ${reviewBox}
    </div>`;
}

function renderRoutine() {
  $$("#routine-view button").forEach((b) => {
    const on = b.dataset.view === state.routineView;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  });
  $("#routine-body").innerHTML = state.routineView === "week" ? routineWeekHTML() : routineTodayHTML();
  renderHeaderActions();
}

$("#routine-view").addEventListener("click", (e) => {
  const b = e.target.closest("[data-view]");
  if (!b) return;
  state.routineView = b.dataset.view;
  state.routineEdit = false;
  state.routineWeek = null;
  renderRoutine();
});

/* Hoja para añadir o editar un pendiente de la rutina */
let routineDraft = null; // { id, text, freq, days:[…] }

function renderRoutineSheet() {
  const d = routineDraft;
  $("#routine-sheet-title").textContent = d.id ? "Editar pendiente" : "Nuevo pendiente";
  const text = $("#rt-text") ? $("#rt-text").value : d.text;
  $("#routine-sheet-body").innerHTML = `
    <label class="setting-label" for="rt-text">¿Qué quieres hacer?</label>
    <input id="rt-text" class="field" maxlength="${Routine.MAX_TEXT}" autocomplete="off" placeholder="Hacer el resumen del libro" value="${esc(text)}">
    <p class="setting-label mt-3">¿Cada cuánto?</p>
    <div class="seg" id="rt-freq" role="radiogroup" aria-label="Frecuencia">
      ${Routine.FREQS.map((f) => `<button data-freq="${f}" class="${d.freq === f ? "active" : ""}" role="radio" aria-checked="${d.freq === f}">${Routine.FREQ_LABEL[f]}</button>`).join("")}
    </div>
    ${d.freq === "daily" ? `
      <p class="setting-label mt-3">¿Qué días? <span class="muted">(${d.days.length ? esc(Routine.describeDays({ freq: "daily", days: d.days })) : "todos los días"})</span></p>
      <div class="rt-days" id="rt-days" role="group" aria-label="Días de la semana">
        ${Routine.DAY_SHORT.map((s, i) => `<button data-day="${i + 1}" class="${!d.days.length || d.days.includes(i + 1) ? "active" : ""}" aria-pressed="${!d.days.length || d.days.includes(i + 1)}" aria-label="${Routine.DAY_NAME[i]}">${s}</button>`).join("")}
      </div>` : ""}
    <p id="rt-error" class="rem-error mt-2 text-xs" role="alert"></p>
    <button class="btn-primary mt-3 w-full py-3" data-action="rt-save">Guardar</button>
    ${d.id ? `<button class="btn-danger-soft mt-2 w-full py-3" data-action="rt-delete">Eliminar</button>` : ""}`;
}

function openRoutineSheet(item) {
  routineDraft = item
    ? { id: item.id, text: item.text, freq: item.freq, days: [...item.days] }
    : { id: null, text: "", freq: "daily", days: [] };
  $("#routine-sheet-body").innerHTML = "";
  renderRoutineSheet();
  openSheet("#routine-sheet");
  if (!item) $("#rt-text").focus();
}
const closeRoutineSheet = () => { closeSheet("#routine-sheet"); routineDraft = null; };
$("#routine-sheet-close").addEventListener("click", closeRoutineSheet);
$("#routine-sheet").addEventListener("click", (e) => {
  if (e.target === $("#routine-sheet")) return closeRoutineSheet();
  const d = routineDraft;
  if (!d) return;
  const freq = e.target.closest("[data-freq]"), day = e.target.closest("[data-day]"), act = e.target.closest("[data-action]");
  if (freq) { d.freq = freq.dataset.freq; renderRoutineSheet(); return; }
  if (day) { // sin días marcados = todos; al tocar uno se pasa a elegir días concretos
    const n = Number(day.dataset.day);
    const set = new Set(d.days.length ? d.days : [1, 2, 3, 4, 5, 6, 7]);
    if (set.has(n)) set.delete(n); else set.add(n);
    if (!set.size) return; // al menos un día
    d.days = Routine.cleanDays([...set]);
    renderRoutineSheet();
    return;
  }
  if (!act) return;
  if (act.dataset.action === "rt-save") {
    const data = { text: $("#rt-text").value, freq: d.freq, days: d.freq === "daily" ? d.days : [] };
    const ok = d.id ? Routine.updateItem(state.routine, d.id, data) : Routine.addItem(state.routine, data, Date.now(), uid());
    if (!ok) { $("#rt-error").textContent = "Escribe qué quieres hacer."; return; }
    commitRoutine();
    closeRoutineSheet();
    renderRoutine();
  } else if (act.dataset.action === "rt-delete") {
    const item = state.routine.find((r) => r.id === d.id);
    askConfirm(`¿Eliminar «${item ? item.text : ""}» de tu rutina?`).then((yes) => {
      if (!yes) return;
      Routine.removeItem(state.routine, d.id);
      commitRoutine();
      closeRoutineSheet();
      renderRoutine();
    });
  }
});
$("#routine-sheet").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.id === "rt-text") { e.preventDefault(); $("#routine-sheet [data-action=rt-save]").click(); }
});

/* Reordenar arrastrando el asa en modo edición */
let rtDrag = null;
$("#routine-body").addEventListener("pointerdown", (e) => {
  const grab = e.target.closest("[data-action='rt-grab']");
  if (!grab || e.button) return;
  const li = grab.closest(".rt-item.editing[data-id]");
  if (!li) return;
  e.preventDefault();
  try { grab.setPointerCapture(e.pointerId); } catch { /* sin captura */ }
  rtDrag = { grab, li, id: li.dataset.id, y0: e.clientY, dy: 0, pid: e.pointerId };
  li.style.zIndex = "2";
  li.style.transition = "none";
});
document.addEventListener("pointermove", (e) => {
  if (!rtDrag || e.pointerId !== rtDrag.pid) return;
  rtDrag.dy = e.clientY - rtDrag.y0;
  rtDrag.li.style.transform = `translateY(${rtDrag.dy}px)`;
});
function endRtDrag(e) {
  if (!rtDrag || e.pointerId !== rtDrag.pid) return;
  const { li, id, dy } = rtDrag;
  rtDrag = null;
  const rowH = li.offsetHeight || 52;
  const shift = e.type === "pointercancel" ? 0 : Math.round(dy / rowH);
  li.style.transform = ""; li.style.transition = ""; li.style.zIndex = "";
  if (!shift) return;
  const dir = shift > 0 ? 1 : -1;
  let moved = false;
  for (let k = 0; k < Math.abs(shift); k++) {
    if (Routine.moveItem(state.routine, id, dir)) moved = true;
  }
  if (moved) { commitRoutine(); renderRoutine(); }
}
document.addEventListener("pointerup", endRtDrag);
document.addEventListener("pointercancel", endRtDrag);
$("#routine-body").addEventListener("keydown", (e) => {
  const grab = e.target.closest("[data-action='rt-grab']");
  if (!grab || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
  const li = grab.closest(".rt-item.editing[data-id]");
  if (!li) return;
  e.preventDefault();
  const id = li.dataset.id;
  if (Routine.moveItem(state.routine, id, e.key === "ArrowUp" ? -1 : 1)) {
    commitRoutine();
    renderRoutine();
    $(`#routine-body .rt-item[data-id="${CSS.escape(id)}"] .rt-grab`)?.focus();
  }
});

$("#routine-body").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const li = btn.closest("[data-id]");
  const item = li && state.routine.find((r) => r.id === li.dataset.id && r.kind === "item");
  const now = today();
  switch (btn.dataset.action) {
    case "rt-toggle": // un toque marca o desmarca
      if (!item) break;
      if (Routine.toggle(state.routine, item, now, Date.now())) {
        markRoutineJustChecked(item.id);
        if (state.settings.estilo === "vivo" && navigator.vibrate) navigator.vibrate(8);
      }
      commitRoutine();
      renderRoutine();
      break;
    case "rt-cell": // corregir un día de la semana que se olvidó marcar
      if (!item || !btn.dataset.date || btn.dataset.date > now) break;
      if (Routine.toggle(state.routine, item, btn.dataset.date, Date.now())) {
        markRoutineJustChecked(`${item.id}|${btn.dataset.date}`);
        if (state.settings.estilo === "vivo" && navigator.vibrate) navigator.vibrate(8);
      }
      commitRoutine();
      renderRoutine();
      break;
    case "rt-per-toggle":
      if (!item || !btn.dataset.date) break;
      if (Routine.toggle(state.routine, item, btn.dataset.date, Date.now())) {
        markRoutineJustChecked(`${item.id}|${btn.dataset.date}`);
        if (state.settings.estilo === "vivo" && navigator.vibrate) navigator.vibrate(8);
      }
      commitRoutine();
      renderRoutine();
      break;
    case "rt-edit": state.routineEdit = !state.routineEdit; renderRoutine(); break;
    case "rt-open-week": state.routineView = "week"; state.routineWeek = null; renderRoutine(); window.scrollTo(0, 0); break;
    case "rt-add": openRoutineSheet(null); break;
    case "rt-item-edit": if (item) openRoutineSheet(item); break;
    case "rt-item-del": {
      if (!item) break;
      const before = clone(state.routine);
      Routine.removeItem(state.routine, item.id);
      commitRoutine();
      renderRoutine();
      showUndo("Hábito borrado", () => {
        state.routine = before;
        commitRoutine();
        renderRoutine();
      });
      break;
    }
    case "rt-up": case "rt-down":
      if (item && Routine.moveItem(state.routine, item.id, btn.dataset.action === "rt-up" ? -1 : 1)) { commitRoutine(); renderRoutine(); }
      break;
    case "rt-week-prev": case "rt-week-next":
      state.routineWeek = Routine.shiftWeek(state.routineWeek || Routine.weekKey(now), btn.dataset.action === "rt-week-prev" ? -1 : 1);
      if (state.routineWeek >= Routine.weekKey(now)) state.routineWeek = null;
      renderRoutine();
      break;
  }
});

/* ---------- Trabajo: oportunidades e ingresos ----------
   La lógica está en work.js. Se guardan y sincronizan por el mismo canal que la rutina (commitRoutine). */
let workDraft = null;      // oportunidad o ingreso que se está añadiendo o editando
let workStatusId = null;   // oportunidad cuyo estado se está cambiando

const WORK_MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const WORK_EXT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>`;
function shortDate(iso) {
  const [, m, d] = String(iso).split("-").map(Number);
  return `${d} ${WORK_MONTHS[m - 1]}`;
}
function mondayKey(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() - ((dt.getDay() + 6) % 7));
  return dateStr(dt);
}
function shiftDateKey(iso, n) {
  const [y, m, d] = String(iso).split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + n);
  return dateStr(dt);
}

function oppRowHTML(o, now) {
  const info = Work.closeInfo(o, now);
  let closeTxt = "", closeLvl = "";
  if (info) {
    closeTxt = info.days < 0 ? `Cerrada · ${shortDate(o.closes)}`
      : info.days > 7 ? `Cierra ${shortDate(o.closes)}`
      : info.text;
    closeLvl = (o.status === "discarded" || o.status === "replied") ? "" : info.level;
  }
  const noteLine = o.note ? o.note.replace(/\s*\n+\s*/g, " · ") : "";
  const sub = [o.source, noteLine].filter(Boolean).join(" · ");
  const metaAria = [o.title, closeTxt, sub].filter(Boolean).join(". ") + ". Editar";
  return `
    <li class="wk-card s-${o.status}" data-id="${esc(o.id)}">
      <div class="wk-row-inner">
        <button type="button" class="wk-row-btn" data-action="wk-edit" aria-label="${esc(metaAria)}">
          <span class="wk-title">${esc(o.title)}</span>
          ${closeTxt ? `<span class="wk-close ${closeLvl}">${esc(closeTxt)}</span>` : ""}
          ${sub ? `<span class="wk-src">${esc(sub)}</span>` : ""}
        </button>
        ${o.url ? `<a class="icon-btn wk-link" href="${esc(o.url)}" target="_blank" rel="noopener noreferrer" aria-label="Abrir oferta: ${esc(o.title)}">${WORK_EXT_ICON}</a>` : ""}
      </div>
    </li>`;
}

function renderWork() {
  const views = `
    <div class="tab-rail" id="work-view" role="tablist" aria-label="Qué ver en Trabajo">
      <button type="button" data-view="opps" class="${state.workView === "opps" ? "active" : ""}" role="tab" aria-selected="${state.workView === "opps"}"><span>Oportunidades</span></button>
      <button type="button" data-view="income" class="${state.workView === "income" ? "active" : ""}" role="tab" aria-selected="${state.workView === "income"}"><span>Ingresos</span></button>
    </div>`;
  if (state.workView === "income") { renderIncome(views); renderHeaderActions(); return; }
  const now = today(), c = Work.counts(state.work);
  const allRows = Work.opps(state.work, { all: true });
  const groupKeys = state.workAll ? Work.STATUSES : ["review", "applied", "replied"];
  const groupsHtml = groupKeys.map((st) => {
    const items = allRows.filter((o) => o.status === st);
    if (!items.length) return "";
    const lbl = st === "discarded" ? "Descartadas" : Work.STATUS_LABEL[st];
    return `
      <section class="wk-group" data-status="${st}" aria-label="${lbl}, ${items.length}">
        <h2 class="wk-group-head"><span>${lbl}</span><span class="count">${items.length}</span></h2>
        <ul class="wk-list">${items.map((o) => oppRowHTML(o, now)).join("")}</ul>
      </section>`;
  }).join("");
  const activeCount = c.review + c.applied + c.replied;
  const discBar = c.discarded ? `
    <div class="wk-disc-bar">
      <button type="button" class="wk-disc-btn" data-action="wk-toggle-disc" aria-expanded="${state.workAll}">${state.workAll ? `Ocultar descartadas (${c.discarded})` : `Ver descartadas (${c.discarded})`}</button>
    </div>` : "";
  const emptyHtml = !c.total
    ? `<p class="wk-empty"><span>Aún no hay oportunidades.</span><span aria-hidden="true">·</span><button type="button" class="link-accent" data-action="wk-add-link">Añadir oportunidad</button></p>`
    : (!activeCount && !state.workAll ? `<p class="wk-empty"><span>No hay oportunidades activas.</span></p>` : "");
  $("#work-body").innerHTML = `${views}
    ${c.total ? `<p id="work-count" aria-hidden="true">${c.review} por revisar · ${c.applied} aplicada${c.applied === 1 ? "" : "s"} · ${c.replied} con respuesta</p>` : ""}
    ${groupsHtml ? `<div class="wk-groups">${groupsHtml}${discBar}</div>` : `${emptyHtml}${discBar}`}`;
  renderHeaderActions();
}

/* Ingresos: total del mes con su desglose por tipo, y la lista de trabajos pagados agrupada por semana */
function renderIncome(views) {
  const curMonth = today().slice(0, 7);
  const month = state.incMonth || curMonth, t = Work.monthTotal(state.work, month);
  const now = today(), thisMon = mondayKey(now), lastMon = shiftDateKey(thisMon, -7);
  const pays = Work.incomes(state.work, month);
  const byWeek = new Map();
  pays.forEach((r) => {
    const wk = mondayKey(r.date);
    if (!byWeek.has(wk)) byWeek.set(wk, []);
    byWeek.get(wk).push(r);
  });
  const weeksHtml = [...byWeek.entries()].map(([wk, rows]) => {
    const wkLabel = wk === thisMon ? "Esta semana" : wk === lastMon ? "Semana pasada" : `Semana del ${shortDate(wk)}`;
    return `
      <section class="inc-week" aria-label="${wkLabel}">
        <h3 class="inc-week-head">${wkLabel}</h3>
        <ul class="inc-week-list">
          ${rows.map((r) => `
            <li>
              <button type="button" class="inc-row" data-action="inc-edit" data-id="${esc(r.id)}" aria-label="${esc(`${r.client}, ${shortDate(r.date)}, ${Work.TYPE_LABEL[r.type]}, ${Work.money(r.amount)}. Editar`)}">
                <span class="inc-row-inner">
                  <span class="inc-row-body">
                    <span class="inc-client">${esc(r.client)}</span>
                    <span class="inc-meta">${shortDate(r.date)} · ${Work.TYPE_LABEL[r.type]}</span>
                  </span>
                  <span class="inc-amount">${Work.money(r.amount)}</span>
                </span>
              </button>
            </li>`).join("")}
        </ul>
      </section>`;
  }).join("");
  const split = Work.TYPES.filter((k) => t.byType[k] > 0).map((k) => `${Work.TYPE_LABEL[k]} ${Work.money(t.byType[k])}`).join(" · ");
  const [yr] = month.split("-").map(Number);
  const curYear = Number(curMonth.slice(0, 4));
  const mesSolo = Work.monthLabel(month).split(" ")[0].toLowerCase() + (yr !== curYear ? ` de ${yr}` : "");
  $("#work-body").innerHTML = `${views}
    <div class="inc-month">
      <button type="button" class="icon-btn" data-action="inc-prev" aria-label="Mes anterior">${RT_ICONS.prev}</button>
      <h2 class="inc-month-title" id="inc-month" aria-live="polite">${Work.monthLabel(month)}</h2>
      <button type="button" class="icon-btn" data-action="inc-next" aria-label="Mes siguiente" ${month >= curMonth ? "disabled" : ""}>${RT_ICONS.next}</button>
    </div>
    ${t.count ? `
      <div class="inc-total">
        <p class="inc-sum" id="inc-total" aria-label="Total de ${mesSolo}: ${Work.money(t.total)}">${Work.money(t.total)}</p>
        ${split ? `<p class="inc-split" id="inc-split">${split}</p>` : ""}
      </div>
      <div class="inc-list">${weeksHtml}</div>
    ` : `<p class="inc-empty"><span>No hay ingresos en ${mesSolo}.</span><span aria-hidden="true">·</span><button type="button" class="link-accent" data-action="inc-add-link">Añadir ingreso</button></p>`}`;
}

function renderIncomeSheet() {
  const d = workDraft;
  $("#work-sheet-title").textContent = d.id ? "Editar ingreso" : "Nuevo ingreso";
  $("#work-sheet-body").innerHTML = `
    <label class="setting-label" for="inc-client">Cliente</label>
    <input id="inc-client" class="field" maxlength="${Work.MAX_CLIENT}" autocomplete="off" placeholder="Nombre del cliente" value="${esc(d.client)}">
    <label class="setting-label mt-3" for="inc-amount">Monto en pesos</label>
    <input id="inc-amount" class="field" inputmode="numeric" autocomplete="off" placeholder="150.000" value="${d.amount ? Work.money(d.amount).slice(2) : ""}">
    <div class="flex gap-2 mt-3">
      <div class="flex-1 min-w-0"><label class="setting-label" for="inc-date">Fecha</label><input id="inc-date" class="field" type="date" value="${esc(d.date)}"></div>
      <div class="flex-1 min-w-0"><label class="setting-label" for="inc-type">Tipo</label>
        <select id="inc-type" class="field">${Work.TYPES.map((k) => `<option value="${k}" ${d.type === k ? "selected" : ""}>${Work.TYPE_LABEL[k]}</option>`).join("")}</select></div>
    </div>
    <p id="wk-error" class="rem-error mt-2 text-xs" role="alert"></p>
    <button class="btn-primary mt-3 w-full py-3" data-action="inc-save">Guardar</button>
    ${d.id ? `<button class="btn-danger-soft mt-2 w-full py-3" data-action="inc-delete">Eliminar</button>` : ""}`;
}

function openIncomeSheet(rec) {
  const month = state.incMonth || today().slice(0, 7);
  workDraft = rec ? { ...rec } : { id: null, kind: "income", client: "", amount: 0, date: month === today().slice(0, 7) ? today() : month + "-01", type: "claude" };
  renderIncomeSheet();
  openSheet("#work-sheet");
  if (!rec) $("#inc-client").focus();
}

function renderWorkSheet() {
  const d = workDraft;
  $("#work-sheet-title").textContent = d.id ? "Editar oportunidad" : "Nueva oportunidad";
  $("#work-sheet-body").innerHTML = `
    <label class="setting-label" for="wk-title">Trabajo u oferta</label>
    <input id="wk-title" class="field" maxlength="${Work.MAX_TITLE}" autocomplete="off" placeholder="Redactor remoto de fin de semana" value="${esc(d.title)}">
    <label class="setting-label mt-3" for="wk-url">Enlace</label>
    <input id="wk-url" class="field" type="url" inputmode="url" maxlength="${Work.MAX_URL}" autocomplete="off" placeholder="https://…" value="${esc(d.url)}">
    <div class="flex gap-2 mt-3">
      <div class="flex-1 min-w-0"><label class="setting-label" for="wk-closes">Cierra el</label><input id="wk-closes" class="field" type="date" value="${esc(d.closes)}"></div>
      <div class="flex-1 min-w-0"><label class="setting-label" for="wk-state">Estado</label>
        <select id="wk-state" class="field">${Work.STATUSES.map((s) => `<option value="${s}" ${d.status === s ? "selected" : ""}>${Work.STATUS_LABEL[s]}</option>`).join("")}</select></div>
    </div>
    <label class="setting-label mt-3" for="wk-source">Origen</label>
    <input id="wk-source" class="field" maxlength="${Work.MAX_SOURCE || 60}" autocomplete="off" placeholder="Por ejemplo: LinkedIn" value="${esc(d.source || "")}">
    <label class="setting-label mt-3" for="wk-note">Nota</label>
    <textarea id="wk-note" class="field" rows="3" maxlength="${Work.MAX_NOTE}" placeholder="Pago, requisitos, a quién escribir…">${esc(d.note)}</textarea>
    <p id="wk-error" class="rem-error mt-2 text-xs" role="alert"></p>
    <button class="btn-primary mt-3 w-full py-3" data-action="wk-save">Guardar</button>
    ${d.id ? `<button class="btn-danger-soft mt-2 w-full py-3" data-action="wk-delete">Eliminar</button>` : ""}`;
}

function openWorkSheet(opp) {
  workDraft = opp ? { ...opp } : { id: null, title: "", url: "", closes: "", status: "review", note: "", source: "" };
  renderWorkSheet();
  openSheet("#work-sheet");
  if (!opp) $("#wk-title").focus();
}
const closeWorkSheet = () => { closeSheet("#work-sheet"); workDraft = null; };
$("#work-sheet-close").addEventListener("click", closeWorkSheet);
$("#work-sheet").addEventListener("click", (e) => {
  if (e.target === $("#work-sheet")) return closeWorkSheet();
  const act = e.target.closest("[data-action]"), d = workDraft;
  if (!act || !d) return;
  if (act.dataset.action === "wk-save") {
    const url = $("#wk-url").value.trim();
    const data = { title: $("#wk-title").value, url, closes: $("#wk-closes").value, status: $("#wk-state").value, note: $("#wk-note").value, source: $("#wk-source") ? $("#wk-source").value : d.source };
    const err = (t) => { $("#wk-error").textContent = t; };
    if (!data.title.trim()) return err("Escribe el nombre del trabajo u oferta.");
    if (url && !Work.cleanUrl(url)) return err("El enlace debe empezar con https:// o http:// y no llevar espacios.");
    if (d.id) Work.update(state.work, d.id, data); else Work.add(state.work, data, Date.now(), uid());
    commitRoutine();
    closeWorkSheet();
    renderWork();
  } else if (act.dataset.action === "inc-save") {
    const data = { client: $("#inc-client").value, amount: $("#inc-amount").value, date: $("#inc-date").value, type: $("#inc-type").value };
    const err = (t) => { $("#wk-error").textContent = t; };
    if (!data.client.trim()) return err("Escribe el nombre del cliente.");
    if (!(Work.parseAmount(data.amount) > 0)) return err("Escribe el monto en pesos, sin centavos (por ejemplo 150.000).");
    if (!Work.isDate(data.date)) return err("Elige la fecha del pago.");
    if (d.id) Work.update(state.work, d.id, data); else Work.addIncome(state.work, data, Date.now(), uid());
    state.incMonth = data.date.slice(0, 7) === today().slice(0, 7) ? null : data.date.slice(0, 7);
    commitRoutine();
    closeWorkSheet();
    renderWork();
  } else if (act.dataset.action === "inc-delete") {
    askConfirm(`¿Eliminar el ingreso de «${d.client}»?`).then((yes) => {
      if (!yes) return;
      Work.remove(state.work, d.id);
      commitRoutine();
      closeWorkSheet();
      renderWork();
    });
  } else if (act.dataset.action === "wk-delete") {
    askConfirm(`¿Eliminar «${d.title}»?`).then((yes) => {
      if (!yes) return;
      Work.remove(state.work, d.id);
      commitRoutine();
      closeWorkSheet();
      renderWork();
    });
  }
});

/* Cambiar el estado con un toque: se abre la lista de los cuatro estados */
$("#work-status").addEventListener("click", (e) => {
  const b = e.target.closest("[data-status]");
  if (b && workStatusId && Work.setStatus(state.work, workStatusId, b.dataset.status)) { commitRoutine(); renderWork(); }
  if (b || e.target === $("#work-status")) { closeSheet("#work-status"); workStatusId = null; }
});

$("#work-body").addEventListener("click", (e) => {
  const filter = e.target.closest("#work-filter [data-all]");
  if (filter) { state.workAll = filter.dataset.all === "1"; renderWork(); return; }
  const view = e.target.closest("#work-view [data-view]");
  if (view) { state.workView = view.dataset.view; renderWork(); return; }
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const card = btn.closest("[data-id]");
  const opp = card && state.work.find((r) => r.id === card.dataset.id);
  switch (btn.dataset.action) {
    case "wk-add": case "wk-add-link": openWorkSheet(null); break;
    case "inc-add": case "inc-add-link": openIncomeSheet(null); break;
    case "wk-toggle-disc": state.workAll = !state.workAll; renderWork(); break;
    case "inc-edit": { const rec = state.work.find((r) => r.id === btn.dataset.id); if (rec) openIncomeSheet(rec); break; }
    case "inc-prev": case "inc-next": {
      const next = Work.shiftMonth(state.incMonth || today().slice(0, 7), btn.dataset.action === "inc-prev" ? -1 : 1);
      state.incMonth = next >= today().slice(0, 7) ? null : next;
      renderWork();
      break;
    }
    case "wk-edit": if (opp) openWorkSheet(opp); break;
    case "wk-status":
      if (!opp) break;
      workStatusId = opp.id;
      $("#work-status-title").textContent = opp.title;
      $("#work-status-list").innerHTML = Work.STATUSES.map((s) => `<button data-status="${s}" class="${s === opp.status ? "active" : ""}">${Work.STATUS_LABEL[s]}${s === opp.status ? " ✓" : ""}</button>`).join("");
      openSheet("#work-status");
      break;
  }
});

/* ---------- Instalación y modo sin conexión ---------- */
if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
}

/* ---------- Inicio ---------- */
if (!TITLES[state.tab]) state.tab = "tasks";
if (!["all", "pending", "done"].includes(state.filter)) state.filter = "all";
// Un borrador nuevo sin guardar no sobrevive a una recarga
state.books = state.books.filter((b) => !b.isNew);
initTheme();
applyTheme();
if (!state.settings.homeIntro) {
  state.settings.homeIntro = 1;
  if (localStorage.getItem(KEYS.tab) && (state.tasks.length || state.routine.length || state.work.length)) state.tab = "home";
}
showTab(state.tab);
renderTasks();
renderBooks();
renderSettings();
// migración de datos: registra el estado actual y guarda (sellos de sincronización, estado de avisos)
Sync.prime("tasks", state.tasks, tracker, Date.now());
Sync.prime("books", state.books, tracker, Date.now());
Sync.prime("routine", routineAll(), tracker, Date.now());
save(KEYS.tasks, state.tasks);
save(KEYS.books, state.books);
save(KEYS.routine, routineAll());
save(KEYS.settings, state.settings);
runReminders();
schedulePushSync();
handleLinkHash();
handleTaskHash();
window.addEventListener("hashchange", () => { handleLinkHash(); handleTaskHash(); });
scheduleSync(300);
setInterval(() => { if (!document.hidden) scheduleSync(0); }, 20000); // con la app a la vista, mira si hay cambios cada 20 s
let routineDay = today();
setInterval(() => {
  runReminders();
  // no se redibuja mientras usas la lista (perdería el foco o la posición)
  if (state.editingTask === null && !document.activeElement?.closest?.("#tab-tasks")) renderTasks();
  // al cambiar el día, la rutina empieza de nuevo
  if (today() !== routineDay) { routineDay = today(); if (state.tab === "routine" && !routineDraft) renderRoutine(); }
}, 30000);

"use strict";

/* ---------- Almacenamiento ---------- */
const APP_VERSION = "0.25.0-beta";

const KEYS = {
  tasks: "prod.tasks", books: "prod.books", filter: "prod.filter", tab: "prod.tab",
  settings: "prod.settings", collapsed: "prod.collapsed",
  remstate: "prod.remstate", sync: "prod.sync", tomb: "prod.tomb", routine: "prod.routine",
  capDrafts: "prod.capdrafts", // solo en este dispositivo: capítulos a medio escribir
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
  incMonth: null,          // mes que se mira en Ingresos, "AAAA-MM" (null = el actual)
  routineOther: [],        // registros de ese canal que esta versión no entiende: se conservan y sincronizan sin tocarlos
  bookFilter: "all",       // lista de resúmenes: "all", "reading" o "done"
  book: null,              // libro que se está mirando (null = el que lees)
  shelf: false,            // en el celular, mostrar la lista de libros en vez del libro
  cap: 0,                  // capítulo desde el que se lee (0 = los dos últimos)
  capEdit: 0,              // en el computador, capítulo que se corrige dentro del texto
  capDrafts: load(KEYS.capDrafts, {}) || {}, // lo escrito sin guardar de cada capítulo: "libro|capítulo" -> texto
  chapterBook: null,       // libro cuyo capítulo se está escribiendo (hoja del celular)
  routineWeek: null,       // semana que se mira en el resumen (null = la actual)
  routineEdit: false,      // modo «editar rutina»
  filter: load(KEYS.filter, "all"),
  tab: load(KEYS.tab, "tasks"),
  settings: { theme: "", priorityStyle: "bold", groupBy: "date", notifyHere: true, ...load(KEYS.settings, {}) },
  remState: load(KEYS.remstate, {}),   // qué avisos ya sonaron EN ESTE dispositivo (no se sincroniza)
  sync: { code: "", space: "", lastSeq: 0, lastPushAt: 0, ...load(KEYS.sync, {}) },
  tombs: load(KEYS.tomb, []),          // borrados pendientes de propagar
  collapsed: { done: true, ...load(KEYS.collapsed, {}) },
  newPriority: "medium",
  editing: new Set(),      // ids de resúmenes en edición
  openBook: null,          // id del libro que se está editando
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


/* ---------- Tema (claro / oscuro con interruptor) ---------- */
const hostTheme = document.documentElement.dataset.theme || ""; // el visor de betas puede fijar uno
function initTheme() { // la primera vez toma el tema del sistema y queda fijo
  if (state.settings.theme === "light" || state.settings.theme === "dark") return;
  state.settings.theme = hostTheme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  save(KEYS.settings, state.settings);
}
const PRIO_STYLES = ["bold", "signs", "dot", "border"]; // cómo se ve la prioridad (lo dibuja tablero.css con body[data-prioridad])
function applyTheme() {
  const dark = state.settings.theme === "dark";
  document.documentElement.dataset.theme = state.settings.theme;
  document.body.dataset.prioridad = PRIO_STYLES.includes(state.settings.priorityStyle) ? state.settings.priorityStyle : "bold";
  aplicaMenu();
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? "#13161b" : "#ffffff";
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
const EJEMPLOS = { routine: "cada día leer", work: "cobré 50 mil a Ana" }; // lo que propone «Anotar» en cada sección
const TITLES = { home: "Inicio", tasks: "Pendientes", routine: "Rutina", work: "Trabajo", books: "Resúmenes" };
/* Secciones que se pueden quitar del menú en Ajustes. Solo se esconde el botón: los datos no se tocan,
   y los enlaces que llevan a esa sección siguen funcionando. Siempre queda al menos una. */
function seccionesOcultas() {
  const ocultas = (Array.isArray(state.settings.hiddenTabs) ? state.settings.hiddenTabs : []).filter((t) => Object.hasOwn(TITLES, t));
  return ocultas.length < Object.keys(TITLES).length ? ocultas : [];
}
function aplicaMenu() {
  const ocultas = seccionesOcultas();
  $$(".nav-btn").forEach((b) => { b.hidden = ocultas.includes(b.dataset.tab); });
}
function primeraVisible() { return Object.keys(TITLES).find((t) => !seccionesOcultas().includes(t)); }

function showTab(tab) {
  if (!TITLES[tab]) tab = "tasks";
  state.tab = tab;
  save(KEYS.tab, tab);
  document.body.dataset.tab = tab;
  document.body.classList.remove("leyendo"); // al cambiar de sección vuelven el menú y los controles
  $("#tab-home").classList.toggle("hidden", tab !== "home");
  $("#tab-tasks").classList.toggle("hidden", tab !== "tasks");
  $("#tab-routine").classList.toggle("hidden", tab !== "routine");
  $("#tab-books").classList.toggle("hidden", tab !== "books");
  $("#tab-work").classList.toggle("hidden", tab !== "work");
  $$(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  const eb = $("#page-eyebrow");
  if (eb && tab !== "home") { eb.classList.add("hidden"); eb.textContent = ""; }
  $("#page-title").textContent = TITLES[tab];
  $("#page-sub").textContent = "";
  if (tab === "routine") renderRoutine(); else leaveRoutine();
  if (tab === "work") renderWork(); else if (workDraft) closeWorkSheet();
  if (tab === "books") entrarLibros(); else salirLibros();
  if (tab === "tasks") renderTasks(); else renderFicha();
  if (typeof renderHome === "function") { if (tab === "home") renderHome(); else homeKeep.clear(); }
  window.QuickCapture?.ejemplo(EJEMPLOS[tab]);
  window.scrollTo(0, 0);
}

$$(".nav-btn").forEach((b) => b.addEventListener("click", () => { cierraPantallas(); showTab(b.dataset.tab); }));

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

const metaSvg = (name, d) => `<svg class="meta-i" data-i="${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const META_ICON = {
  cal: metaSvg("cal", "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM16 3v4M8 3v4M3 10h18"),
  bell: metaSvg("bell", "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0"),
};

/* Dato de la fila: el día va al margen de la agenda, así que aquí solo queda lo vencido y la hora del aviso */
function taskDato(t, conDia) {
  const overdue = t.due && !t.done && t.due < today();
  const next = t.done ? null : Reminders.nextFires(t, Date.now(), 60, 1, deviceId())[0];
  const stamp = next ? Reminders.fmtStamp(next.ms) : "", mismoDia = next && t.due === dateStr(new Date(next.ms));
  const dia = !t.due ? "" : overdue ? `<b class="etiqueta">${dueLabel(t.due)}</b>` : conDia ? dueLabel(t.due) : "";
  const aviso = stamp ? `<span class="aviso">${META_ICON.bell}${mismoDia ? stamp.split(", ").pop() : stamp}</span>` : "";
  return dia || aviso ? `<span class="due-label ${overdue ? "overdue" : ""}">${dia}${aviso}</span>` : "";
}

function taskHTML(t) {
  const hasNotes = (t.doc || []).some((b) => b.text.trim());
  const prioLabel = PRIORITIES.find((p) => p.key === t.priority)?.label ?? "";
  return `
    <li class="task-item ${t.done ? "done" : ""}" data-id="${t.id}" data-prio="${t.priority}">
      <input type="checkbox" ${t.done ? "checked" : ""} aria-label="Completada">
      <div class="task-main" data-action="menu-task" role="button" tabindex="0" aria-haspopup="dialog">
        <div class="task-text"${alignAttr(t.align)}>${RT.toHTML(t.text, t.marks)}</div>
        ${taskDato(t, t.done || state.settings.groupBy === "priority")}
      </div>
      <button class="icon-btn task-notes-btn ${hasNotes ? "has-notes" : ""}" data-action="notes-task" aria-label="Notas de la tarea">${NOTEBOOK_ICON}</button>
      <span class="dot" role="img" aria-label="Prioridad ${prioLabel.toLowerCase()}"></span>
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
  // Agenda: un grupo por día. El número va al margen; lo que no tiene fecha queda al final
  const dias = new Map();
  sortTasks(active).forEach((t) => { const k = t.due || "nodate"; if (!dias.has(k)) dias.set(k, []); dias.get(k).push(t); });
  return [...dias].map(([key, tasks]) => ({ key, tasks, dia: key, hoy: key === now }));
}

function diaHTML(k) { // «23 hoy», «25 vie», «4 ene»
  if (k === "nodate") return `<small>sin<br>fecha</small>`;
  const d = new Date(k + "T00:00:00"), n = Math.round((d - new Date(today() + "T00:00:00")) / 86400000);
  const pie = n === 0 ? "hoy" : n === 1 ? "mañana" : d.toLocaleDateString("es", n > 6 || n < -6 ? { month: "short" } : { weekday: "short" }).replace(".", "");
  return `<b>${d.getDate()}</b><small>${pie}</small>`;
}
function groupHTML(g) {
  const nombre = g.label || (g.dia === "nodate" ? "Sin fecha" : dueLabel(g.dia));
  return `
    <section class="group jornada" data-group="${g.key}"${g.hoy ? " data-hoy" : ""} aria-label="${nombre}">
      <div class="dia">${g.dia ? diaHTML(g.dia) : `<b class="nivel">${g.label}</b>`}</div>
      <ul class="group-list">${g.tasks.map(taskHTML).join("")}</ul>
    </section>`;
}
const cuantas = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
/* Titular de Pendientes: cuánto falta y qué aprieta */
function renderTaskTitle(active, done) {
  if (state.tab !== "tasks") return;
  const now = today(), v = active.filter((t) => t.due && t.due < now).length, h = active.filter((t) => t.due === now).length;
  $("#page-title").textContent = active.length ? `${active.length} por hacer` : "Nada por hacer";
  const sub = active.length ? [h ? `${h} hoy` : "", v ? cuantas(v, "vencida", "vencidas") : ""].filter(Boolean).join(", ") || "Nada para hoy" : done.length ? cuantas(done.length, "hecha", "hechas") : "";
  $("#page-sub").textContent = sub;
}

function renderTasks() {
  const active = state.tasks.filter((t) => !t.done), done = state.tasks.filter((t) => t.done);
  const abiertas = done.length > 0 && (state.collapsed.done === false || !active.length);
  renderTaskTitle(active, done);
  $("#task-groups").innerHTML = buildGroups(active).filter((g) => g.tasks.length).map(groupHTML).join("") + (abiertas ? `
    <section class="group hechas" data-group="done" aria-label="Hechas">
      <button class="clear-done" data-action="clear-done">Borrar las hechas</button>
      <ul class="group-list">${done.map(taskHTML).join("")}</ul>
    </section>` : "");
  const verHechas = $("#ver-hechas");
  verHechas.classList.toggle("hidden", !done.length || !active.length);
  verHechas.setAttribute("aria-expanded", String(abiertas));
  verHechas.innerHTML = `<span class="count">${done.length}</span> ${done.length === 1 ? "hecha" : "hechas"}`;
  $("#task-zone").classList.toggle("hidden", !active.length);
  $$("#task-zone .seg button").forEach((b) => { const on = b.dataset.value === state.settings.groupBy; b.classList.toggle("active", on); b.setAttribute("aria-checked", String(on)); });
  $("#task-empty").classList.toggle("hidden", active.length > 0);
  $("#new-priority").innerHTML = prioChipsHTML(state.newPriority, "new");
  renderAttention();
  renderWidget();
  renderFicha();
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
      state.settings = { theme: "", priorityStyle: "bold", groupBy: "date", notifyHere: true, ...load(KEYS.settings, {}) };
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
/* Ajustes y Mensajes son pantallas: tapan la sección pero dejan el menú a mano, y solo hay una a la vez */
const PANTALLAS = ["#settings", "#claude-sheet"];
const cierraPantallas = (menos) => PANTALLAS.forEach((id) => { if (id !== menos && capas.includes(id)) cerrarCapa(id); });
function abrePantalla(id) { cierraPantallas(id); if (!capas.includes(id)) openSheet(id); }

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
  if (!PANTALLAS.includes(id)) (el.getAttribute("role") === "dialog" ? el : el.querySelector('[role="dialog"]'))?.setAttribute("aria-modal", "true");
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
function cerrarCapa(id) {
  if (id === "#notes-page") closeNotes();
  else if (id === "#book-page") closeBook();
  else if (id === "#book-shelf") { state.shelf = false; renderBookView(); }
  else if (id === "#work-sheet") closeWorkSheet();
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
  if (!capas.length) return;
  const menu = $("#slash-menu");
  if (menu && !menu.classList.contains("hidden")) return; // el menú «/» se cierra solo con Escape
  const aviso = $("#confirm");
  if (aviso && !aviso.classList.contains("hidden")) return; // un aviso de confirmación va por encima
  e.preventDefault();
  cerrarCapaSuperior();
});
$("#task-menu").addEventListener("click", (e) => { if (e.target === $("#task-menu")) closeSheet("#task-menu"); });
$("#task-empty").addEventListener("click", (e) => { // ejemplos: abren Anotar con el texto puesto
  const b = e.target.closest("[data-ejemplo]");
  if (b && window.QuickCapture) QuickCapture.open(b.textContent);
});
$("#ver-hechas").addEventListener("click", () => {
  state.collapsed.done = state.collapsed.done === false;
  save(KEYS.collapsed, state.collapsed);
  renderTasks();
  if (state.collapsed.done === false) $("#task-groups .hechas")?.scrollIntoView({ block: "end" });
});

/* ---------- Ficha de la tarea: todo se cambia aquí y se guarda solo ----------
   En el celular es una hoja; en el computador va fija a la derecha de la lista. */
const PC = matchMedia("(min-width: 1024px)");
/* Guardar repinta la lista: si el ratón sigue abajo, se espera a que suelte para no perder ese toque */
let pulsado = false;
const alSoltarCola = [];
window.addEventListener("pointerdown", () => { pulsado = true; }, true);
["pointerup", "pointercancel"].forEach((t) => window.addEventListener(t, () => { pulsado = false; alSoltarCola.splice(0).forEach((fn) => setTimeout(fn, 0)); }, true));
const alSoltar = (fn) => { if (pulsado) alSoltarCola.push(fn); else setTimeout(fn, 0); };
const fichaTask = () => state.tasks.find((t) => t.id === state.menuTask);
function openFicha(task) {
  saveFichaText();
  state.menuTask = task.id;
  $("#ficha-text").blur();
  renderFicha();
  if (!PC.matches) openSheet("#task-menu");
}
function renderFicha() {
  if (WIDGET_MODE) return;
  const box = $("#task-menu"), fija = PC.matches && state.tab === "tasks";
  if (fija && !fichaTask()) state.menuTask = sortTasks(state.tasks.filter((t) => !t.done))[0]?.id ?? null;
  const t = fichaTask();
  document.body.classList.toggle("con-ficha", !!(fija && t));
  $$("#task-groups .task-item").forEach((li) => li.classList.toggle("elegida", fija && li.dataset.id === state.menuTask));
  ponNotas(fija ? t : null);
  if (!t) { if (capas.includes("#task-menu")) closeSheet("#task-menu"); else box.classList.add("hidden"); return; }
  if (fija) box.classList.remove("hidden"); else if (!capas.includes("#task-menu")) box.classList.add("hidden");
  const campo = $("#ficha-text");
  if (document.activeElement !== campo) {
    campo.innerHTML = RT.toHTML(t.text, t.marks);
    if (t.align) campo.dataset.align = t.align; else delete campo.dataset.align;
  }
  $("#ficha-prio").innerHTML = prioChipsHTML(t.priority, "ficha");
  const dias = [0, 1, 7, null], due = t.due || "", conocida = dias.some((n) => daysFromToday(n) === due);
  $$("#menu-postpone [data-postpone]").forEach((b) => b.setAttribute("aria-pressed", String(daysFromToday(b.dataset.postpone === "" ? null : +b.dataset.postpone) === due)));
  $("#ficha-dia").innerHTML = conocida ? "" : due < today() && !t.done ? `<b class="etiqueta">${dueLabel(due)}</b>` : `<b>${dueLabel(due)}</b>`;
  if (document.activeElement !== $("#ficha-fecha")) $("#ficha-fecha").value = due;
  const next = t.done ? null : Reminders.nextFires(t, Date.now(), 60, 1, deviceId())[0], n = (t.reminders || []).length;
  $("#menu-remind").innerHTML = next ? `${META_ICON.bell}<span>${Reminders.fmtStamp(next.ms)}${n > 1 ? ` y ${n - 1} más` : ""}</span>` : n ? "Ver avisos" : "Poner un aviso";
  const nota = (t.doc || []).map((b) => b.text.trim()).filter(Boolean).join(" · ");
  $("#menu-notes").textContent = nota || "Escribir una nota";
  $("#menu-notes").classList.toggle("con-nota", !!nota);
}
function saveFichaText() {
  const id = state.editingTask, task = id && state.tasks.find((t) => t.id === id);
  if (!id) return;
  state.editingTask = null;
  const campo = $("#ficha-text"), { text, marks } = RT.trim(RE.getLine(campo));
  if (!task || !text) return renderTasks();
  const antes = JSON.stringify([task.text, task.marks || [], task.align || ""]), align = RE.getAlign(campo);
  if (antes === JSON.stringify([text, marks, align || ""])) return renderTasks();
  task.text = text;
  if (marks.length) task.marks = marks; else delete task.marks;
  if (align) task.align = align; else delete task.align;
  persistTasks();
  runReminders();
}
$("#ficha-text").addEventListener("focus", () => { state.editingTask = state.menuTask; });
$("#ficha-text").addEventListener("blur", () => alSoltar(() => { // la barra de formato quita el foco un instante
  if (document.activeElement !== $("#ficha-text") && !document.activeElement?.closest?.(".format-bar")) saveFichaText();
}));
$("#ficha-text").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); e.target.blur(); } });
$("#ficha-prio").addEventListener("click", (e) => {
  const b = e.target.closest("[data-prio]"), task = fichaTask();
  if (!b || !task || task.priority === b.dataset.prio) return;
  const antes = task.priority;
  task.priority = b.dataset.prio;
  persistTasks();
  showUndo(`Prioridad ${b.textContent.trim().toLowerCase()}`, () => { task.priority = antes; persistTasks(); });
});
$("#ficha-fecha").addEventListener("change", (e) => { const task = fichaTask(); if (task && e.target.value) moveTask(task, e.target.value); });
$("#ficha-cerrar").addEventListener("click", () => closeSheet("#task-menu"));
PC.addEventListener("change", () => {
  if (capas.includes("#notes-page")) closeNotes();
  if (!capas.includes("#task-menu")) $("#task-menu").classList.add("hidden");
  renderTasks();
});
/* Mensajes, Ajustes y la conexión: en el celular van en la cabecera; en el computador, al pie del menú */
const ponUtiles = () => $(PC.matches ? ".bottom-nav" : ".app-header").append($("#utiles"));
ponUtiles();
PC.addEventListener("change", ponUtiles);
$("#menu-notes").addEventListener("click", () => {
  const task = state.tasks.find((t) => t.id === state.menuTask);
  closeSheet("#task-menu");
  if (task) openNotes(task);
});
$("#menu-delete").addEventListener("mousedown", (e) => e.preventDefault()); // sin quitar el foco: si la barra de formato se cierra, el botón se mueve y se pierde el toque
$("#menu-delete").addEventListener("click", () => {
  saveNotes(); // si se deshace, vuelve también lo último que se escribió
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
  if (!PC.matches) closeSheet("#task-menu");
  postponeTask(task, btn.dataset.postpone === "" ? null : +btn.dataset.postpone);
});

/* Fecha a N días de hoy (N = null: sin fecha) */
function daysFromToday(n) {
  if (n == null) return "";
  const d = new Date();
  d.setDate(d.getDate() + n);
  return dateStr(d);
}
const postponeTask = (task, days) => moveTask(task, daysFromToday(days));
function moveTask(task, due) {
  const prev = task.due || "";
  if (prev === due) return;
  task.due = due;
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
      openFicha(task);
    }
    return;
  }
  const li = btn.closest("li[data-id]");
  const task = li && state.tasks.find((t) => t.id === li.dataset.id);

  switch (btn.dataset.action) {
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
      if (task && !e.target.closest("a")) openFicha(task);
      break;
    case "notes-task":
      if (task) openNotes(task);
      break;
  }
});

$("#task-groups").addEventListener("keydown", (e) => {
  if ((e.key !== "Enter" && e.key !== " ") || !e.target.matches(".task-main")) return;
  e.preventDefault();
  e.target.click();
});

$("#task-groups").addEventListener("change", (e) => {
  const li = e.target.closest("li[data-id]");
  const task = li && state.tasks.find((t) => t.id === li.dataset.id);
  if (!task || e.target.type !== "checkbox") return;
  task.done = e.target.checked;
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
  const ocultas = seccionesOcultas();
  $("#set-menu").innerHTML = Object.entries(TITLES).map(([tab, nombre]) => {
    const on = !ocultas.includes(tab), unica = on && ocultas.length === Object.keys(TITLES).length - 1;
    return `<div class="par"><h4 id="lbl-menu-${tab}">${nombre}</h4><button class="sino" type="button" role="switch" data-seccion="${tab}" aria-checked="${on}" aria-labelledby="lbl-menu-${tab}"${unica ? " disabled" : ""}><span data-v="true">Sí</span><span data-v="false">No</span></button></div>`;
  }).join("");

  const hasNotif = "Notification" in window;
  const permDenied = hasNotif && Notification.permission === "denied";
  if (permDenied && state.settings.notifyHere) {
    state.settings.notifyHere = false;
    save(KEYS.settings, state.settings);
  }
  const notifyOn = !!state.settings.notifyHere && !permDenied;
  $("#notify-switch").setAttribute("aria-checked", String(notifyOn));
  const nota = permDenied || notifyBlockedNote ? "Bloqueado por el navegador. Actívalo en el candado de la barra de direcciones." : hasNotif ? "" : "Este navegador no admite notificaciones.";
  $("#notify-note").textContent = nota;
  $("#notify-note").classList.toggle("hidden", !nota);

  const push = $("#push-switch");
  push.setAttribute("aria-checked", String(!!state.settings.pushOn));
  push.disabled = pushStatus.kind === "busy" || (!notifyOn && !state.settings.pushOn);
  const ps = $("#push-status");
  ps.textContent = pushStatus.text || (state.settings.pushOn ? "" : serverUrl()
    ? "Apagado: los avisos solo suenan con la app abierta."
    : "Necesita un servidor. Sin él, los avisos suenan con la app abierta.");
  ps.classList.toggle("rem-error", pushStatus.kind === "error");

  if (document.activeElement !== $("#server-url")) $("#server-url").value = state.settings.serverUrl || "";
  const adv = $("#server-adv");
  if (!APP.server) adv.open = true; // sin servidor de la app, esta es la única forma de conectarse
  $("#server-adv b").textContent = state.settings.serverUrl ? "Cambiar" : "Usar uno propio";
  $("#server-connect").textContent = state.settings.serverUrl ? "Guardar dirección" : "Conectar";
  $("#server-reset").classList.toggle("hidden", !(state.settings.serverUrl && APP.server));
  const ss = $("#server-status");
  ss.textContent = serverStatus.text || (state.settings.serverUrl ? "Usas tu servidor" : APP.server ? "Usas el servidor de la app" : "Sin servidor: todo funciona, pero solo en este dispositivo");
  ss.classList.toggle("rem-error", serverStatus.kind === "error");
  renderSyncBody();
  renderWidgetBlock();
  renderSyncIcon();
}

function abreAjustes() { codeShown = false; renderSettings(); abrePantalla("#settings"); }
function abreDispositivos() { abreAjustes(); $("#sync-card").scrollIntoView({ block: "start" }); }
/* Celular, leyendo un libro: las acciones del libro viven en este mismo botón, junto a Ajustes (abajo tapaban el texto) */
const conMenuDeLibro = () => !PC.matches && state.tab === "books" && !state.shelf && !capas.includes("#settings") && !capas.includes("#claude-sheet") && !!libroActual();
$("#open-settings").addEventListener("click", () => {
  if (!conMenuDeLibro()) return abreAjustes();
  const b = libroActual(), r = Reading.info(b);
  const fila = (attrs, texto) => `<button type="button" class="accion" ${attrs}>${texto}</button>`;
  $("#book-actions-title").textContent = b.title || "Sin título";
  $("#book-actions-body").innerHTML = (r.status === "reading" ? fila(`data-action="cap-edit" data-n="${r.chapter}"`, "Escribir resumen") + fila('data-action="cap-leido"', "Ya lo leí") : "")
    + fila('id="ver-estante" data-action="estante"', "Mis libros") + fila('data-action="ajustes"', "Ajustes");
  openSheet("#book-actions");
});
$("#book-actions").addEventListener("click", (e) => {
  if (e.target === $("#book-actions") || e.target.closest("#book-actions-close")) return closeSheet("#book-actions");
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  closeSheet("#book-actions");
  if (btn.dataset.action === "ajustes") abreAjustes();
  else onBookClick(e);
});
$("#open-sync").addEventListener("click", () => { // la línea de conexión: reintenta si falló; si no, lleva a «Tus dispositivos»
  if (redActual() !== "error") return abreDispositivos();
  syncInfo = { kind: "busy", text: "", at: 0 };
  renderSyncIcon();
  syncNow();
});
$("#close-settings").addEventListener("click", () => { codeShown = false; closeSheet("#settings"); });
/* Interruptores con las dos opciones escritas: tocar la que ya está puesta no la cambia */
const yaEsta = (e) => { const op = e.target.closest("[data-v]"); return !!op && op.dataset.v === e.currentTarget.getAttribute("aria-checked"); };

$$(".seg[data-setting]").forEach((seg) => seg.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-value]");
  if (!b) return;
  state.settings[seg.dataset.setting] = b.dataset.value;
  save(KEYS.settings, state.settings);
  applyTheme();
  renderSettings();
  renderTasks();
}));

$("#set-menu").addEventListener("click", (e) => {
  const b = e.target.closest("[data-seccion]");
  if (!b || b.disabled) return;
  const tab = b.dataset.seccion, visible = b.getAttribute("aria-checked") === "true";
  const op = e.target.closest("[data-v]");
  if (op && op.dataset.v === String(visible)) return; // tocar la opción que ya está puesta no la cambia
  const ocultas = seccionesOcultas().filter((t) => t !== tab);
  state.settings.hiddenTabs = visible ? [...ocultas, tab] : ocultas;
  save(KEYS.settings, state.settings);
  aplicaMenu();
  if (visible && state.tab === tab) showTab(primeraVisible());
  renderSettings();
  $(`#set-menu [data-seccion="${tab}"]`)?.focus({ preventScroll: true });
});

$("#theme-switch").addEventListener("click", (e) => {
  if (yaEsta(e)) return;
  state.settings.theme = state.settings.theme === "dark" ? "light" : "dark";
  save(KEYS.settings, state.settings);
  applyTheme();
  renderSettings();
});

$("#notify-switch").addEventListener("click", async (e) => {
  if (yaEsta(e)) return;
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
      <div class="rem-pie">
        <button data-action="rem-save" class="lleno">Guardar</button>
        <button data-action="rem-cancel" class="accion quieta">Cancelar</button>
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
        <div class="min-w-0"><b>${esc(Reminders.describe(rem))}</b>${nx && rem.kind === "once" ? "" : `<small>${nx ? `Próximo: ${Reminders.fmtStamp(nx.ms)}` : "Sin próximos avisos"}</small>`}</div>
        <button class="accion quieta" data-action="rem-del" data-id="${rem.id}" aria-label="Quitar recordatorio">Quitar</button>
      </div>`;
  }).join("");
  const d = state.remDraft;
  $("#rem-body").innerHTML =
    (rows || `<p class="muted text-sm">Esta tarea aún no tiene recordatorios.</p>`) +
    (d ? draftFormHTML(task, d) : `<button class="accion" data-action="rem-add">Añadir recordatorio</button>`) +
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
      <p><b>${RT.toHTML(task.text, task.marks)}</b><small>${META_ICON.bell}Sonó ${Reminders.fmtStamp(last)}. ¿Te aviso otra vez?</small></p>
      <div class="att-actions">
        <button class="accion" data-action="att-snooze" data-min="10">10 min</button>
        <button class="accion" data-action="att-snooze" data-min="60">1 h</button>
        <button class="accion" data-action="att-tomorrow">Mañana</button>
        <button class="accion quieta" data-action="att-ok">Listo</button>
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
    setPushStatus("ok", `Activo · ${items.length} aviso${items.length === 1 ? "" : "s"} programado${items.length === 1 ? "" : "s"} · sincronizado ${Reminders.fmtStamp(now).split(", ").pop()}`);
  } catch (err) {
    setPushStatus("error", (err && err.name === "TypeError") ? "Sin conexión con el servidor; se reintentará al abrir la app." : err.message);
  }
}

$("#push-switch").addEventListener("click", (e) => { if (!yaEsta(e)) (state.settings.pushOn ? disablePush : enablePush)(); });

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
    box.innerHTML = `<p class="nota">Sin un servidor, lo que anotas se queda solo en este dispositivo.</p>`;
    $("#sync-fin").innerHTML = "";
    return;
  }
  if (!state.sync.space) {
    box.innerHTML = `
      <p class="nota">Lo que anotas se queda solo en este dispositivo. Con un código lo ves también en los demás. Va cifrado: nadie más puede leerlo.</p>
      <button type="button" class="accion" data-action="sync-create">Crear un código</button>
      <div class="par"><h4>Ya tengo un código</h4><div>
        <input id="sync-code-in" class="campo" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX" aria-label="Código de sincronización" value="${esc(typed)}">
        <button type="button" class="accion" data-action="sync-join">Unirme con este código</button>
        ${syncInfo.kind === "error" ? `<p class="nota rem-error" role="alert">${esc(syncInfo.text)}</p>` : ""}
      </div></div>`;
    $("#sync-fin").innerHTML = "";
    return;
  }
  const n = state.tasks.length, m = librosVivos().length;
  const status = syncInfo.kind === "busy" ? "Sincronizando…" : syncInfo.kind === "ok" ? `Al día, ${agoText(syncInfo.at)}` : syncInfo.text || "Conectado";
  const formatted = Sync.formatCode(state.sync.code);
  box.innerHTML = `
    <div class="par"><h4>Estado</h4><div>
      <span class="vale ${syncInfo.kind === "error" ? "rem-error" : ""}" role="status" aria-live="polite">${esc(status)}</span>
      <p class="nota">${n} ${n === 1 ? "tarea" : "tareas"} y ${m} ${m === 1 ? "libro" : "libros"} aquí</p>
      <button type="button" class="accion" data-action="sync-now" ${syncing ? "disabled" : ""}>${syncing ? "Sincronizando…" : "Sincronizar ahora"}</button>
    </div></div>
    <div class="par"><h4>Código</h4><div>
      <span class="vale code-box ${codeShown ? "" : "is-masked"}">${codeShown ? formatted : "Oculto"}</span>
      <div class="juntas"><button type="button" class="accion" data-action="sync-show" aria-pressed="${codeShown}">${codeShown ? "Ocultar" : "Mostrar"}</button>
        <button type="button" class="accion" data-action="sync-copy">Copiar</button>
        <button type="button" class="accion" data-action="sync-qr" aria-expanded="${qrOpen}">${qrOpen ? "Ocultar QR" : "Ver QR"}</button></div>
      ${qrOpen ? `<div class="qr-box">${qrSvg()}<p class="nota">Escanéalo con la cámara de tu otro dispositivo.</p></div>` : ""}
    </div></div>`;
  $("#sync-fin").innerHTML = `
    <button type="button" class="accion quieta" data-action="sync-unlink">Desvincular este dispositivo</button>
    <button type="button" class="accion quieta" data-action="sync-erase">Borrar mis datos del servidor</button>`;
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

$("#sync-card").addEventListener("click", async (e) => {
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
    box.innerHTML = `<p class="nota">Es solo para Android. Abre la app en tu celular para conectarlo.</p>`;
  } else if (!syncLinked()) {
    box.innerHTML = `<p class="nota">Lee tus tareas con el código de tus dispositivos. Primero crea tu código, más arriba.</p>`;
  } else {
    box.innerHTML = `
      <div class="par"><h4>Conexión</h4><div><a class="accion" id="widget-connect" href="${esc(widgetLink())}">Conectar el widget</a>
      <details><summary class="nota">Cómo se instala</summary><ol class="steps">
        <li>Toca «Conectar el widget». Si aún no lo tienes, se descarga solo.</li>
        <li>Al terminar, toca <b>Abrir</b> y luego <b>Instalar</b> (si Android lo pide, permite instalar desde este navegador).</li>
        <li>Vuelve aquí y toca «Conectar el widget» otra vez. Después, mantén pulsada la pantalla de inicio → Widgets → Pendientes.</li>
      </ol></details></div></div>
      <div class="par"><h4>Versión</h4><div><a class="accion" id="widget-update" href="${esc(APP.widgetDownload || "#")}" download="pendientes-widget.apk">Descargar la última</a>
      <details><summary class="nota">Cómo se actualiza</summary><ol class="steps">
        <li>Ábrelo cuando termine y toca <b>Instalar</b> (se instala encima, sin borrar nada).</li>
        <li>Quita de la pantalla de inicio el widget que ya tenías (mantenlo pulsado → Quitar) y añádelo otra vez desde Widgets → Pendientes. Así Android toma los tamaños nuevos.</li>
        <li>Mantenlo pulsado y arrastra los bordes para achicarlo (2x2) o agrandarlo.</li>
      </ol></details></div></div>`;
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

/* Conexión en un renglón: en el celular solo se ve si hay algo que decir; en el computador, siempre al pie del menú.
   «Sincronizando» espera casi un segundo para no parpadear con cada cambio, y un error se queda hasta que se arregle. */
const RED = {
  aldia: ["Al día"], sincronizando: ["Sincronizando"], sininternet: ["Sin internet. Lo que anotes se envía después"],
  error: ["No se pudo sincronizar", "Reintentar"], sinconectar: ["Este dispositivo no está conectado", "Conectar"],
};
let syncDesde = 0;
const redActual = () => (!syncLinked() ? "sinconectar" : !navigator.onLine ? "sininternet" : syncInfo.kind === "error" ? "error"
  : syncInfo.kind === "busy" || (syncing && Date.now() - syncDesde >= 900) ? "sincronizando" : "aldia");
function renderSyncIcon() {
  const btn = $("#open-sync"), red = redActual(), [texto, accion] = RED[red];
  if (btn.dataset.red !== red) { btn.dataset.red = red; btn.innerHTML = `<span>${texto}</span>${accion ? ` <b>${accion}</b>` : ""}`; }
  btn.title = red === "error" ? syncInfo.text : "";
}
["online", "offline"].forEach((ev) => window.addEventListener(ev, renderSyncIcon));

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
    else if (task.updatedAt !== before["t:" + task.id] && !notasTocadas) { clearTimeout(notesTimer); fillNotes(task); }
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
  syncDesde = Date.now();
  setTimeout(renderSyncIcon, 950);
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
    if (routineChanged && state.tab === "routine" && !routineDraft) renderRoutine();
    if (routineChanged && state.tab === "work" && !workDraft) renderWork();
    if (changed) {
      if (pendingFocus && focusTask(pendingFocus)) pendingFocus = null;
      runReminders();
      if (state.editingTask === null) renderTasks();
      if (state.editing.size) renderBookView(); else renderBooks();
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
  // si ya está hecha, abrir la lista de hechas
  if (task.done && state.collapsed.done !== false) { state.collapsed.done = false; save(KEYS.collapsed, state.collapsed); }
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
    abreDispositivos();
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
let notasTocadas = false;     // hay algo escrito sin guardar

function saveNotes() {
  const task = notasTocadas && state.tasks.find((t) => t.id === state.notesTask); // mirar una nota no cuenta como cambiarla
  if (!task) return;
  const tenia = conNotas(task);
  notasTocadas = false;
  task.doc = trimDoc(readDoc($("#notes-editor")));
  commitTasks();
  if (conNotas(task) !== tenia) alSoltar(renderTasks); // la libreta de la lista
}
const conNotas = (t) => (t.doc || []).some((b) => b.text.trim());

/* En el celular las notas tienen su página; en el computador van dentro de la ficha. El editor es el mismo: cambia de sitio */
function ponNotas(task) {
  const editor = $("#notes-editor"), casa = task ? $("#ficha-notas") : $("#notes-page .page-body");
  $("#ficha-notas").classList.toggle("hidden", !task);
  $("#par-notas").classList.toggle("hidden", !!task);
  if (editor.parentElement === casa && (!task || state.notesTask === task.id)) return;
  clearTimeout(notesTimer);
  saveNotes();
  closeSlash();
  casa.append(editor);
  state.notesTask = task ? task.id : null;
  if (task) fillNotes(task);
}

/* Dibuja la página de notas con los datos de la tarea (también cuando llega una versión más nueva de otro dispositivo) */
function fillNotes(task) {
  notasTocadas = false;
  $("#notes-title").innerHTML = RT.toHTML(task.text, task.marks);
  $("#notes-meta").textContent = task.due ? dueLabel(task.due) : "";
  mountEditor($("#notes-editor"), task.doc || [], () => {
    notasTocadas = true;
    touchTyping(task.id);
    clearTimeout(notesTimer);
    notesTimer = setTimeout(saveNotes, 250);
  });
}

function openNotes(task) {
  if (PC.matches && state.tab === "tasks") {
    openFicha(task);
    const ultimo = $("#notes-editor").lastElementChild;
    $("#notes-editor").focus({ preventScroll: true });
    setCaret(ultimo, ultimo.textContent.length);
    return;
  }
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
["#notes-back", "#notes-listo"].forEach((id) => $(id).addEventListener("click", closeNotes));

/* ---------- Resúmenes de libros ---------- */
const SECTIONS = [
  { key: "ideas", cls: "ideas", label: "Ideas clave", hint: "Una idea por línea…" },
  { key: "notes", cls: "notes", label: "Notas / Resumen por capítulos", hint: "Capítulo 1: …" },
  { key: "quotes", cls: "quotes", label: "Citas destacadas", hint: "“Cita” — página" },
  { key: "conclusion", cls: "conclusion", label: "Conclusión personal", hint: "¿Qué te llevas de este libro?" },
];

const clone = (o) => JSON.parse(JSON.stringify(o));

/* ---------- Resúmenes: en qué voy y qué me dejó ----------
   Se lee en la propia pestaña, con los capítulos corridos como un texto. «Editar libro» abre la página con todos los campos.
   Los capítulos viven dentro de las notas del resumen (Reading.chapters los reconoce); el formato guardado no cambia. */
const PREGUNTA_CAP = "¿Qué te dejó este capítulo? Una o dos frases bastan.";
const librosVivos = () => state.books.filter((b) => !b.isNew);
function libroActual() {
  const l = librosVivos();
  return l.find((b) => b.id === state.book) || Reading.current(l) || l[0] || null;
}
const libroNotas = (b) => (b.template === "free" ? b.doc || [] : b.notes ? linesToBlocks(b.notes, b.notesMarks, b.notesAligns) : []);
function libroPatch(b, bloques) {
  if (b.template === "free") return { doc: bloques };
  const m = blocksToText(bloques);
  return { notes: m.text, notesMarks: m.marks.length ? m.marks : null, notesAligns: m.aligns.length ? m.aligns : null };
}
const conFormato = (x, from, to, str) => ({ ...x, ...RT.replace({ text: x.text, marks: x.marks }, from, to, str) });
const libroTitulo = (b) => RT.toHTML(b.title, b.titleMarks) || "Sin título";
const renglon = (x, desde = 0) => { const m = RT.slice({ text: x.text, marks: x.marks }, desde, x.text.length); return m.text.trim() ? `<span class="ln"${alignAttr(x.align)}>${RT.toHTML(m.text, m.marks)}</span>` : ""; };

/* Aplica un cambio al libro (y al borrador si se está editando). Con mensaje, se puede deshacer. */
function applyReading(book, patch, mensaje) {
  if (!book || !patch) return;
  const antes = Object.fromEntries(Object.keys(patch).map((k) => [k, clone(book[k] ?? null)]));
  [book, state.drafts.get(book.id)].filter(Boolean).forEach((x) => Object.entries(patch).forEach(([k, v]) => { if (v === null || (k === "doneAt" && !v)) delete x[k]; else x[k] = v; }));
  commitBooks();
  renderBooks();
  if (mensaje) showUndo(mensaje, () => applyReading(state.books.find((b) => b.id === book.id), antes));
}

/* La tira: un trazo por capítulo. La barra mide lo escrito; el hueco es leído sin resumen; la raya, donde vas. */
function tiraTrazos(b, sel) {
  const r = Reading.info(b), { list } = Reading.chapters(libroNotas(b));
  if (r.status === "done" && !list.length) return '<i class="entero"></i>';
  const largo = new Map(list.map((c) => [c.n, c.text.length])), tope = Math.max(1, ...largo.values());
  return Array.from({ length: r.chapters }, (_, i) => i + 1).map((n) => {
    const k = r.status === "reading" && n === r.chapter ? "ahora" : largo.get(n) ? "con" : r.status === "done" || (r.status === "reading" && n < r.chapter) ? "sin" : "luego";
    return `<i class="${k}${n === sel ? " sel" : ""}"${k === "con" ? ` style="--h:${(0.35 + 0.65 * largo.get(n) / tope).toFixed(2)}"` : ""}></i>`;
  }).join("");
}
const tieneTira = (b) => { const r = Reading.info(b); return r.chapters > 0 && (r.status !== "" || Reading.chapters(libroNotas(b)).list.length > 0); };
function recorridoHTML(b) {
  const r = Reading.info(b), n = capDesde(b), hay = Reading.chapters(libroNotas(b)).list.length > 0;
  if (!hay && (r.status !== "reading" || b.template === "free")) return ""; // nada que recorrer
  if (!tieneTira(b)) return capitulosLibreHTML(b);
  if (!PC.matches) return capitulosTextoHTML(b); // en el celular se lee «Capítulo 1 de 2», no unas rayitas
  return `<div class="recorrido"><button type="button" data-action="cap-prev" aria-label="Capítulo anterior"${n <= 1 ? " disabled" : ""}>${RT_ICONS.prev}</button><div class="tira" data-tira role="slider" tabindex="0" aria-label="Leer desde el capítulo" aria-valuemin="1" aria-valuemax="${r.chapters}" aria-valuenow="${n}">${tiraTrazos(b, n)}</div><button type="button" data-action="cap-next" aria-label="Capítulo siguiente"${n >= r.chapters ? " disabled" : ""}>${RT_ICONS.next}</button></div>`;
}
/* Hoja libre sin total de capítulos: se pasa de un capítulo escrito al siguiente («Capítulo 1», «Capítulo 2»…, los que haya) */
const capsLibre = (b) => (b.template === "free" ? Reading.chapters(libroNotas(b)).list.map((c) => c.n) : []);
const flechasHTML = (cls, texto, primero, ultimo, datos = "") => `<div class="recorrido ${cls}"${datos}><button type="button" data-action="cap-prev" aria-label="Capítulo anterior"${primero ? " disabled" : ""}>${RT_ICONS.prev}</button><p class="cap-actual" aria-live="polite">${texto}</p><button type="button" data-action="cap-next" aria-label="Capítulo siguiente"${ultimo ? " disabled" : ""}>${RT_ICONS.next}</button></div>`;
/* El que dice la barra en un libro por bloques: el que elegiste; si no, en el que vas (el mismo del encabezado) */
const capEnBarra = (b) => { const r = Reading.info(b); return state.cap || (r.status === "reading" ? r.chapter : capDesde(b)); };
/* Celular con total de capítulos. En la hoja libre las flechas van por los capítulos escritos; en bloques, de uno en uno */
function capitulosTextoHTML(b) {
  const total = Reading.info(b).chapters;
  if (b.template !== "free") { const n = capEnBarra(b); return flechasHTML("texto", `Capítulo ${n} de ${total}`, n <= 1, n >= total); }
  const ns = capsLibre(b);
  if (!ns.length) return "";
  const n = ns.includes(state.cap) ? state.cap : ns[0], i = ns.indexOf(n);
  return flechasHTML("texto sigue", `Capítulo ${n} de ${total}`, i <= 0, i >= ns.length - 1, ` data-total="${total}"`);
}
function capitulosLibreHTML(b) {
  const ns = capsLibre(b);
  if (ns.length < 2) return "";
  const n = ns.includes(state.cap) ? state.cap : ns[0], i = ns.indexOf(n), de = PC.matches ? "" : ns[ns.length - 1];
  return `<div class="recorrido sin-total sigue" data-total="${de}" data-caps="${ns.join(",")}"><button type="button" data-action="cap-prev" aria-label="Capítulo anterior"${i <= 0 ? " disabled" : ""}>${RT_ICONS.prev}</button><p class="cap-actual" aria-live="polite">Capítulo ${n}${de ? ` de ${de}` : ""}</p><button type="button" data-action="cap-next" aria-label="Capítulo siguiente"${i >= ns.length - 1 ? " disabled" : ""}>${RT_ICONS.next}</button></div>`;
}
/* El capítulo de al lado: con total, el número siguiente; en una hoja libre sin total, el próximo capítulo escrito */
function capVecino(b, paso) {
  if (tieneTira(b) && (PC.matches || b.template !== "free")) return (PC.matches ? capDesde(b) : capEnBarra(b)) + paso;
  const ns = capsLibre(b), i = ns.indexOf(ns.includes(state.cap) ? state.cap : ns[0]);
  return ns[Math.min(ns.length - 1, Math.max(0, i + paso))] || 1;
}
/* Desde qué capítulo se lee: el que elegiste; si no, los dos últimos resumidos (o todo, si ya lo terminaste) */
function capDesde(b) {
  if (state.cap) return state.cap;
  const { list } = Reading.chapters(libroNotas(b)), lee = Reading.info(b).status === "reading";
  return list.length ? list[lee ? Math.max(0, list.length - 2) : 0].n : 1;
}

const capClave = (b, n) => `${b.id}|${n}`;
function capEditorHTML(b, n) { // cerrar no borra lo escrito: queda como borrador del capítulo
  const r = Reading.info(b), voy = r.status === "reading" && n === r.chapter, v = state.capDrafts[capClave(b, n)];
  const texto = v ?? (Reading.chapters(libroNotas(b)).list.find((c) => c.n === n)?.text || "");
  return `<textarea data-cap-texto="${n}" rows="3" maxlength="2000" placeholder="${PREGUNTA_CAP}" aria-label="Resumen del capítulo ${n}">${esc(texto)}</textarea>
    <button type="button" class="lleno" data-action="cap-save" data-n="${n}">${!voy ? "Guardar" : r.chapters && n >= r.chapters ? "Guardar y terminar el libro" : `Guardar y pasar al ${n + 1}`}</button>`;
}
function guardaCapitulo(b, n, texto) {
  const r = Reading.info(b), voy = r.status === "reading" && n === r.chapter, notas = libroNotas(b), antes = Reading.chapters(notas).list.find((c) => c.n === n)?.text || "", t = texto.trim();
  delete state.capDrafts[capClave(b, n)];
  save(KEYS.capDrafts, state.capDrafts);
  state.capEdit = 0;
  if (voy) state.cap = 0;
  if (t === antes && !voy) return renderBooks();
  applyReading(b, { ...(t === antes ? {} : libroPatch(b, Reading.setChapter(notas, n, t, uid, conFormato))), ...(voy ? Reading.addChapterNote(b, "", Date.now()) : {}) },
    t ? `Capítulo ${n} guardado` : voy ? `Capítulo ${n} leído` : `Resumen del capítulo ${n} borrado`);
}

const parteHTML = (cls, titulo, lineas) => { const t = lineas.map((x) => renglon(x)).join(""); return t ? `<section class="parte ${cls}"><h2>${titulo}</h2><p>${t}</p></section>` : ""; };
const seccionLineas = (b, k) => (b[k] ? linesToBlocks(b[k], b[k + "Marks"], b[k + "Aligns"]) : []);

function capitulosHTML(b, notas, caps, pc) {
  const r = Reading.info(b), lee = r.status === "reading", porN = new Map(caps.map((c) => [c.n, c])), desde = capDesde(b), ultimo = caps.length ? caps[caps.length - 1].n : 0;
  const hasta = Math.max(lee ? r.chapter - 1 : 0, ultimo), out = [];
  if (caps.length > 1 && desde > caps[0].n) out.push(`<button type="button" class="accion" data-action="cap-ir" data-n="${caps[0].n}">Leer desde el capítulo ${caps[0].n}</button>`);
  const cap = (n, dentro, cls = "") => out.push(`<section class="cap ${cls}" data-cap="${n}"><b>${n}</b>${dentro}</section>`);
  const leido = (n) => (lee && n < r.chapter) || r.status === "done";
  if (caps.length || state.cap) for (let n = desde; n <= hasta; n++) {
    const c = porN.get(n);
    if (lee && n === r.chapter && pc) continue; // su cuadro va al final
    if (pc && state.capEdit === n) cap(n, `<div class="escribir-cap">${capEditorHTML(b, n)}</div>`);
    else if (c && c.text) cap(n, `<button type="button" class="cap-texto" data-action="cap-edit" data-n="${n}" aria-label="${esc(`Capítulo ${n}: ${c.text}. Editar`)}">${c.lines.map((l) => renglon(notas[l.i], l.skip)).join("")}</button>`);
    else if (leido(n)) {
      let fin = n;
      while (fin < hasta && !porN.get(fin + 1) && leido(fin + 1) && state.capEdit !== fin + 1) fin++;
      if (fin - n >= 2 && n !== state.cap) { cap(n, `<p>Sin resumen hasta el ${fin}</p>`, "falta"); n = fin; } // un tramo largo sin resumen va en una línea
      else cap(n, `<p>Sin resumen <button type="button" class="accion" data-action="cap-edit" data-n="${n}">Escribirlo</button></p>`, "falta");
    }
  }
  if (state.cap > hasta && !(lee && state.cap === r.chapter)) cap(state.cap, `<p>${r.status === "done" ? "Sin resumen" : "Aún no llegas a este capítulo"}</p>`, "falta");
  if (lee && pc) cap(r.chapter, `<div class="escribir-cap">${capEditorHTML(b, r.chapter)}<button type="button" class="accion quieta" data-action="cap-leido">Ya lo leí, sin resumen</button></div>`, "nuevo");
  return out.length ? `<div class="texto">${out.join("")}</div>` : "";
}

/* Puntos del carril: un punto por subtítulo (p. ej. cada regla de un capítulo) si hay al menos dos;
   si no, uno por título, como antes. */
function railHeads(doc) {
  const subs = doc.filter((x) => x.type === "h2");
  return subs.length >= 2 ? subs : doc.filter((x) => x.type === "h1");
}

function hojaLibreHTML(doc) {
  if (!doc.length) return "";
  const titles = railHeads(doc);
  const rail = titles.length >= 2 ? `<nav class="dot-rail${titles.length > 12 ? " dense" : ""}" aria-label="Secciones del resumen">${titles.map((t) => `<button type="button" data-action="goto" data-target="${esc(t.id)}" title="${esc(t.text)}" aria-label="Ir a ${esc(t.text)}"></button>`).join("")}</nav>` : "";
  return `<div class="free-body">${docViewHTML(doc)}${rail}</div>`;
}

const largoDe = (t) => (t.length <= 90 ? "corta" : t.length <= 180 ? "media" : "larga");
function bookReadHTML(b, pc) {
  const r = Reading.info(b), libre = b.template === "free", notas = libroNotas(b), { list, rest } = Reading.chapters(notas), lee = r.status === "reading", fin = r.status === "done";
  const conc = libre ? "" : String(b.conclusion || "").trim(), cita = libre ? "" : Reading.quote(b), out = [];
  const lleno = (action, texto, extra = "") => `<button type="button" class="lleno" data-action="${action}"${extra}>${texto}</button>`;
  if (fin && conc) out.push(`<div class="conclusion" data-largo="${largoDe(conc)}"><p>${seccionLineas(b, "conclusion").map((x) => renglon(x)).join("")}</p><small>Tu conclusión</small></div>`);
  if (cita) out.push(`<blockquote class="cita" data-largo="${largoDe(cita)}">“${esc(cita)}”</blockquote>`);
  const doc = libre ? notas.filter((x) => x.text.trim()) : [];
  const cuerpo = (libre ? hojaLibreHTML(doc) : "") + (libre ? (lee && pc ? capitulosHTML(b, [], [], true) : "") : capitulosHTML(b, notas, list, pc));
  if (cuerpo) out.push(cuerpo);
  if (!libre) {
    let primera = !!cita;
    const citas = seccionLineas(b, "quotes").filter((x) => { if (primera && x.text.trim()) { primera = false; return false; } return true; });
    out.push(parteHTML("notas", "Notas", rest.map((i) => notas[i])), parteHTML("ideas", "Ideas clave", seccionLineas(b, "ideas")), parteHTML("citas", cita ? "Más citas" : "Citas", citas), fin ? "" : parteHTML("cierre-libro", "Conclusión", seccionLineas(b, "conclusion")));
  }
  const dentro = out.join(""), vacio = !dentro || (lee && pc && !cita && !doc.length && !list.length && !conc && !b.ideas && !rest.length);
  const solo = !dentro ? r.status === "" ? `<p class="grande">Todavía no lo empiezas.</p>${lleno("read-status", "Empezar a leer", ' data-value="reading"')}`
    : lee ? `<p class="grande">Una frase por capítulo basta para recordar un libro.</p>`
    : `<p class="grande">¿Qué te llevas de este libro?</p>${lleno("edit", "Escribir tu conclusión", ' data-section="conclusion"')}` : "";
  return `<article class="lectura${solo || (fin && conc && !list.length && !rest.length && !b.ideas && !cita) ? " cerrado" : ""}${vacio ? " sin-notas" : ""}">${solo || dentro}<div class="pie-libro">${r.status === "" && dentro ? `<button type="button" class="accion" data-action="read-status" data-value="reading">Empezar a leer</button>` : ""}<button type="button" class="accion quieta" data-action="edit">Editar libro</button></div></article>`;
}

function bookShelfHTML(actual, pc) {
  const books = librosVivos(), c = Reading.counts(books);
  if (!c.reading && !c.done) state.bookFilter = "all";
  const shown = Reading.filter(books, state.bookFilter), f = state.bookFilter;
  const filtro = c.reading || c.done ? `<div id="book-filter" class="seg" role="radiogroup" aria-label="Qué libros">${[["all", "Todos"], ["reading", "Leyendo"], ["done", "Terminados"]].map(([k, label]) => `<button type="button" data-filter="${k}" role="radio" aria-checked="${f === k}" class="${f === k ? "active" : ""}"><span>${label}</span></button>`).join("")}</div>` : "";
  return `${filtro}<ul id="book-list" class="libros">${shown.map((b) => {
    const r = Reading.info(b), aqui = pc && b === actual, prog = aqui && r.status === "reading" ? Reading.STATUS_LABEL.reading : Reading.progressText(b) || Reading.STATUS_LABEL[""];
    return `<li class="book-card" data-book="${esc(b.id)}"${aqui ? ' aria-current="true"' : ""}><button type="button" class="book-open" data-action="open" aria-label="${esc([b.title || "Sin título", b.author, prog].filter(Boolean).join(", "))}. Abrir"><strong class="book-row-title">${libroTitulo(b)}</strong><small class="book-row-prog ${r.status}">${esc(prog)}</small>${b.author ? `<small class="book-row-author">${RT.toHTML(b.author, b.authorMarks)}</small>` : ""}${tieneTira(b) && !(aqui && recorridoHTML(b)) ? `<span class="tira chica" aria-hidden="true">${tiraTrazos(b)}</span>` : ""}</button>${aqui ? recorridoHTML(b) : ""}</li>`;
  }).join("") || `<li class="nada">${f === "reading" ? "No estás leyendo ningún libro" : "Aún no terminas ningún libro"}</li>`}</ul>${pc ? `<button type="button" id="new-book" class="accion" data-action="bk-add">Nuevo libro</button>` : ""}`;
}

function renderBookView() {
  const pc = PC.matches, books = librosVivos(), b = libroActual(), estante = !!b && (pc || state.shelf);
  document.body.classList.toggle("sin-libros", !b);
  const escribe = document.activeElement?.matches?.("#book-read [data-cap-texto]") ? document.activeElement : null, sitio = escribe && [escribe.dataset.capTexto, escribe.selectionStart, escribe.selectionEnd];
  $("#book-shelf").innerHTML = b ? bookShelfHTML(b, pc) : "";
  $("#book-shelf").classList.toggle("hidden", !estante);
  $("#book-read").classList.toggle("hidden", !!b && !pc && state.shelf);
  $("#book-read").innerHTML = b ? bookReadHTML(b, pc) : `<article class="lectura cerrado"><p class="grande">Con una frase por capítulo basta para recordar un libro.</p><button type="button" id="new-book" class="lleno" data-action="bk-add">Añadir el libro que lees</button></article>`;
  const zona = $("#book-zone"), r = b && Reading.info(b), otros = books.length - 1;
  // abajo, en el celular, solo el paso entre capítulos; escribir, «Ya lo leí» y «Mis libros» están en el botón de arriba
  zona.innerHTML = pc || !b ? "" : state.shelf ? `<div class="hacer"><button type="button" id="new-book" class="accion" data-action="bk-add">Nuevo libro</button><button type="button" class="accion quieta" data-action="estante">Volver al libro</button></div>`
    : recorridoHTML(b);
  zona.classList.toggle("hidden", !zona.innerHTML);
  zona.classList.toggle("en-estante", !!state.shelf);
  $("#open-settings").setAttribute("aria-label", !pc && b && !state.shelf && state.tab === "books" ? "Opciones del libro y ajustes" : "Ajustes");
  if (sitio) { const t = $(`#book-read [data-cap-texto="${sitio[0]}"]`); if (t) { t.focus({ preventScroll: true }); t.setSelectionRange(sitio[1], sitio[2]); } }
  updateActiveDots();
  if (state.tab !== "books") return;
  if (b) state.book = b.id; // mientras la miras, un cambio de otro dispositivo no la cambia por otra
  const titulo = $("#page-title"), lista = !pc && state.shelf && b, n = Reading.counts(books).reading;
  titulo.innerHTML = lista ? cuantas(books.length, "libro", "libros") : b ? libroTitulo(b) : "Sin libros";
  const largo = lista || !b ? 0 : b.title.length;
  titulo.classList.toggle("medio", largo > 14 && largo <= 26);
  titulo.classList.toggle("largo", largo > 26);
  if (b && !lista && RT.cleanAlign(b.titleAlign)) titulo.dataset.align = b.titleAlign; else delete titulo.dataset.align;
  $("#page-sub").textContent = lista ? (n ? `${n} en lectura` : "Ninguno en lectura") : !b ? "todavía" : Reading.progressText(b) || Reading.STATUS_LABEL[""];
}
PC.addEventListener("change", () => { if (PC.matches) cierraEstante(); renderBooks(); });

function renderBooks() {
  closeSlash();
  renderBookView();
  renderBookPage();
}
/* Al entrar a la pestaña se vuelve al libro que lees; al salir se guarda lo que estuvieras editando */
function entrarLibros() { Object.assign(state, { book: null, cap: 0, capEdit: 0, bookFilter: "all" }); cierraEstante(); renderBookView(); }
function salirLibros() {
  if (state.openBook) closeBook();
  cierraEstante();
  $("#page-title").classList.remove("medio", "largo");
  delete $("#page-title").dataset.align;
}
function cierraEstante() { if (state.shelf) { state.shelf = false; soltarCapa("#book-shelf"); } }
function verLibro(id) { Object.assign(state, { book: id, cap: 0, capEdit: 0 }); cierraEstante(); renderBookView(); window.scrollTo(0, 0); }

function irCapitulo(n) {
  const b = libroActual(), total = Reading.info(b).chapters || Reading.MAX;
  state.cap = Math.min(total, Math.max(1, n));
  saltoLectura();
  renderBookView();
  const c = b.template === "free" && Reading.chapters(libroNotas(b)).list.find((x) => x.n === state.cap);
  if (c) $(`#book-read .blk[data-id="${CSS.escape(b.doc[c.lines[0].i].id)}"]`)?.scrollIntoView({ block: "start" }); else window.scrollTo(0, 0);
}

/* La tira se arrastra con el dedo, se toca o se mueve con las flechas */
let tiraCaja = null;
const enTira = (x) => { const b = libroActual(), n = Math.min(Reading.info(b).chapters, Math.max(1, Math.ceil((x - tiraCaja.left) / tiraCaja.width * Reading.info(b).chapters))); if (n !== capDesde(b)) irCapitulo(n); };
$("#tab-books").addEventListener("pointerdown", (e) => { const t = e.target.closest("[data-tira]"); if (t && !e.button) { tiraCaja = t.getBoundingClientRect(); enTira(e.clientX); } });
window.addEventListener("pointermove", (e) => { if (tiraCaja) enTira(e.clientX); });
["pointerup", "pointercancel"].forEach((t) => window.addEventListener(t, () => { tiraCaja = null; }));
$("#tab-books").addEventListener("keydown", (e) => {
  const paso = e.target.matches("[data-tira]") && { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
  if (paso) { e.preventDefault(); irCapitulo(capDesde(libroActual()) + paso); $("#tab-books [data-tira]")?.focus({ preventScroll: true }); }
});

/* Escribir un capítulo: en el celular, en una hoja; en el computador, dentro del texto */
function abreCapitulo(b, n) {
  if (PC.matches) {
    state.capEdit = Reading.info(b).status === "reading" && n === Reading.info(b).chapter ? 0 : n;
    renderBookView();
    const t = $(`#book-read [data-cap-texto="${n}"]`);
    if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); }
    return;
  }
  state.chapterBook = b.id;
  $("#chapter-sheet-title").textContent = `${b.title || "Sin título"}, capítulo ${n}`;
  $("#chapter-sheet-body").innerHTML = capEditorHTML(b, n);
  openSheet("#chapter-sheet");
  setTimeout(() => { const t = $("#chapter-sheet textarea"); t?.focus(); t?.setSelectionRange(t.value.length, t.value.length); }, 50);
}
function closeChapterSheet() { closeSheet("#chapter-sheet"); state.chapterBook = null; }
$("#chapter-sheet-close").addEventListener("click", closeChapterSheet);
$("#chapter-sheet").addEventListener("click", (e) => {
  if (e.target === $("#chapter-sheet")) return closeChapterSheet();
  const btn = e.target.closest("[data-action=cap-save]"), b = state.books.find((x) => x.id === state.chapterBook);
  if (!btn) return;
  const texto = $("#chapter-sheet textarea").value;
  closeChapterSheet();
  if (b) guardaCapitulo(b, Number(btn.dataset.n), texto);
});
document.addEventListener("input", (e) => {
  const n = e.target.dataset?.capTexto, id = n && (state.chapterBook || libroActual()?.id);
  if (!id) return;
  if (e.target.value.trim()) state.capDrafts[`${id}|${n}`] = e.target.value; else delete state.capDrafts[`${id}|${n}`];
  save(KEYS.capDrafts, state.capDrafts);
});
document.addEventListener("keydown", (e) => { // Ctrl + Enter guarda el capítulo
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && e.target.matches?.("[data-cap-texto]")) { e.preventDefault(); e.target.parentElement.querySelector("[data-action=cap-save]").click(); }
});

/* ---- La página de editar: todos los campos del libro, con guardado automático ---- */
function bookMetaHTML(d) {
  const r = Reading.info(d), num = (id, v, label, ph) => `<input id="${id}" class="num" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="3" value="${v || ""}" placeholder="${ph}" aria-label="${label}">`;
  const total = num("book-chapters", r.chapters, "Total de capítulos", "?");
  return `<div class="par"><h3>Lectura</h3><div class="niveles seg" role="radiogroup" aria-label="Estado de lectura">${Reading.STATUSES.map((k) => `<button type="button" role="radio" data-action="read-status" data-value="${k}" aria-checked="${r.status === k}" class="${r.status === k ? "active" : ""}"><span>${Reading.STATUS_LABEL[k]}</span></button>`).join("")}</div></div>
    <div class="par"><h3>${r.status === "reading" ? "Capítulo" : "Capítulos"}</h3><p class="voy">${r.status === "reading" ? `${num("book-chapter", r.chapter, "Capítulo en el que vas", "1")} de ` : ""}${total}</p></div>`;
}
function bookEditHTML(d) {
  const free = d.template === "free";
  const linea = (campo, ph, label) => `<div class="field rt-edit rt-line" contenteditable="true" role="textbox" data-field="${campo}" data-max="200" data-ph="${ph}" aria-label="${label}"${alignAttr(d[campo + "Align"])}>${RT.toHTML(d[campo], d[campo + "Marks"])}</div>`;
  return `<div class="ficha libro-ficha">
      ${linea("title", "Título del libro", "Título")}
      <div class="par"><h3>Autor</h3>${linea("author", "Quién lo escribió", "Autor")}</div>
      <div id="book-meta">${bookMetaHTML(d)}</div>
      <div class="par"><h3>Forma</h3><div class="niveles seg" role="radiogroup" aria-label="Forma del resumen">${[["blocks", "Por bloques"], ["free", "Hoja libre"]].map(([k, t]) => `<button type="button" role="radio" data-action="template" data-value="${k}" aria-checked="${free === (k === "free")}" class="${free === (k === "free") ? "active" : ""}"><span>${t}</span></button>`).join("")}</div></div>
    </div>
    ${free ? `<div class="editor-box"><div class="editor doc" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Contenido del resumen"></div></div>`
    : SECTIONS.map((s) => `<section class="parte-ed ${s.cls}"><h3>${s.label}</h3><div class="field editor doc sec-editor" contenteditable="true" role="textbox" aria-multiline="true" aria-label="${esc(s.label)}" data-section="${s.key}"></div></section>`).join("")}
    ${d.isNew ? "" : '<footer class="cierre"><button type="button" class="accion quieta" data-action="delete">Eliminar libro</button></footer>'}`;
}

function renderBookPage() {
  const page = $("#book-page"), book = state.books.find((b) => b.id === state.openBook);
  if (!book || !state.editing.has(book.id)) { page.classList.add("hidden"); soltarCapa("#book-page"); document.body.classList.remove("no-scroll"); return; }
  page.dataset.book = book.id;
  page.classList.remove("hidden");
  registrarCapa("#book-page");
  document.body.classList.add("no-scroll");
  const draft = state.drafts.get(book.id);
  $("#book-detail").innerHTML = bookEditHTML(draft);
  const ed = $("#book-detail .editor:not(.sec-editor)");
  const autosave = () => scheduleBookSave(book.id);
  if (ed) mountEditor(ed, draft.doc, autosave);
  $$("#book-detail .sec-editor").forEach((el) => { // los cuadros por bloques: una línea = un bloque de texto
    const s = SECTIONS.find((x) => x.key === el.dataset.section);
    el.style.setProperty("--ph", JSON.stringify(s.hint));
    mountEditor(el, linesToBlocks(draft[s.key], draft[s.key + "Marks"], draft[s.key + "Aligns"]), autosave, { plain: true });
  });
}

function openBook(id, seccion) {
  const book = state.books.find((b) => b.id === id);
  if (!book) return;
  if (state.openBook && state.openBook !== id) closeBook();
  if (!state.editing.has(id)) beginEdit(book);
  state.openBook = id;
  renderBooks();
  $("#book-page").scrollTop = 0;
  if (seccion) $(`#book-detail .sec-editor[data-section="${seccion}"] .blk`)?.scrollIntoView({ block: "center" });
}
/* Termina la edición. Todo se guardó solo; un libro nuevo que quedó vacío no se crea. */
function closeBook() {
  const id = state.openBook, book = state.books.find((b) => b.id === id);
  if (id && state.editing.has(id)) {
    saveBookDraft(id);
    endEdit(id);
    if (book && book.isNew) state.books = state.books.filter((b) => b.id !== id); else if (book && state.book !== id) Object.assign(state, { book: id, cap: 0, capEdit: 0 });
  }
  state.openBook = null;
  renderBooks();
}
$("#book-back").addEventListener("click", closeBook);

function persistBooks() { commitBooks(); renderBooks(); }

/* Punto activo del carril: el último título que ya pasó por la parte alta de la pantalla */
/* En la hoja libre sin total, «Capítulo N» sigue al capítulo que estás leyendo */
function updateCapActual() {
  const nav = document.querySelector(".recorrido.sigue"), b = nav && libroActual();
  if (!b) return;
  const notas = libroNotas(b), caps = Reading.chapters(notas).list;
  let cur = null;
  caps.forEach((c) => { const el = $(`#book-read .blk[data-id="${CSS.escape(notas[c.lines[0].i].id)}"]`); if (el && el.getBoundingClientRect().top <= 180) cur = c.n; });
  if (cur === null || cur === state.cap) return;
  state.cap = cur;
  const ns = caps.map((c) => c.n), i = ns.indexOf(cur);
  document.querySelectorAll(".recorrido.sigue").forEach((r) => {
    r.querySelector(".cap-actual").textContent = `Capítulo ${cur}${r.dataset.total ? ` de ${r.dataset.total}` : ""}`;
    r.querySelector("[data-action=cap-prev]").disabled = i <= 0;
    r.querySelector("[data-action=cap-next]").disabled = i >= ns.length - 1;
  });
}
window.addEventListener("scroll", updateCapActual, { passive: true });

/* Celular, Resúmenes: al leer hacia abajo se esconden el menú y los controles de abajo; al subir un poco, vuelven */
let leeY = 0, leeQuieto = 0;
const saltoLectura = () => { leeQuieto = Date.now() + 1500; document.body.classList.remove("leyendo"); }; // un salto (flecha o punto) no esconde nada
function alLeer() {
  const y = Math.max(0, scrollY), d = y - leeY, leyendo = !PC.matches && state.tab === "books" && !state.shelf;
  if (Date.now() < leeQuieto) { leeY = y; return; }
  if (!leyendo || y < 40) document.body.classList.remove("leyendo");
  else if (d > 6) document.body.classList.add("leyendo");
  else if (d < -6) document.body.classList.remove("leyendo");
  if (Math.abs(d) > 6 || !leyendo) leeY = y;
}
window.addEventListener("scroll", alLeer, { passive: true });

function updateActiveDots() {
  const body = $("#book-read .free-body"), heads = body ? [...body.querySelectorAll(".dot-rail button")].map((b) => body.querySelector(`.blk[data-id="${CSS.escape(b.dataset.target)}"]`)).filter(Boolean) : [];
  if (!heads.length) return;
  let current = heads[0].dataset.id;
  heads.forEach((h) => { if (h.getBoundingClientRect().top <= 180) current = h.dataset.id; });
  if (scrollY > 0 && innerHeight + scrollY >= document.documentElement.scrollHeight - 4) current = heads[heads.length - 1].dataset.id;
  body.querySelectorAll(".dot-rail button").forEach((b) => b.classList.toggle("active", b.dataset.target === current));
}
window.addEventListener("scroll", updateActiveDots, { passive: true });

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
  if (state.openBook) closeBook();
  const book = {
    id: uid(), title: "", author: "", template: state.settings.lastTemplate || "blocks",
    ideas: "", notes: "", quotes: "", conclusion: "", doc: [], collapsed: false, isNew: true,
  };
  state.books.unshift(book);
  cierraEstante();
  openBook(book.id);
  $('#book-detail [data-field="title"]')?.focus();
}

/* Lectura, capítulo y total mientras se edita: van al borrador y se guardan con lo demás, sin repintar los cuadros */
function cambiaMeta(patch) {
  const id = $("#book-page").dataset.book, d = state.drafts.get(id);
  if (!d || !patch) return;
  Object.assign(d, patch);
  $("#book-meta").innerHTML = bookMetaHTML(d);
  scheduleBookSave(id);
}

function onBookClick(e) {
  const btn = e.target.closest("[data-action], [data-filter]");
  if (!btn) return;
  if (btn.dataset.filter) { state.bookFilter = btn.dataset.filter; renderBookView(); $(`#book-filter [data-filter=${state.bookFilter}]`)?.focus({ preventScroll: true }); return; }
  const action = btn.dataset.action, editando = !!btn.closest("#book-page"), n = Number(btn.dataset.n);
  if (action === "bk-add") return createNewBook();
  const book = editando ? state.books.find((b) => b.id === state.openBook) : libroActual();
  if (!book) return;
  const d = state.drafts.get(book.id);
  switch (action) {
    case "open": if (state.openBook) closeBook(); verLibro(btn.closest("[data-book]").dataset.book); break;
    case "estante":
      if (state.shelf) cierraEstante(); else { state.shelf = true; $("#book-shelf").classList.remove("hidden"); registrarCapa("#book-shelf"); }
      renderBookView();
      window.scrollTo(0, 0);
      break;
    case "edit": openBook(book.id, btn.dataset.section); break;
    case "read-status":
      if (editando) { cambiaMeta(Reading.setStatus(d, btn.dataset.value, Date.now())); $("#book-meta .active")?.focus({ preventScroll: true }); }
      else applyReading(book, Reading.setStatus(book, btn.dataset.value, Date.now()), Reading.STATUS_LABEL[btn.dataset.value]);
      break;
    case "cap-edit": abreCapitulo(book, n); break;
    case "cap-save": guardaCapitulo(book, n, btn.parentElement.querySelector("[data-cap-texto]").value); break;
    case "cap-leido": state.cap = 0; applyReading(book, Reading.addChapterNote(book, "", Date.now()), `Capítulo ${Reading.info(book).chapter} leído`); break;
    case "cap-ir": irCapitulo(n); break;
    case "cap-prev": case "cap-next":
      irCapitulo(capVecino(book, action === "cap-prev" ? -1 : 1));
      $(`#tab-books [data-action=${action}]:not(:disabled)`)?.focus({ preventScroll: true });
      break;
    case "goto": saltoLectura(); $(`#book-read .blk[data-id="${CSS.escape(btn.dataset.target)}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" }); break;
    case "template":
      syncDraft($("#book-page"), d);
      d.template = btn.dataset.value;
      renderBookPage();
      scheduleBookSave(book.id);
      break;
    case "delete":
      askConfirm(`¿Eliminar "${book.title || "Sin título"}" y todo su resumen?`).then((ok) => {
        if (!ok) return;
        state.books = state.books.filter((b) => b.id !== book.id);
        endEdit(book.id);
        Object.assign(state, { openBook: null, book: null, cap: 0 });
        persistBooks();
      });
      break;
    case "done": closeBook(); break;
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
  if (!out.doneAt) drop("doneAt");
  Object.assign(book, out);
  if (state.settings.lastTemplate !== out.template) { state.settings.lastTemplate = out.template; save(KEYS.settings, state.settings); }
  commitBooks();
  renderBookView();
}

/* Título y autor (campos de una línea) también disparan el guardado automático */
$("#book-page").addEventListener("input", (e) => {
  if (e.target.matches(".num")) { e.target.value = e.target.value.replace(/\D/g, "").slice(0, 3); return; }
  const id = $("#book-page").dataset.book;
  if (id && state.editing.has(id) && e.target.closest(".rt-line[data-field]")) scheduleBookSave(id);
});
$("#book-page").addEventListener("change", (e) => {
  const d = state.drafts.get($("#book-page").dataset.book), v = e.target.value;
  if (!d || !e.target.matches(".num")) return;
  alSoltar(() => cambiaMeta(e.target.id === "book-chapters" ? Reading.setTotal(d, v) : Reading.step(d, (Number(v) || 1) - Reading.info(d).chapter)));
});
$("#book-page").addEventListener("keydown", (e) => { if (e.target.matches(".num") && e.key === "Enter") { e.preventDefault(); e.target.blur(); } });

/* Guarda ya lo que esté a medio escribir (al ocultar o cerrar la app) */
function flushEdits() {
  if (state.notesTask) { clearTimeout(notesTimer); saveNotes(); }
  if (bookTimerId) saveBookDraft(bookTimerId);
}
$("#tab-books").addEventListener("click", onBookClick);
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

const RT_SEGUIDOS = { daily: "días seguidos", weekly: "semanas seguidas", monthly: "meses seguidos" };
const trazo = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const RT_ICONS = { prev: trazo("M15 5l-7 7 7 7"), next: trazo("M9 5l7 7-7 7"), up: trazo("M12 19V5M6 11l6-6 6 6"), down: trazo("M12 5v14M6 13l6 6 6-6") };
const rtDia = (i) => Routine.DAY_NAME[i].slice(0, 3);
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const rtJustChecked = new Set();
function markRoutineJustChecked(key) {
  rtJustChecked.add(key);
  setTimeout(() => rtJustChecked.delete(key), 300);
}

/* Una sola pantalla: qué falta hoy y cómo va la semana. Siete columnas de barras, una barra por día;
   lo semanal y lo mensual es una sola barra tan ancha como las siete columnas. */
function rtRango(dates) {
  const a = Routine.parseDate(dates[0]), b = Routine.parseDate(dates[6]), mes = (d, month) => d.toLocaleDateString("es", { month }).replace(".", "");
  return a.getMonth() === b.getMonth() ? `${a.getDate()} al ${b.getDate()} de ${mes(b, "long")}` : `${a.getDate()} ${mes(a, "short")} al ${b.getDate()} ${mes(b, "short")}`;
}
function rtFrecuencia(item) {
  if (item.freq === "weekly") return "una vez por semana";
  if (item.freq === "monthly") return "una vez al mes";
  const d = Routine.describeDays(item);
  return !d ? "cada día" : d.includes(",") ? item.days.map((n) => rtDia(n - 1)).join(", ") : d;
}
const rtBoton = (action, label, cls = "") => `<button type="button" class="accion ${cls}" data-action="${action}">${label}</button>`;

function rtVaciaHTML(now) { // sin hábitos: la fila del primero, con su semana por venir, y ejemplos para escribirlo
  const puntos = `<span class="rt-puntos" aria-hidden="true">${Routine.weekDates(Routine.weekKey(now)).map((d) => `<i class="p-${d === now ? "pending" : "future"}"></i>`).join("")}</span>`;
  return `<div class="rutina lista vacia"><ul class="rt-lista"><li class="rt-fila"><button type="button" class="rt-chk" data-action="rt-add" aria-label="Escribir tu primer hábito"><span></span></button><div class="rt-texto"><button type="button" class="rt-nombre" data-action="rt-add">Tu primer hábito</button>${puntos}</div></li></ul>
    <div class="para-empezar"><p>Escribe cada cuánto y qué. Toca un ejemplo</p>${["cada día leer", "de lunes a viernes caminar", "cada domingo llamar a la familia"].map((x) => `<button type="button" data-action="rt-ejemplo">${x}</button>`).join("")}</div>
  </div>`;
}
/* Rutina «Hoy primero»: lo que toca hoy arriba, cada hábito con la casilla de Pendientes y, debajo del nombre,
   la semana en siete puntos discretos. Lo que hoy no toca va al final, apagado. */
const RT_PUNTO = { done: "hecho", miss: "no se hizo", pending: "hoy, sin marcar", future: "por venir", na: "no toca" };
const RT_CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'; // el de Pendientes
function rtChk(item, date, hecho, action, cuando) {
  return `<button type="button" class="rt-chk" data-action="${action}" data-date="${date}" role="checkbox" aria-checked="${hecho}" aria-label="${esc(item.text)}, ${cuando}"><span>${RT_CHECK}</span></button>`;
}
const rtNombre = (item, abierto = false) => `<button type="button" class="rt-nombre" data-action="rt-nombre" aria-expanded="${abierto}" title="${esc(item.text)}">${esc(item.text)}</button>`;
function rtPeriodo(item, s, now) { // fecha que marca lo semanal o mensual, y cómo se dice
  const semanal = item.freq === "weekly", date = semanal ? s.dates[0] : s.dates[6] < now ? s.dates[6] : now;
  return { date, cuando: semanal ? (s.current ? "esta semana" : "esa semana") : Routine.parseDate(date).toLocaleDateString("es", { month: "long" }) };
}
const rtAbiertos = new Set(); // hábitos con el nombre completo y la semana abierta para corregir días
const RT_LETRAS = ["L", "M", "M", "J", "V", "S", "D"];
function rtListaHTML(now, s, filas) {
  const pc = PC.matches, n = (r) => Routine.periodStreak(state.routine, r.item, now);
  const seguidos = (r) => { const k = n(r); return k > 1 ? `<small class="rt-racha">${k} ${RT_SEGUIDOS[r.item.freq]}</small>` : ""; };
  const iHoy = s.dates.indexOf(now);
  const paseo = `<div class="paseo"><button type="button" data-action="rt-week-prev" aria-label="Semana anterior">${RT_ICONS.prev}</button><span id="routine-week-label" aria-live="polite">${rtRango(s.dates)}</span><button type="button" data-action="rt-week-next" aria-label="Semana siguiente" ${s.current ? "disabled" : ""}>${RT_ICONS.next}</button>${pc ? rtBoton("rt-add", "Añadir hábito") : ""}${rtBoton("rt-edit", "Editar")}</div>`;
  let cuerpo;
  {
    const puntos = (r) => `<span class="rt-puntos" role="img" aria-label="${r.cells.map((c, i) => `${Routine.DAY_NAME[i]}: ${RT_PUNTO[c]}`).join(", ")}">${r.cells.map((c, i) => `<i class="p-${c}${i === iHoy ? " es-hoy" : ""}"></i>`).join("")}</span>`;
    const fila = (r, apagada) => {
      const diario = r.item.freq === "daily", per = !diario && rtPeriodo(r.item, s, now);
      const hecho = diario ? r.cells[iHoy] === "done" : r.done;
      const chk = !s.current ? "" : diario ? (apagada ? `<span class="rt-chk-hueco"></span>` : rtChk(r.item, now, hecho, "rt-cell", "hoy")) : rtChk(r.item, per.date, hecho, "rt-per-toggle", per.cuando);
      const debajo = diario ? puntos(r) : `<small class="rt-cuando">${capital(per.cuando)}</small>`;
      // abierta: la semana con un botón por día para corregir uno que se olvidó (o marcar hoy)
      const semana = diario && rtAbiertos.has(r.item.id) ? `<div class="rt-semana" role="group" aria-label="Corregir la semana de ${esc(r.item.text)}">${r.cells.map((c, i) => c === "na" || c === "future"
        ? `<span class="rt-dia ${c}"><b>${RT_LETRAS[i]}</b><i></i></span>`
        : `<button type="button" class="rt-dia ${c}${i === iHoy ? " hoy" : ""}" data-action="rt-cell" data-date="${s.dates[i]}" role="checkbox" aria-checked="${c === "done"}" aria-label="${esc(r.item.text)}, ${i === iHoy ? "hoy" : `${Routine.DAY_NAME[i]} ${Number(s.dates[i].slice(8))}`}"><b>${RT_LETRAS[i]}</b><i></i></button>`).join("")}</div>` : "";
      const desliza = s.current && !apagada ? ` data-hecho="${hecho}"` : ""; // se puede deslizar para marcar hoy
      const abierta = rtAbiertos.has(r.item.id);
      return `<li class="rt-fila${apagada ? " apagada" : ""}${hecho ? " hecha" : ""}${abierta ? " nombre-abierto" : ""}" data-id="${esc(r.item.id)}"${desliza}>${chk}<div class="rt-texto">${rtNombre(r.item, abierta)}${debajo}</div>${seguidos(r)}${semana}</li>`;
    };
    const toca = filas.filter((r) => r.item.freq !== "daily" || !s.current || r.cells[iHoy] !== "na"), notoca = s.current ? filas.filter((r) => r.item.freq === "daily" && r.cells[iHoy] === "na") : [];
    cuerpo = `<ul class="rt-lista a">${toca.map((r) => fila(r, false)).join("")}</ul>${notoca.length ? `<h3 class="rt-aparte">Hoy no toca</h3><ul class="rt-lista a">${notoca.map((r) => fila(r, true)).join("")}</ul>` : ""}`;
  }
  const comentario = s.review ? `<section class="comentario" aria-label="Comentario de la semana"><h3>Comentario de la semana</h3><p>${esc(s.review.text)}</p>${s.review.by ? `<small>${esc(s.review.by)}</small>` : ""}</section>`
    : pc && s.current && syncLinked() ? `<p class="espera">El comentario de la semana llega el domingo ${Number(s.dates[6].slice(8))}.</p>` : "";
  return `<div class="rutina lista">${paseo}${filas.length ? cuerpo : `<p class="sin-datos">Esa semana aún no tenías hábitos.</p>`}${comentario}</div>`;
}

function rtSemanaHTML(now) {
  const s = Routine.weekStats(state.routine, state.routineWeek || Routine.weekKey(now), now);
  const diarios = s.daily.filter((r) => s.current || r.cells.some((c) => c !== "na")); // en una semana vieja, solo los que ya existían
  return rtListaHTML(now, s, [...diarios, ...s.weekly, ...s.monthly]);
}
function rtEditarHTML() {
  const d = routineDraft, fila = (it) => {
    if (d && d.id === it.id) return `<li data-id="${esc(it.id)}" class="abierto">${rtFormaHTML(d)}</li>`;
    const g = Routine.items(state.routine, it.freq), i = g.indexOf(it), flecha = (dir, no) => `<button type="button" class="flecha" data-action="rt-${dir}" aria-label="${dir === "up" ? "Subir" : "Bajar"} ${esc(it.text)}" ${no ? "disabled" : ""}>${RT_ICONS[dir]}</button>`;
    return `<li data-id="${esc(it.id)}" data-freq="${it.freq}"><button type="button" class="nombre" data-action="rt-item-edit"><strong>${esc(it.text)}</strong><small>${rtFrecuencia(it)}</small></button>${flecha("up", !i)}${flecha("down", i === g.length - 1)}</li>`;
  };
  const pie = `${rtBoton("rt-add", "Añadir hábito")}${rtBoton("rt-edit", "Listo")}`;
  return `<div class="rutina editando"><ul class="orden">${Routine.FREQS.flatMap((f) => Routine.items(state.routine, f)).map(fila).join("")}${d && !d.id ? `<li class="abierto">${rtFormaHTML(d)}</li>` : ""}</ul>${PC.matches ? `<aside class="rt-lado"><footer>${pie}</footer></aside>` : `<div class="zona">${pie}</div>`}</div>`;
}

function renderRoutine() {
  if (state.tab !== "routine") return;
  const now = today(), all = Routine.items(state.routine), editando = state.routineEdit && (all.length || routineDraft);
  const s = Routine.weekStats(state.routine, state.routineWeek || Routine.weekKey(now), now), hoy = Routine.today(state.routine, now).daily, n = hoy.filter((r) => r.done).length;
  $("#page-title").textContent = editando ? (routineDraft && !routineDraft.id && !all.length ? "Primer hábito" : "Editar rutina") : !all.length ? "Sin hábitos" : hoy.length ? `${n} de ${hoy.length} hoy` : "Hoy no toca nada";
  $("#page-sub").textContent = editando ? (all.length ? `${all.length} ${all.length === 1 ? "hábito" : "hábitos"}` : "") : !all.length ? "todavía" : s.due ? `${s.done} de ${s.due} ${s.current ? "esta" : "esa"} semana` : s.current ? "Nada marcado esta semana" : "Sin datos esa semana";
  $("#routine-body").innerHTML = editando ? rtEditarHTML() : all.length ? rtSemanaHTML(now) : rtVaciaHTML(now);
}
PC.addEventListener("change", () => renderRoutine());

/* Añadir o editar un hábito: el formulario se abre en su renglón */
let routineDraft = null; // { id, text, freq, days:[…], volver }

function rtFormaHTML(d) {
  const elegir = (attr, v, on, label, extra = "") => `<button type="button" data-${attr}="${v}" ${extra} class="${on ? "active" : ""}"><span>${label}</span></button>`;
  return `<div class="forma-habito">
    <label for="rt-text">¿Qué quieres hacer?</label>
    <input id="rt-text" maxlength="${Routine.MAX_TEXT}" autocomplete="off" placeholder="Leer" value="${esc(d.text)}">
    <h3>¿Cada cuánto?</h3>
    <div class="seg" id="rt-freq" role="radiogroup" aria-label="Frecuencia">${Routine.FREQS.map((f) => elegir("freq", f, d.freq === f, Routine.FREQ_LABEL[f], `role="radio" aria-checked="${d.freq === f}"`)).join("")}</div>
    ${d.freq === "daily" ? `<h3>¿Qué días?</h3><div class="que-dias seg" id="rt-days" role="group" aria-label="Días de la semana">${Routine.DAY_NAME.map((x, i) => { const on = !d.days.length || d.days.includes(i + 1); return elegir("day", i + 1, on, rtDia(i), `aria-pressed="${on}" aria-label="${x}"`); }).join("")}</div>` : ""}
    <p id="rt-error" class="rem-error" role="alert"></p>
    <div class="cierre">${d.id ? rtBoton("rt-delete", "Eliminar hábito", "quieta") : rtBoton("rt-cancel", "Cancelar", "quieta")}${rtBoton("rt-save", "Guardar")}</div>
  </div>`;
}
function openHabit(item) { // null = uno nuevo
  if (!saveHabit()) return;
  const volver = !(state.routineEdit && Routine.items(state.routine).length);
  routineDraft = item ? { id: item.id, text: item.text, freq: item.freq, days: [...item.days], volver } : { id: null, text: "", freq: "daily", days: [], volver };
  state.routineEdit = true;
  renderRoutine();
  $(".forma-habito")?.scrollIntoView({ block: "nearest" });
  if (!item) $("#rt-text").focus();
}
/* Guarda lo que haya abierto. Devuelve false si falta el nombre de un hábito que ya existe */
function saveHabit(pedido = false) {
  const d = routineDraft;
  if (!d) return true;
  if (d.id || d.text.trim() || pedido) {
    const data = { text: d.text, freq: d.freq, days: d.freq === "daily" ? d.days : [] };
    const ok = d.id ? Routine.updateItem(state.routine, d.id, data) : Routine.addItem(state.routine, data, Date.now(), uid());
    if (!ok) { $("#rt-error").textContent = "Escribe qué quieres hacer."; $("#rt-text").focus(); return false; }
    commitRoutine();
  }
  closeHabit();
  return true;
}
function closeHabit() {
  if (routineDraft?.volver) state.routineEdit = false;
  routineDraft = null;
}
function leaveRoutine() { // al salir de la pestaña se guarda lo escrito
  if (routineDraft && !saveHabit()) closeHabit();
  state.routineEdit = false;
  state.routineWeek = null;
}
$("#routine-body").addEventListener("input", (e) => { if (e.target.id === "rt-text" && routineDraft) routineDraft.text = e.target.value; });
$("#routine-body").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.id === "rt-text") { e.preventDefault(); if (saveHabit(true)) renderRoutine(); }
  if (e.key === "Escape" && routineDraft) { closeHabit(); renderRoutine(); }
});
$("#routine-body").addEventListener("click", (e) => {
  const d = routineDraft, freq = e.target.closest("[data-freq]:is(button)"), day = e.target.closest("[data-day]");
  if (!d || (!freq && !day)) return;
  if (freq) d.freq = freq.dataset.freq;
  else { // sin días marcados = todos; al tocar uno se pasa a elegir días concretos
    const n = Number(day.dataset.day), set = new Set(d.days.length ? d.days : [1, 2, 3, 4, 5, 6, 7]);
    if (set.has(n)) set.delete(n); else set.add(n);
    if (!set.size) return; // al menos un día
    d.days = Routine.cleanDays([...set]);
  }
  const foco = freq ? `[data-freq="${d.freq}"]:is(button)` : `[data-day="${day.dataset.day}"]`;
  renderRoutine();
  $(`#routine-body ${foco}`)?.focus({ preventScroll: true });
});

$("#routine-body").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const li = btn.closest("[data-id]");
  const item = li && state.routine.find((r) => r.id === li.dataset.id && r.kind === "item");
  const now = today();
  switch (btn.dataset.action) {
    case "rt-nombre": { // nombre largo en una línea; al tocarlo se ve completo y se abre su semana para corregir días
      if (!item) break;
      if (rtAbiertos.has(item.id)) rtAbiertos.delete(item.id); else rtAbiertos.add(item.id);
      renderRoutine();
      $(`#routine-body .rt-fila[data-id="${CSS.escape(item.id)}"] .rt-nombre`)?.focus({ preventScroll: true });
      break;
    }
    case "rt-toggle": case "rt-cell": case "rt-per-toggle": { // un toque marca o desmarca, hoy o un día que se olvidó
      const date = btn.dataset.date || now;
      if (!item || date > now) break;
      if (Routine.toggle(state.routine, item, date, Date.now())) {
        markRoutineJustChecked(`${item.id}|${date}`);
      }
      commitRoutine();
      renderRoutine();
      $(`#routine-body .rt-fila[data-id="${CSS.escape(item.id)}"] [data-date="${date}"]`)?.focus({ preventScroll: true });
      break;
    }
    case "rt-edit":
      if (!saveHabit()) break;
      state.routineEdit = !state.routineEdit;
      renderRoutine();
      window.scrollTo(0, 0);
      break;
    case "rt-add": openHabit(null); break;
    case "rt-item-edit": if (item) openHabit(item); break;
    case "rt-ejemplo": QuickCapture.open(btn.textContent); break;
    case "rt-save": if (saveHabit(true)) renderRoutine(); break;
    case "rt-cancel": closeHabit(); renderRoutine(); break;
    case "rt-delete": {
      if (!item) break;
      const before = clone(state.routine);
      Routine.removeItem(state.routine, item.id);
      closeHabit();
      commitRoutine();
      renderRoutine();
      showUndo("Hábito borrado", () => {
        state.routine = before;
        commitRoutine();
        renderRoutine();
      });
      break;
    }
    case "rt-up": case "rt-down": {
      const action = btn.dataset.action;
      if (!item || !Routine.moveItem(state.routine, item.id, action === "rt-up" ? -1 : 1)) break;
      commitRoutine();
      renderRoutine();
      const botones = $$(`#routine-body li[data-id="${CSS.escape(item.id)}"] .flecha:not(:disabled)`);
      (botones.find((b) => b.dataset.action === action) || botones[0])?.focus({ preventScroll: true });
      break;
    }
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
const WORK_EXT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>`;
const WK_TOPE = 14; // días que muestra la cinta
const WK_PASOS = ["review", "applied", "replied"];
const WK_SIGUE = { review: ["applied", "Ya apliqué"], applied: ["replied", "Me respondieron"] };
const wkCorre = (o) => !!o.closes && (o.status === "review" || o.status === "applied"); // si ya respondieron, el cierre no importa
const wkFecha = (iso, opts) => Routine.parseDate(iso).toLocaleDateString("es", opts).replace(".", "");
const wkDias = (o, now) => Work.daysLeft(o.closes, now);

function wkCierre(o, now, prox) {
  if (!wkCorre(o) || o === prox) return "";
  const n = wkDias(o, now), largo = wkFecha(o.closes, { day: "numeric", month: "long" });
  if (n < 0) return `<span class="etiqueta wk-close late">Cerró ${n === -1 ? "ayer" : `el ${wkFecha(o.closes, { day: "numeric", month: "short" })}`}</span>`;
  return `<small class="wk-close">${n === 0 ? "Cierra hoy" : n === 1 ? "Cierra mañana" : `Cierra el ${n < WK_TOPE ? `${wkFecha(o.closes, { weekday: "long" })} ${wkFecha(o.closes, { day: "numeric" })}` : largo}`}</small>`;
}
const wkNombre = (o, now, prox) => `<button type="button" class="nombre" data-action="wk-edit"><strong class="wk-title">${esc(o.title)}</strong>${wkCierre(o, now, prox)}</button>`;
const wkEnlace = (o) => (o.url ? `<a class="wk-link" href="${esc(o.url)}" target="_blank" rel="noopener noreferrer" aria-label="Abrir oferta: ${esc(o.title)}">${WORK_EXT_ICON}</a>` : "");
function wkOrigen(o) {
  const t = [o.source, o.note ? o.note.replace(/\s*\n+\s*/g, " · ") : ""].filter(Boolean).join(" · ");
  return t ? `<p class="wk-src">${esc(t)}</p>` : "";
}
const wkLi = (o, cls, dentro) => `<li class="wk-card s-${o.status} ${cls}" data-id="${esc(o.id)}">${dentro}</li>`;
/* La que cierra primero enseña los tres pasos; las demás, una línea con hasta dónde van */
const wkVia = (o) => `<div class="via" role="group" aria-label="Estado de ${esc(o.title)}">${WK_PASOS.map((s, i) => `<button type="button" data-action="wk-paso" data-status="${s}" aria-pressed="${s === o.status}"${i <= WK_PASOS.indexOf(o.status) ? ' class="va"' : ""}>${Work.STATUS_LABEL[s]}</button>`).join("")}</div>`;
const wkAvance = (o) => `<button type="button" class="avance" data-action="wk-edit" aria-label="${esc(o.title)}: ${Work.STATUS_LABEL[o.status].toLowerCase()}. Cambiar">${Work.STATUS_LABEL[o.status]}<i style="--v:${WK_PASOS.indexOf(o.status) + 1}"></i></button>`;

/* De hoy a catorce días: lo que falta se ve, no se calcula */
function wkCinta(rows, prox, now) {
  if (!prox) return "";
  const cierran = rows.filter(wkCorre).map((o) => wkDias(o, now));
  return `<div class="cinta" style="--n:${wkDias(prox, now)}" role="img" aria-label="${esc(prox.title)} cierra el ${wkFecha(prox.closes, { weekday: "long", day: "numeric" })}"><i></i>${Array.from({ length: WK_TOPE + 1 }, (_, i) => Routine.addDays(now, i)).map((f, i) => `<span${i === 0 ? " data-hoy" : ""}${cierran.includes(i) ? " data-cierra" : ""}><b>${Number(f.slice(8))}</b><small>${i === 0 ? "hoy" : wkFecha(f, { weekday: "short" })}</small></span>`).join("")}</div>`;
}

function wkCuentas(month, t, conSuma, pc) {
  const cur = today().slice(0, 7), nombre = wkMes(month), split = Work.TYPES.filter((k) => t.byType[k] > 0);
  const suma = t.count && conSuma ? `<strong class="suma" id="inc-total">${Work.money(t.total)}</strong>` : "";
  const tipos = split.length > 1 ? `<small class="tipos" id="inc-split">${split.map((k) => `${Work.TYPE_LABEL[k]} ${Work.money(t.byType[k])}`).join(", ")}</small>` : "";
  const filas = Work.incomes(state.work, month).sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
  return `<section class="cuentas" aria-label="Ingresos">
    <header><div class="paseo"><button type="button" data-action="inc-prev" aria-label="Mes anterior">${RT_ICONS.prev}</button><h2 id="inc-month" aria-live="polite">${nombre}</h2><button type="button" data-action="inc-next" aria-label="Mes siguiente" ${month >= cur ? "disabled" : ""}>${RT_ICONS.next}</button></div>${pc ? rtBoton("inc-add", "Añadir ingreso") : suma}</header>
    <ul class="libro">${filas.map((r) => `<li><button type="button" class="inc-row" data-action="inc-edit" data-id="${esc(r.id)}" aria-label="${esc(`${r.client}, ${wkFecha(r.date, { day: "numeric", month: "long" })}, ${Work.TYPE_LABEL[r.type]}, ${Work.money(r.amount)}. Editar`)}"><span>${Number(r.date.slice(8))}</span><span class="inc-client">${esc(r.client)}</span><span class="inc-amount">${Work.money(r.amount).slice(2)}</span></button></li>`).join("") || `<li class="nada">No hay ingresos en ${nombre.toLowerCase()}</li>`}</ul>
    ${pc && suma ? `<p class="gran-suma">${suma}${tipos}</p>` : tipos}</section>`;
}
const wkMes = (month) => { const [mes, y] = Work.monthLabel(month).split(" "); return y === today().slice(0, 4) ? mes : `${mes} de ${y}`; };

function renderWork() {
  if (state.tab !== "work") return;
  const now = today(), pc = PC.matches, todas = Work.opps(state.work, { all: true }), rows = todas.filter((o) => o.status !== "discarded"), fuera = todas.filter((o) => o.status === "discarded");
  const prox = rows.find((o) => wkCorre(o) && wkDias(o, now) >= 0 && wkDias(o, now) <= WK_TOPE), n = prox && wkDias(prox, now);
  const month = state.incMonth || now.slice(0, 7), t = Work.monthTotal(state.work, month), mes = wkMes(month).toLowerCase();
  const [a, b] = prox ? (n ? [cuantas(n, "día", "días"), "para el próximo cierre"] : ["Cierra hoy", prox.title])
    : rows.length ? [cuantas(rows.length, "oportunidad", "oportunidades"), "sin cierre cercano"]
    : t.count ? [Work.money(t.total), `en ${mes}`] : ["Sin ofertas", `ni ingresos ${state.incMonth ? `en ${mes}` : "este mes"}`];
  $("#page-title").textContent = a;
  $("#page-sub").textContent = b;

  const ofertas = !rows.length ? `<div class="para-empezar"><p>Pega el enlace o toca un ejemplo</p>${["oferta corrector cierra el 5 de enero", "vacante de traductor", "cobré 50 mil a Ana"].map((x) => `<button type="button" data-action="ejemplo">${x}</button>`).join("")}</div>`
    : pc ? `<div class="columnas">${WK_PASOS.map((s) => `<section data-status="${s}" aria-label="${Work.STATUS_LABEL[s]}"><header><h2>${Work.STATUS_LABEL[s]}</h2>${s === "review" ? rtBoton("wk-add", "Añadir") : ""}</header><ul>${rows.filter((o) => o.status === s).map((o) => wkLi(o, "", `${wkNombre(o, now, prox)}${wkOrigen(o)}<div class="pasar">${WK_SIGUE[s] ? `<button type="button" class="accion" data-action="wk-paso" data-status="${WK_SIGUE[s][0]}">${WK_SIGUE[s][1]}</button>` : ""}${wkEnlace(o)}</div>`)).join("")}</ul></section>`).join("")}</div>`
    : `<ul class="ofertas">${rows.map((o) => (o === (prox || rows[0]) ? wkLi(o, "proxima", `<div class="cabeza">${wkNombre(o, now, prox)}${wkEnlace(o)}</div>${wkOrigen(o)}${wkVia(o)}`) : wkLi(o, "otra", `${wkNombre(o, now, prox)}${wkEnlace(o)}${wkAvance(o)}`))).join("")}</ul>`;
  const descartadas = fuera.length ? `<div class="descartadas"><button type="button" class="accion quieta" data-action="wk-toggle-disc" aria-expanded="${state.workAll}">${state.workAll ? "Ocultar" : "Ver"} descartadas (${fuera.length})</button>${state.workAll ? `<ul>${fuera.map((o) => wkLi(o, "", `${wkNombre(o, now)}<button type="button" class="accion" data-action="wk-paso" data-status="review">Recuperar</button>`)).join("")}</ul>` : ""}</div>` : "";
  $("#work-body").innerHTML = `<div class="trabajo${rows.length ? "" : " sin-ofertas"}"><div class="arriba">${wkCinta(rows, prox, now)}${ofertas}${descartadas}</div>${wkCuentas(month, t, rows.length > 0, pc)}${pc ? "" : `<div class="zona cierre">${rtBoton("wk-add", "Añadir oportunidad")}${rtBoton("inc-add", "Añadir ingreso")}</div>`}</div>`;
}
PC.addEventListener("change", () => renderWork());

function wkPonEstado(id, status) {
  const o = state.work.find((r) => r.id === id), antes = o && o.status;
  const pon = (s) => { if (Work.setStatus(state.work, id, s)) { commitRoutine(); renderWork(); } };
  if (!o || antes === status) return;
  pon(status);
  showUndo(Work.STATUS_LABEL[status], () => pon(antes));
}

/* Ficha: lo que ya existe se guarda al cambiarlo; lo nuevo, con «Guardar» */
const wkPar = (n, dentro) => `<div class="par"><h3>${n}</h3>${dentro}</div>`;
const wkElegir = (id, label, attr, ops, v) => `<div class="niveles seg" id="${id}" role="radiogroup" aria-label="${label}">${ops.map(([k, x]) => `<button type="button" role="radio" data-${attr}="${k}" aria-checked="${k === v}" class="${k === v ? "active" : ""}"><span>${x}</span></button>`).join("")}</div>`;
function renderWorkSheet() {
  const d = workDraft, oferta = d.kind === "opp", campo = (id, extra, v) => `<input id="${id}" class="campo" autocomplete="off" ${extra} value="${esc(v || "")}">`;
  $("#work-sheet .sheet").setAttribute("aria-label", `${d.id ? "Editar" : oferta ? "Nueva" : "Nuevo"} ${oferta ? "oportunidad" : "ingreso"}`);
  $("#work-sheet-head").innerHTML = oferta ? campo("wk-title", `maxlength="${Work.MAX_TITLE}" placeholder="Trabajo u oferta" aria-label="Trabajo u oferta"`, d.title) : campo("inc-client", `maxlength="${Work.MAX_CLIENT}" placeholder="Cliente" aria-label="Cliente"`, d.client);
  $("#work-sheet-body").innerHTML = `${oferta
    ? wkPar("Estado", wkElegir("wk-state", "Estado", "status", Work.STATUSES.map((s) => [s, Work.STATUS_LABEL[s]]), d.status))
      + wkPar("Cierra el", campo("wk-closes", 'type="date" aria-label="Cierra el"', d.closes))
      + wkPar("Enlace", `<div class="con-enlace">${campo("wk-url", `type="url" inputmode="url" maxlength="${Work.MAX_URL}" placeholder="https://" aria-label="Enlace"`, d.url)}${d.id ? wkEnlace(d) : ""}</div>`)
      + wkPar("Origen", campo("wk-source", `maxlength="${Work.MAX_SOURCE || 60}" placeholder="Dónde la viste" aria-label="Origen"`, d.source))
      + wkPar("Nota", `<textarea id="wk-note" class="campo" rows="2" maxlength="${Work.MAX_NOTE}" placeholder="Pago, requisitos, a quién escribir" aria-label="Nota">${esc(d.note || "")}</textarea>`)
    : wkPar("Monto", campo("inc-amount", 'inputmode="numeric" placeholder="150.000" aria-label="Monto en pesos"', d.amount ? Work.money(d.amount).slice(2) : ""))
      + wkPar("Fecha", campo("inc-date", 'type="date" aria-label="Fecha del pago"', d.date))
      + wkPar("Tipo", wkElegir("inc-type", "Tipo", "type", Work.TYPES.map((k) => [k, Work.TYPE_LABEL[k]]), d.type))}
    <p id="wk-error" class="rem-error" role="alert"></p>
    <footer>${d.id ? rtBoton("wk-delete", oferta ? "Eliminar oportunidad" : "Eliminar ingreso", "quieta") : rtBoton("wk-save", "Guardar")}</footer>`;
}
function openWorkDraft(rec, nuevo) {
  if (workDraft) closeWorkSheet();
  workDraft = rec ? { ...rec } : nuevo;
  renderWorkSheet();
  openSheet("#work-sheet");
  if (!rec) $("#work-sheet-head input").focus();
}
const openWorkSheet = (opp) => openWorkDraft(opp, { id: null, kind: "opp", title: "", url: "", closes: "", status: "review", note: "", source: "" });
function openIncomeSheet(rec) {
  const month = state.incMonth || today().slice(0, 7);
  openWorkDraft(rec, { id: null, kind: "income", client: "", amount: 0, date: state.incMonth ? month + "-01" : today(), type: "claude" });
}
/* Lee la ficha: [datos, error] */
function readWorkSheet() {
  const d = workDraft, v = (id) => $(id).value;
  if (d.kind === "income") {
    const data = { client: v("#inc-client"), amount: v("#inc-amount"), date: v("#inc-date"), type: d.type };
    return [data, !data.client.trim() ? "Escribe el nombre del cliente." : !(Work.parseAmount(data.amount) > 0) ? "Escribe el monto en pesos, sin centavos (por ejemplo 150.000)." : !Work.isDate(data.date) ? "Elige la fecha del pago." : ""];
  }
  const data = { title: v("#wk-title"), url: v("#wk-url").trim(), closes: v("#wk-closes"), status: d.status, note: v("#wk-note"), source: v("#wk-source") };
  return [data, !data.title.trim() ? "Escribe el nombre del trabajo u oferta." : data.url && !Work.cleanUrl(data.url) ? "El enlace debe empezar con https:// o http:// y no llevar espacios." : ""];
}
function saveWorkSheet(pintar = true) {
  const d = workDraft, [data, error] = readWorkSheet();
  $("#wk-error").textContent = error;
  if (error) return false;
  if (d.id) Work.update(state.work, d.id, data);
  else if (d.kind === "income") Work.addIncome(state.work, data, Date.now(), uid());
  else Work.add(state.work, data, Date.now(), uid());
  if (d.kind === "income") state.incMonth = data.date.slice(0, 7) === today().slice(0, 7) ? null : data.date.slice(0, 7); // guardar lleva al mes del ingreso
  commitRoutine();
  if (pintar) renderWork();
  return true;
}
function closeWorkSheet() {
  if (workDraft?.id) saveWorkSheet(); // lo escrito no se pierde; si algo no vale, queda como estaba
  workDraft = null;
  closeSheet("#work-sheet");
}
$("#work-sheet-close").addEventListener("click", () => closeWorkSheet());
$("#work-sheet").addEventListener("change", () => {
  const id = workDraft?.id;
  if (!id || !saveWorkSheet(false)) return;
  alSoltar(() => {
    renderWork();
    const o = state.work.find((r) => r.id === id);
    if (workDraft?.id !== id || !o || o.kind !== "opp") return;
    $("#work-sheet .wk-link")?.remove(); // el enlace para abrir sigue al campo
    $("#work-sheet .con-enlace").insertAdjacentHTML("beforeend", wkEnlace(o));
  });
});
$("#work-sheet").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("input")) { e.preventDefault(); if (workDraft?.id) e.target.blur(); else $("#work-sheet [data-action=wk-save]").click(); } });
$("#work-sheet").addEventListener("click", (e) => {
  if (e.target === $("#work-sheet")) return closeWorkSheet();
  const d = workDraft, op = e.target.closest("[data-status], [data-type]"), act = e.target.closest("[data-action]");
  if (!d) return;
  if (op) {
    if (op.dataset.status) d.status = op.dataset.status; else d.type = op.dataset.type;
    op.parentElement.querySelectorAll("button").forEach((b) => { b.classList.toggle("active", b === op); b.setAttribute("aria-checked", String(b === op)); });
    if (d.id) saveWorkSheet();
  } else if (act?.dataset.action === "wk-save") {
    if (saveWorkSheet()) closeWorkSheet();
  } else if (act?.dataset.action === "wk-delete") {
    const before = clone(state.work);
    Work.remove(state.work, d.id);
    workDraft = null;
    closeWorkSheet();
    commitRoutine();
    renderWork();
    showUndo(d.kind === "opp" ? "Oportunidad eliminada" : "Ingreso eliminado", () => { state.work = before; commitRoutine(); renderWork(); });
  }
});

$("#work-body").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const id = btn.closest("[data-id]")?.dataset.id, rec = id && state.work.find((r) => r.id === id);
  switch (btn.dataset.action) {
    case "ejemplo": QuickCapture.open(btn.textContent); break;
    case "wk-add": openWorkSheet(null); break;
    case "inc-add": openIncomeSheet(null); break;
    case "wk-edit": if (rec) openWorkSheet(rec); break;
    case "inc-edit": if (rec) openIncomeSheet(rec); break;
    case "wk-paso": {
      const status = btn.dataset.status;
      wkPonEstado(id, status);
      $(`#work-body [data-id="${CSS.escape(id)}"] .via [data-status="${status}"]`)?.focus({ preventScroll: true });
      break;
    }
    case "wk-toggle-disc": state.workAll = !state.workAll; renderWork(); $("#work-body [data-action=wk-toggle-disc]")?.focus({ preventScroll: true }); break;
    case "inc-prev": case "inc-next": {
      const next = Work.shiftMonth(state.incMonth || today().slice(0, 7), btn.dataset.action === "inc-prev" ? -1 : 1);
      state.incMonth = next >= today().slice(0, 7) ? null : next;
      renderWork();
      $(`#work-body [data-action=${btn.dataset.action}]:not(:disabled)`)?.focus({ preventScroll: true });
      break;
    }
  }
});

/* ---------- Instalación y modo sin conexión ---------- */
if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
}

/* ---------- Inicio ---------- */
if (!TITLES[state.tab]) state.tab = "tasks";
// Un borrador nuevo sin guardar no sobrevive a una recarga
state.books = state.books.filter((b) => !b.isNew);
initTheme();
applyTheme();
if (!state.settings.homeIntro) {
  state.settings.homeIntro = 1;
  if (localStorage.getItem(KEYS.tab) && (state.tasks.length || state.routine.length || state.work.length)) state.tab = "home";
}
showTab(seccionesOcultas().includes(state.tab) ? primeraVisible() : state.tab);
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

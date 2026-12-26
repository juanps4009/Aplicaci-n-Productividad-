"use strict";
/* Inicio: ¿qué toca hoy? Arriba se lee (día, cuántas y una frase de lo que vas leyendo); abajo se toca:
   la semana, las tareas del día elegido y la rutina. En el computador la semana es una banda con los nombres.
   Usa el estado y las funciones de app.js (se carga después). */

const HOME_ICON = {
  tasks: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  routine: '<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>',
  work: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18"/>',
  money: '<rect x="3" y="6" width="18" height="14" rx="3"/><path d="M3 10h18M16 15h2"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  idea: '<path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
};
const homeSvg = (name, sw = 2) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${HOME_ICON[name]}</svg>`;

const homeKeep = new Set(); // tareas marcadas desde el Inicio: siguen a la vista hasta salir de la pestaña
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;


const homeDays = () => Routine.weekDates(Routine.weekKey(today()));
let homeDay = "";            // día elegido en la semana (vacío = hoy)
const homeDate = (f) => new Date(f + "T00:00:00");
const homeShort = (f) => homeDate(f).toLocaleDateString("es", { weekday: "short" }).replace(".", "");
function formatHomeDate(f) { return `${capital(homeDate(f).toLocaleDateString("es", { weekday: "long" }))} ${homeDate(f).getDate()}`; }

/* Tareas de un día. Hoy incluye las vencidas; las recién marcadas siguen a la vista hasta salir de Inicio */
function dayTasks(f) {
  const now = today(), toca = (t) => t.due && (f === now ? t.due <= now : t.due === f);
  return sortTasks(state.tasks.filter((t) => toca(t) && (!t.done || homeKeep.has(t.id))));
}
const dueThatDay = (f) => state.tasks.filter((t) => !t.done && t.due === f).sort((a, b) => PRIO_RANK[a.priority] - PRIO_RANK[b.priority]);
const homeHabits = (f) => Routine.today(state.routine, f).daily;

/* Lo que estás leyendo: su última cita y tu último resumen de capítulo */
function homeReading() {
  const b = Reading.current(state.books.filter((x) => !x.isNew));
  if (!b) return null;
  const notas = libroNotas(b), r = Reading.info(b), u = Reading.chapters(notas).list.filter((c) => c.text).pop();
  // para la frase corta: el primer renglón de verdad del resumen (no el título del capítulo, una regla ni un rótulo corto)
  const linea = u && u.lines.filter((l) => !/^h\d$/.test(notas[l.i].type || "")).map((l) => String(notas[l.i].text || "").slice(l.skip).trim()).find((t) => t.length >= 25);
  return { cita: Reading.quote(b), ultimo: u && { n: u.n, text: u.text.replace(/\s*\n\s*/g, " "), linea: linea || "" }, pie: `${b.title || "Sin título"}, capítulo ${r.chapter}${r.chapters ? ` de ${r.chapters}` : ""}` };
}
const homePhrase = (r) => `<button type="button" class="frase" data-go="books" data-largo="${r.cita.length <= 80 ? "corta" : r.cita.length <= 140 ? "media" : "larga"}"><q>${esc(r.cita)}</q><small>${esc(r.pie)}</small></button>`;
/* En el celular: una sola frase corta (la cita o el comienzo de tu último resumen); al tocarla abre el libro */
const primeraFrase = (t) => { const m = /^(.{20,160}?[.!?…])(\s|$)/.exec(t); return (m ? m[1] : t.length > 160 ? t.slice(0, 157).trimEnd() + "…" : t).trim(); };
function homeCorta(r) {
  const texto = r && (r.cita || (r.ultimo && primeraFrase(r.ultimo.linea || r.ultimo.text)));
  if (!texto) return homeNext();
  return `<button type="button" class="frase corta${r.cita ? "" : " de-resumen"}" data-go="books"><span>${esc(texto)}</span><small>${esc(r.pie)}</small></button>`;
}
const homeLast = (r) => (r && r.ultimo ? `<div class="ultimo"><p>${esc(r.ultimo.text)}</p><small>Tu resumen del capítulo ${r.ultimo.n}</small></div>` : "");
function homeNext() { // sin citas: ese sitio lo ocupa lo que viene
  const now = today(), l = sortTasks(state.tasks.filter((t) => !t.done && t.due > now)).slice(0, 2);
  return `<div class="proximas">${l.map((t) => `<p><span>${capital(dueLabel(t.due))}</span>${esc(t.text)}</p>`).join("")}<button type="button" class="accion" data-go="books">Escribir un resumen</button></div>`;
}

const homeBar = (f) => { const l = homeHabits(f), n = l.filter((x) => x.done).length; return `<i class="barra-dia" style="--v:${l.length ? n / l.length : 0}"></i>`; };
const homeHabitsHTML = (f) => { const l = homeHabits(f); return l.length ? `<div class="pastillas" role="group" aria-label="Rutina">${l.map(({ item, done }) => `<button type="button" class="pastilla" data-action="home-habit" data-id="${esc(item.id)}" data-date="${f}" role="checkbox" aria-checked="${done}"><i></i><span>${esc(item.text)}</span></button>`).join("")}</div>` : ""; };

function homeTaskHTML(t) {
  const prio = PRIORITIES.find((p) => p.key === t.priority);
  return `
    <li class="home-task ${t.done ? "done" : ""}" data-id="${esc(t.id)}" data-prio="${esc(t.priority || "")}">
      <button type="button" class="home-chk-btn" data-action="home-toggle" role="checkbox" aria-checked="${!!t.done}" aria-label="${esc(t.text)}">
        <span class="chk">${homeSvg("check", 3)}</span>
      </button>
      <button type="button" class="home-task-title" data-action="home-open">${RT.toHTML(t.text, t.marks)}</button>
      ${taskDato(t, false)}
      <span class="dot" ${prio ? `role="img" aria-label="Prioridad ${esc(prio.label.toLowerCase())}"` : 'aria-hidden="true"'}></span>
    </li>`;
}

function renderHome() {
  const el = $("#tab-home");
  if (!el || state.tab !== "home") return;
  const now = today(), days = homeDays(), pc = PC.matches;
  const f = !pc && days.includes(homeDay) ? homeDay : now;
  const list = dayTasks(f), left = list.filter((t) => !t.done).length, habits = homeHabits(f), hechos = habits.filter((x) => x.done).length;
  $("#page-title").textContent = formatHomeDate(f);
  $("#page-sub").textContent = f < now ? (habits.length ? `Rutina ${hechos} de ${habits.length}` : "Sin rutina ese día")
    : left ? (f === now ? `${left} para hoy` : plural(left, "tarea", "tareas")) : list.length ? "Todo listo" : f === now ? "Nada para hoy" : "Sin tareas";

  const r = homeReading(), tope = pc ? 4 : 5, resto = list.length - tope;
  const frase = r && r.cita ? homePhrase(r) : homeNext();
  const tareas = list.length ? `<ul class="home-focus">${list.slice(0, tope).map(homeTaskHTML).join("")}${resto > 0 ? `<li><button type="button" class="accion" data-go="tasks">${resto} más para hoy</button></li>` : ""}</ul>` : "";
  const semana = `<div class="semana" role="group" aria-label="Días de la semana">${days.map((d) => {
    const n = dueThatDay(d).length, luego = d > now, h = homeHabits(d);
    return `<button type="button" class="dia-sem" data-action="home-day" data-date="${d}" aria-pressed="${d === f}" aria-label="${formatHomeDate(d)}, ${luego ? plural(n, "tarea", "tareas") : `rutina ${h.filter((x) => x.done).length} de ${h.length}`}">${luego ? `<b${n ? "" : ' class="nada"'}>${n || ""}</b>` : homeBar(d)}<span>${homeShort(d)}</span></button>`;
  }).join("")}</div>`;
  const banda = () => `<div class="home-banda" aria-label="Tu semana">${days.map((d) => {
    const l = dueThatDay(d), m = l.slice(0, l.length > 4 ? 3 : 4), h = homeHabits(d);
    const dentro = d === now ? homeHabitsHTML(d) || "<small>Sin rutina</small>" : d < now ? `${homeBar(d)}<small>${h.length ? `${h.filter((x) => x.done).length} de ${h.length}` : ""}</small>`
      : l.length ? `<ul style="--lineas:${l.length === 1 ? 5 : l.length === 2 ? 2 : 1}">${m.map((t) => `<li><button type="button" data-action="home-open" data-id="${esc(t.id)}" title="${esc(t.text)}">${esc(t.text)}</button></li>`).join("")}${l.length > m.length ? `<li><button type="button" class="accion" data-go="tasks">${l.length - m.length} más</button></li>` : ""}</ul>` : "<small>Libre</small>";
    return `<div class="col"${d === now ? " data-hoy" : ""}><b>${homeShort(d)} ${homeDate(d).getDate()}</b>${dentro}</div>`;
  }).join("")}</div>`;

  const cls = ["home", !left && "libre", list.length && list.length < 3 && "pocas", list.length > 3 && "muchas"].filter(Boolean).join(" ");
  el.innerHTML = pc
    ? `<div class="${cls}"><div class="home-hoy">${tareas || homeLast(r)}</div><div class="home-lado">${frase}</div>${banda()}</div>`
    : `<div class="${cls}"><div class="leer">${homeCorta(r)}</div>${semana}${tareas}${f > now ? "" : homeHabitsHTML(f)}</div>`;
}
PC.addEventListener("change", () => renderHome());

/* El avance vive en Inicio; en Pendientes se mantiene vacío sin romper referencias */
function renderTaskProgress() {
  const box = $("#task-progress");
  if (!box) return;
  box.innerHTML = "";
  box.className = "";
}

$("#tab-home").addEventListener("click", (e) => {
  const go = e.target.closest("[data-go]");
  if (go) {
    showTab(go.dataset.go);
    return;
  }
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  if (btn.dataset.action === "home-toggle") {
    const row = btn.closest("[data-id]");
    const id = btn.dataset.id || row?.dataset.id;
    const t = state.tasks.find((x) => x.id === id);
    if (!t) return;
    t.done = !t.done;
    homeKeep.add(t.id);
    commitTasks();
    renderTasks();
    renderHome();
  } else if (btn.dataset.action === "home-day") {
    homeDay = btn.dataset.date;
    renderHome();
    $(`#tab-home [data-date="${homeDay}"]`)?.focus({ preventScroll: true });
  } else if (btn.dataset.action === "home-open") {
    const t = state.tasks.find((x) => x.id === (btn.dataset.id || btn.closest("[data-id]")?.dataset.id));
    if (!t) return;
    if (PC.matches) { state.menuTask = t.id; showTab("tasks"); } else openFicha(t);
  } else if (btn.dataset.action === "home-habit") {
    const item = Routine.items(state.routine, "daily").find((x) => x.id === btn.dataset.id);
    if (item && Routine.toggle(state.routine, item, btn.dataset.date, Date.now())) {
      commitRoutine();
      renderHome();
      $(`#tab-home .pastilla[data-id="${CSS.escape(item.id)}"]`)?.focus({ preventScroll: true });
    }
  } else if (btn.dataset.action === "home-add") {
    openSheet("#home-add");
  }
});

$("#home-add").addEventListener("click", (e) => {
  if (e.target.id === "home-add") { closeSheet("#home-add"); return; }
  const b = e.target.closest("[data-add]");
  if (!b) return;
  closeSheet("#home-add");
  const kind = b.dataset.add;
  if (kind === "task") { showTab("tasks"); setTimeout(() => $("#task-input").focus(), 50); }
  if (kind === "routine") { showTab("routine"); openHabit(null); }
  if (kind === "work") { showTab("work"); openWorkSheet(null); }
  if (kind === "income") { showTab("work"); openIncomeSheet(null); }
  if (kind === "book") { showTab("books"); createNewBook(); }
});

$("#home-add .add-grid").innerHTML = [
  ["task", "t-tasks", "tasks", "Tarea"], ["routine", "t-routine", "routine", "Hábito"],
  ["work", "t-work", "work", "Oportunidad"], ["income", "t-work", "money", "Ingreso"], ["book", "t-books", "idea", "Resumen de libro"],
].map(([k, cls, ico, label]) => `<button class="${cls}" data-add="${k}">${homeSvg(ico)}${label}</button>`).join("");

renderTaskProgress();
if (state.tab === "home") renderHome();

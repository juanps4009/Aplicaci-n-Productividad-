// Captura rápida y deslizar en el navegador: frases → Pendientes / Rutina / Trabajo, Deshacer, gestos, Ctrl+K
const { chromium } = require('playwright');
const assert = require('assert');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const p = await (await b.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await p.clock.install({ time: new Date('2026-10-29T14:00:00') }); // jueves
  await p.goto('http://localhost:8123/');
  const ok = (n) => console.log('OK', n);
  const tasks = () => p.evaluate(() => JSON.parse(localStorage.getItem('prod.tasks') || '[]'));
  const routine = () => p.evaluate(() => JSON.parse(localStorage.getItem('prod.routine') || '[]'));
  const capture = async (text) => { await p.click('#qc-fab'); await p.fill('#qc-input', text); };
  const undo = async () => { const u = p.locator('#undo-toast:not(.hidden) button, .qc-toast.show button').first(); await u.click(); };

  // ---- botón visible, hoja con ejemplos
  assert(await p.locator('#qc-fab').isVisible()); await p.click('#qc-fab');
  assert(await p.locator('#qc-sheet').isVisible()); assert.strictEqual(await p.locator('.qc-example').count(), 4);
  assert(await p.locator('#qc-save').isDisabled()); ok('botón Anotar y hoja con ejemplos');

  // ---- tarea con fecha, hora (aviso) y prioridad; resaltado
  await p.fill('#qc-input', 'mañana 9am llamar a Ana !!');
  assert.deepStrictEqual(await p.locator('.qc-quitar').allInnerTexts(), ['mañana', '9am']); assert.strictEqual(await p.locator('#qc-body .prio-chip[aria-checked=true]').innerText(), 'Alta'); // fecha, hora y prioridad: las tres se ven
  assert.strictEqual((await p.locator('.qc-preview').innerText()).replace(/\s*\n\s*/g, '|').replace(/\u00a0/g, ' '), 'Llamar a Ana|Va a Pendientes, mañana a las 9:00 AM');
  await p.keyboard.press('Enter'); await p.waitForTimeout(100);
  assert(await p.locator('#qc-sheet').isHidden());
  let t = (await tasks()).find((x) => x.text === 'Llamar a Ana');
  assert.deepStrictEqual([t.due, t.priority, t.reminders.length, t.reminders[0].kind, t.reminders[0].at], ['2026-10-30', 'high', 1, 'once', '2026-10-30T09:00']);
  assert((await p.locator('#task-groups').innerText()).includes('Llamar a Ana')); ok('tarea con fecha, aviso a las 9 y prioridad alta');
  await capture('en media hora apagar el horno !');
  assert.strictEqual(await p.locator('#qc-body .prio-chip[aria-checked=true]').innerText(), 'Media'); await p.click('#qc-save'); await p.waitForTimeout(100);
  t = (await tasks()).find((x) => x.text === 'Apagar el horno'); const faltan = await p.evaluate((at) => (new Date(at) - Date.now()) / 60000, t.reminders[0].at);
  assert(faltan > 29 && faltan <= 30, 'faltan ' + faltan + ' minutos'); assert.strictEqual(t.priority, 'medium'); ok('«en media hora» avisa 30 minutos después y «!» es media');

  // ---- deshacer la captura
  await capture('comprar pan'); await p.click('#qc-save');
  assert((await tasks()).some((x) => x.text === 'Comprar pan')); await undo();
  assert(!(await tasks()).some((x) => x.text === 'Comprar pan')); ok('Deshacer quita lo recién anotado');

  // ---- rutina y oferta: va a su pestaña
  await capture('cada lunes revisar ofertas en Workana'); assert((await p.locator('.qc-preview').innerText()).includes('Va a Rutina'.toUpperCase()) || (await p.locator('.qc-preview').innerText()).toLowerCase().includes('va a rutina'));
  await p.click('#qc-save'); await p.waitForTimeout(100);
  const it = (await routine()).find((r) => r.text === 'Revisar ofertas en Workana'); assert.deepStrictEqual([it.freq, it.days], ['daily', [1]]);
  assert.strictEqual(await p.evaluate(() => state.tab), 'routine'); ok('rutina «cada lunes» y salta a Rutina');
  await capture('oferta traductor remoto https://www.workana.com/job/x cierra el viernes'); await p.click('#qc-save'); await p.waitForTimeout(100);
  const o = (await routine()).find((r) => r.title === 'Traductor remoto'); assert.deepStrictEqual([o.kind, o.closes, o.url, o.status], ['opp', '2026-10-30', 'https://www.workana.com/job/x', 'review']);
  assert.strictEqual(await p.evaluate(() => state.tab), 'work'); assert(await p.locator('.wk-card', { hasText: 'Traductor remoto' }).isVisible()); ok('oferta con enlace y cierre, en Trabajo');

  // ---- ingreso: monto, tipo y cliente; abre Ingresos
  await capture('cobré $180.000 Tienda Luna presencial'); assert((await p.locator('.qc-preview').innerText()).includes('180.000'));
  await p.click('#qc-save'); await p.waitForTimeout(100);
  const m = (await routine()).find((r) => r.kind === 'income'); assert.deepStrictEqual([m.client, m.amount, m.type, m.date], ['Tienda Luna', 180000, 'presencial', '2026-10-29']);
  assert.strictEqual(await p.evaluate(() => state.tab), 'work'); assert.strictEqual(await p.locator('.inc-row .inc-amount').innerText(), '180.000'); assert((await p.locator('#work-body').innerText()).includes('Tienda Luna'));
  await capture('cobré a Ana'); await p.click('[data-qc=mover]'); await p.click('.qc-mover [data-v=income]'); assert((await p.locator('.qc-preview').innerText()).includes('Falta el monto')); await p.click('#qc-save'); assert(await p.locator('#qc-sheet').isVisible()); await p.keyboard.press('Escape');
  assert.strictEqual(await p.locator('.trabajo .cuentas').count(), 1); // ofertas e ingresos en la misma pantalla
  ok('ingreso con monto y tipo; sin monto no se guarda');

  // ---- cambiar destino a mano y quitar un chip
  await capture('mañana revisar Workana'); await p.click('[data-qc=mover]'); assert.deepStrictEqual(await p.locator('.qc-mover button').allInnerTexts(), ['Pendiente', 'Rutina', 'Oportunidad', 'Ingreso']); await p.click('.qc-mover [data-v=routine]');
  assert((await p.locator('.qc-preview').innerText()).includes('Va a Rutina')); await p.click('[data-qc=mover]'); assert.strictEqual(await p.locator('.qc-mover [aria-checked=true]').innerText(), 'Rutina');
  await p.click('.qc-mover [data-v=task]'); await p.click('[data-qc=unspan]');
  assert.strictEqual(await p.inputValue('#qc-input'), 'revisar Workana'); await p.keyboard.press('Escape'); assert(await p.locator('#qc-sheet').isHidden()); ok('cambiar destino, quitar chip, Escape cierra');

  // ---- la prioridad se cambia con un toque, sin perder el foco ni lo escrito; «recuérdame» se puede quitar
  await capture('regar las plantas recuérdame'); assert((await p.locator('.qc-preview').innerText()).replace(/\u00a0/g, ' ').includes('hoy a las 9:00 AM')); await p.click('.qc-quitar'); assert.strictEqual((await p.inputValue('#qc-input')).trim(), 'regar las plantas'); assert((await p.locator('.qc-preview').innerText()).includes('sin fecha'));
  await p.click('#qc-body [data-prio=low]'); assert.strictEqual(await p.evaluate(() => document.activeElement.id), 'qc-input'); await p.keyboard.press('End'); await p.keyboard.type(' hoy'); assert.strictEqual(await p.locator('#qc-body .prio-chip[aria-checked=true]').innerText(), 'Baja'); await p.click('#qc-save');
  t = (await tasks()).find((x) => x.text === 'Regar las plantas'); assert.deepStrictEqual([t.priority, t.due, t.reminders.length], ['low', '2026-10-29', 0]);
  const c1 = await p.locator('#undo-toast').boundingBox(), c2 = await p.locator('#qc-fab').boundingBox(); assert(c1.y >= c2.y && c1.y + c1.height <= c2.y + c2.height && c1.x > 100); await undo(); // Deshacer va al lado del campo, no encima
  await capture('otra'); assert.strictEqual(await p.locator('#qc-body .prio-chip[aria-checked=true]').innerText(), 'Media'); await p.keyboard.press('Escape'); ok('prioridad con un toque, quitar el aviso, Deshacer al lado del campo');

  // ---- texto con HTML no se interpreta
  await capture('<img src=x onerror=alert(1)> mañana'); assert.strictEqual(await p.locator('#qc-sheet img').count(), 0); await p.click('#qc-save');
  assert((await tasks()).some((x) => x.text === '<img src=x onerror=alert(1)>')); ok('texto con HTML se guarda como texto');

  // ---- deslizar en Pendientes
  await p.click('.nav-btn[data-tab=tasks]');
  const swipe = async (sel, dx) => {
    const box = await p.locator(sel).first().boundingBox(); const y = box.y + box.height / 2, x = box.x + box.width / 2;
    await p.mouse.move(x, y); await p.mouse.down(); for (let i = 1; i <= 8; i++) await p.mouse.move(x + dx * i / 8, y + 1); await p.mouse.up(); await p.waitForTimeout(350);
  };
  const row = (txt) => `#task-groups li.task-item:has-text("${txt}")`;
  await swipe(row('Llamar a Ana'), 260); t = (await tasks()).find((x) => x.text === 'Llamar a Ana'); assert.strictEqual(t.done, true); ok('deslizar a la derecha: hecha');
  await undo(); t = (await tasks()).find((x) => x.text === 'Llamar a Ana'); assert.strictEqual(t.done, false); ok('Deshacer devuelve la tarea');
  await swipe(row('Llamar a Ana'), -260); t = (await tasks()).find((x) => x.text === 'Llamar a Ana'); assert.strictEqual(t.due, '2026-10-30'); ok('deslizar a la izquierda: a mañana');
  await swipe(row('<img'), 40); t = (await tasks()).find((x) => x.text.startsWith('<img')); assert.strictEqual(t.done, false); ok('un deslizamiento corto no hace nada');
  assert.strictEqual(await p.locator('.qc-under').count(), 0);

  // ---- deslizar ofertas
  await p.click('.nav-btn[data-tab=work]');
  // Rutina: solo se desliza lo que toca hoy
  await p.evaluate(() => { const it = state.routine.find((r) => r.text === 'Revisar ofertas en Workana'); it.days = []; commitRoutine(); showTab('routine'); });
  await swipe('.pauta:has-text("Workana")', 260); assert.strictEqual(await p.locator('.pauta:has-text("Workana") .tecla.hoy').getAttribute('aria-checked'), 'true'); ok('hábito: deslizar a la derecha lo marca'); await p.evaluate(() => showTab('work'));
  await swipe('.wk-card:has-text("Traductor remoto")', 260);
  let o2 = (await routine()).find((r) => r.title === 'Traductor remoto'); assert.strictEqual(o2.status, 'applied');
  await swipe('.wk-card:has-text("Traductor remoto")', -260); o2 = (await routine()).find((r) => r.title === 'Traductor remoto'); assert.strictEqual(o2.status, 'discarded'); ok('ofertas: avanzar y descartar');

  // ---- teclado: Ctrl+K y «/»
  await p.keyboard.press('Control+k'); assert(await p.locator('#qc-sheet').isVisible()); await p.keyboard.press('Escape');
  await p.keyboard.press('/'); assert(await p.locator('#qc-sheet').isVisible()); await p.keyboard.press('Escape'); ok('Ctrl+K y / abren la captura');

  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); ok('nada se sale de la pantalla');
  assert.deepStrictEqual(errs, []); ok('sin errores en la consola');
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });

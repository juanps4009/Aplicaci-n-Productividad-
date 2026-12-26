// Pendientes en agenda: días al margen, ficha que se guarda sola y las cuatro formas de mostrar la prioridad
const { chromium } = require('playwright'); const assert = require('assert');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const ctx = await b.newContext({ viewport: { width: 384, height: 752 }, hasTouch: true, timezoneId: 'America/Bogota', locale: 'es-CO' });
  const p = await ctx.newPage(), errs = []; p.on('pageerror', (e) => errs.push(e.message));
  const ok = (n) => console.log('OK', n);
  await p.clock.install({ time: new Date('2026-12-23T10:00:00-05:00') });
  await p.addInitScript(() => { if (localStorage.getItem('prod.tasks')) return;
    const t = (id, text, priority, due, done) => ({ id, text, priority, due, done: !!done, createdAt: 1, reminders: [] });
    localStorage.setItem('prod.tasks', JSON.stringify([t('a', 'Alta vencida', 'high', '2026-12-22'), t('m', 'Media de hoy', 'medium', '2026-12-23'), t('b', 'Baja sin fecha', 'low', ''), t('h', 'Ya hecha', 'high', '', 1)])); });
  await p.goto('http://localhost:8123/'); await p.click('.nav-btn[data-tab=tasks]');
  const guardada = (id) => p.evaluate((id) => JSON.parse(localStorage.getItem('prod.tasks')).find((x) => x.id === id), id);

  assert.strictEqual(await p.innerText('#page-title'), '3 por hacer'); assert.strictEqual(await p.innerText('#page-sub'), '1 hoy, 1 vencida'); ok('titular con lo que falta');
  assert.deepStrictEqual(await p.locator('.jornada').evaluateAll((l) => l.map((x) => x.dataset.group)), ['2026-12-22', '2026-12-23', 'nodate']); assert.strictEqual(await p.locator('.jornada[data-hoy]').count(), 1); ok('un grupo por día, hoy marcado y sin fecha al final');
  assert.strictEqual(await p.locator('[data-id=a] .etiqueta').innerText(), 'Ayer'); assert.strictEqual(await p.locator('.etiqueta').count(), 2 - 1); ok('solo lo vencido lleva etiqueta');

  // prioridad
  const ver = (id) => p.evaluate((id) => { const li = document.querySelector(`.task-item[data-id=${id}]`), c = getComputedStyle(li.querySelector('input')), d = li.querySelector('.dot'), k = getComputedStyle(d), r = getComputedStyle(li, '::before');
    return { letra: +getComputedStyle(li.querySelector('.task-text')).fontWeight, grosor: parseFloat(c.borderTopWidth), color: c.borderTopColor, signo: k.display === 'none' ? '' : getComputedStyle(d, '::before').content.replace(/"|none/g, ''), punto: k.display === 'none' ? '' : k.backgroundColor === 'rgba(0, 0, 0, 0)' ? 'hueco' : 'lleno', borde: r.content === 'none' ? 0 : Math.round(parseFloat(r.height)) }; }, id);
  const poner = async (v) => { await p.click('#open-settings'); await p.click(`[data-setting=priorityStyle] [data-value=${v}]`); await p.click('#close-settings'); return Object.fromEntries(await Promise.all(['a', 'm', 'b'].map(async (x) => [x, await ver(x)]))); };
  for (const tema of ['claro', 'oscuro']) {
    let v = await poner('bold'); assert.deepStrictEqual([v.a.letra, v.m.letra, v.b.letra], [700, 700, 400]); assert(v.a.grosor > v.m.grosor && v.m.grosor === v.b.grosor); assert(v.a.color === v.m.color && v.m.color === v.b.color);
    v = await poner('signs'); assert.deepStrictEqual([v.a.signo, v.m.signo, v.b.signo], ['!!', '!', '']); assert(v.a.letra === 400 && v.a.grosor === v.b.grosor && v.a.color === v.b.color);
    v = await poner('dot'); assert.deepStrictEqual([v.a.punto, v.m.punto, v.b.punto], ['lleno', 'hueco', '']);
    v = await poner('border'); assert(v.a.borde > v.m.borde && v.m.borde > 0 && v.b.borde === 0); ok(`negrilla, signos, punto y borde en ${tema}`);
    await p.click('#open-settings'); await p.click(`#theme-switch [data-v=${tema === 'claro'}]`); await p.click('#close-settings');
  }
  await p.reload(); assert.strictEqual(await p.evaluate(() => document.body.dataset.prioridad), 'border'); await poner('bold'); await p.click('.nav-btn[data-tab=tasks]'); ok('la forma escogida se conserva');

  // un solo estilo: quien tenía guardado «Vivo» ve lo mismo que los demás
  const azul = async () => { await p.click('.nav-btn[data-tab=routine]'); const c = await p.evaluate(() => [getComputedStyle(document.body).getPropertyValue('--accent'), getComputedStyle(document.querySelector('#page-title')).color].join()); await p.click('.nav-btn[data-tab=tasks]'); return c; };
  const antes = await azul(); await p.evaluate(() => localStorage.setItem('prod.settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('prod.settings')), estilo: 'vivo' }))); await p.reload();
  assert.strictEqual(await azul(), antes); assert.strictEqual(await p.locator('[data-setting=estilo]').count(), 0); ok('sin Vivo: no sale en Ajustes y un «Vivo» guardado no cambia nada');

  // Ajustes y Mensajes son pantallas: el menú sigue a mano y solo hay una a la vez
  const abierta = () => p.evaluate(() => ['settings', 'claude-sheet'].filter((id) => !document.getElementById(id).classList.contains('hidden')).join());
  await p.click('#open-settings'); assert(await p.isVisible('#qc-fab')); await p.click('#qc-fab'); await p.fill('#qc-input', 'Desde Ajustes'); await p.click('#qc-save'); assert.strictEqual(await abierta(), 'settings'); await p.click('#undo-btn');
  await p.click('.nav-btn[data-tab=routine]'); assert.strictEqual(await abierta(), ''); assert(await p.isVisible('#tab-routine')); await p.click('.nav-btn[data-tab=tasks]');
  await p.click('#open-claude'); assert.strictEqual(await abierta(), 'claude-sheet'); await p.goBack(); await p.waitForTimeout(200); assert.strictEqual(await abierta(), ''); assert(await p.isVisible('#tab-tasks'));
  await p.setViewportSize({ width: 1366, height: 768 }); await p.waitForSelector('.bottom-nav #open-settings'); await p.click('#open-settings'); await p.click('#open-claude'); assert.strictEqual(await abierta(), 'claude-sheet'); await p.click('#open-settings'); await p.waitForTimeout(100); assert.strictEqual(await abierta(), 'settings');
  await p.keyboard.press('Escape'); assert.strictEqual(await abierta(), ''); await p.setViewportSize({ width: 390, height: 800 }); await p.waitForSelector('.app-header #open-settings'); ok('Ajustes y Mensajes: una a la vez, se cierran con el menú, Atrás y Escape');

  // ficha
  await p.click('[data-id=b] .task-main'); await p.fill('#ficha-text', 'Baja con otro nombre'); await p.press('#ficha-text', 'Enter'); await p.waitForTimeout(100);
  assert.strictEqual((await guardada('b')).text, 'Baja con otro nombre'); ok('el título se guarda solo');
  await p.click('#ficha-prio [data-prio=high]'); assert.strictEqual((await guardada('b')).priority, 'high'); await p.click('#undo-btn'); assert.strictEqual((await guardada('b')).priority, 'low'); ok('prioridad con deshacer');
  await p.fill('#ficha-fecha', '2026-12-31'); assert.strictEqual((await guardada('b')).due, '2026-12-31'); assert.strictEqual(await p.innerText('#ficha-dia'), '31 dic'); ok('otra fecha');
  await p.click('#ficha-cerrar'); assert(!(await p.isVisible('#task-menu'))); await p.click('[data-id=b] .task-main'); await p.goBack(); await p.waitForTimeout(200); assert(!(await p.isVisible('#task-menu'))); ok('se cierra con ✕ y con Atrás');

  await p.click('#task-zone [data-value=priority]'); assert.deepStrictEqual(await p.locator('.jornada').evaluateAll((l) => l.map((x) => x.dataset.group)), ['high', 'medium', 'low']); await p.click('#task-zone [data-value=date]'); ok('ordenar por prioridad');
  await p.click('#ver-hechas'); assert(await p.isVisible('.hechas [data-id=h]')); await p.click('#ver-hechas'); assert(!(await p.locator('.hechas').count())); ok('ver y ocultar las hechas');

  // computador: la ficha va fija y se maneja con teclado
  await p.setViewportSize({ width: 1366, height: 768 }); await p.waitForTimeout(150); assert(await p.isVisible('#task-menu')); assert(!(await p.isVisible('#ficha-cerrar')));
  await p.focus('[data-id=m] .task-main'); await p.keyboard.press('Enter'); assert.strictEqual(await p.innerText('#ficha-text'), 'Media de hoy'); ok('en el computador la ficha sigue a la tarea elegida, también con Enter');
  await p.evaluate(() => document.activeElement.blur()); await p.keyboard.press('/'); assert(await p.isVisible('#qc-sheet')); await p.keyboard.press('Escape'); assert(!(await p.isVisible('#qc-sheet'))); ok('con la ficha fija, la tecla / abre Anotar');
  await p.click('#menu-delete'); assert.strictEqual(await guardada('m'), undefined); assert(await p.isVisible('#task-menu')); await p.click('#undo-btn'); assert.strictEqual((await guardada('m')).text, 'Media de hoy'); ok('eliminar pasa a la siguiente y se puede deshacer');
  await p.click('.nav-btn[data-tab=routine]'); assert(!(await p.isVisible('#task-menu'))); ok('la ficha solo sale en Pendientes');
  assert.deepStrictEqual(errs, []); await b.close(); console.log('agenda-e2e: todo OK');
})().catch((e) => { console.error('FALLO', e.message); process.exit(1); });

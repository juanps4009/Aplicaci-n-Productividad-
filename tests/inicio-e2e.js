// Inicio: lo de hoy, la semana que se toca, la rutina y la frase de lo que se lee
const { chromium } = require('playwright'); const assert = require('assert');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const ctx = await b.newContext({ viewport: { width: 384, height: 752 }, hasTouch: true, timezoneId: 'America/Bogota', locale: 'es-CO' });
  const p = await ctx.newPage(), errs = []; p.on('pageerror', (e) => errs.push(e.message));
  const ok = (n) => console.log('OK', n), leer = (k) => p.evaluate((k) => JSON.parse(localStorage.getItem(k)), k);
  await p.clock.install({ time: new Date('2026-12-23T10:00:00-05:00') });
  await p.addInitScript(() => { if (localStorage.getItem('prod.tasks')) return;
    const t = (id, text, priority, due) => ({ id, text, priority, due, done: false, createdAt: 1, reminders: [] }), pon = (k, v) => localStorage.setItem(k, JSON.stringify(v));
    pon('prod.tab', 'home'); pon('prod.tasks', [t('v', 'Vencida', 'high', '2026-12-22'), t('h', 'De hoy', 'medium', '2026-12-23'), t('j', 'Del jueves', 'low', '2026-12-24')]);
    pon('prod.routine', [{ id: 'i:c', kind: 'item', text: 'Caminar', freq: 'daily', days: [], order: 0, createdAt: 1 }, { id: 'i:s', kind: 'item', text: 'Semanal', freq: 'weekly', days: [], order: 1, createdAt: 1 }]);
    pon('prod.books', [{ id: 'l', title: 'Libro', template: 'free', reading: 'reading', chapter: 7, chapters: 20, createdAt: 1, doc: [{ id: '1', type: 'h1', text: 'Capítulo 6' }, { id: '2', type: 'p', text: 'Resumen seis' }, { id: '3', type: 'quote', text: '«Una cita <b>x</b>»' }] }]); });
  await p.goto('http://localhost:8123/');
  assert.strictEqual(await p.innerText('#page-title'), 'Miércoles 23'); assert.strictEqual(await p.innerText('#page-sub'), '2 para hoy'); ok('día y cuántas');
  assert.strictEqual(await p.innerText('.frase.corta span'), 'Una cita <b>x</b>'); assert.strictEqual(await p.innerText('.frase small'), 'Libro, capítulo 7 de 20'); assert(await p.$eval('.frase.corta span', (e) => e.getBoundingClientRect().height <= parseFloat(getComputedStyle(e).lineHeight) * 2 + 1)); ok('una frase corta de lo que se lee (dos líneas como máximo), como texto');
  await p.click('.home-task[data-id=h] .home-chk-btn'); assert.strictEqual((await leer('prod.tasks')).find((x) => x.id === 'h').done, true); assert(await p.isVisible('.home-task.done[data-id=h]')); assert.strictEqual(await p.innerText('#page-sub'), '1 para hoy'); ok('marcar deja la tarea a la vista');
  assert.strictEqual(await p.locator('.pastilla').count(), 1); await p.click('.pastilla'); assert.strictEqual(await p.getAttribute('.pastilla', 'aria-checked'), 'true'); assert((await leer('prod.routine')).some((r) => r.id === 'p:2026-12-23' && r.done['i:c'])); ok('la rutina diaria se marca aquí; la semanal no cuenta para hoy');
  await p.click('.dia-sem[data-date="2026-12-24"]'); assert.strictEqual(await p.innerText('#page-title'), 'Jueves 24'); assert.deepStrictEqual(await p.locator('.home-task').evaluateAll((l) => l.map((x) => x.dataset.id)), ['j']); assert.strictEqual(await p.locator('.pastilla').count(), 0); ok('otro día: sus tareas y sin marcar rutina por adelantado');
  await p.click('.dia-sem[data-date="2026-12-22"]'); await p.click('.pastilla'); assert((await leer('prod.routine')).some((r) => r.id === 'p:2026-12-22' && r.done['i:c'])); ok('un día pasado se puede corregir');
  await p.click('.home-task[data-id=v] .home-task-title'); assert(await p.isVisible('#ficha-text')); await p.click('#ficha-cerrar'); ok('tocar una tarea abre su ficha');
  await p.click('.frase'); assert.strictEqual(await p.innerText('#page-title'), 'Libro'); assert.strictEqual(await p.innerText('#page-sub'), 'Capítulo 7 de 20'); ok('la cita lleva al libro que lees');
  await p.evaluate(() => { Object.assign(state.books[0], { template: 'blocks', quotes: '', notes: 'Capítulo 5: cinco\nCapítulo 6: Resumen seis de las notas' }); commitBooks(); showTab('home'); }); assert.strictEqual(await p.innerText('.frase.corta span'), 'Resumen seis de las notas'); // sin cita: la frase corta sale de tu último resumen await p.setViewportSize({ width: 1366, height: 768 }); await p.evaluate(() => { state.books[0].quotes = 'Otra cita'; commitBooks(); renderHome(); }); assert.strictEqual(await p.innerText('.frase q'), 'Otra cita'); assert.strictEqual(await p.evaluate(() => homeReading().ultimo.text), 'Resumen seis de las notas'); ok('la cita y el último capítulo también salen de los resúmenes por bloques');
  await p.setViewportSize({ width: 1366, height: 768 }); await p.click('.nav-btn[data-tab=home]'); assert.strictEqual(await p.locator('.home-banda .col').count(), 7);
  await p.click('.home-banda li button[data-id=j]'); assert.strictEqual(await p.innerText('#ficha-text'), 'Del jueves'); ok('en el computador, la banda lleva a la tarea');
  assert.deepStrictEqual(errs, []); await b.close(); console.log('inicio-e2e: todo OK');
})().catch((e) => { console.error('FALLO', e.message); process.exit(1); });

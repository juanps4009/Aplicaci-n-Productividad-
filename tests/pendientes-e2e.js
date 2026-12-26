const { chromium } = require('playwright');
const assert = require('assert');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const ctx = await b.newContext({ viewport:{width:390,height:800}, hasTouch:true, timezoneId:'America/Bogota', locale:'es-CO' });
  const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(e.message)); p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
  await p.clock.install({ time: new Date('2026-10-05T10:00:00-05:00') });
  await p.goto('http://localhost:8123/');
  const ok = (n)=>console.log('OK', n);
  const addInline = async (t) => { await p.fill('#task-input', t); await p.click('#task-form button[type=submit]'); };
  const addMob = async (t) => { await p.click('#qc-fab'); await p.fill('#qc-input', t); await p.click('#qc-save'); };
  const task = (t) => p.locator(`.task-item:has-text("${t}")`);
  const due = (t) => p.evaluate((t) => JSON.parse(localStorage.getItem('prod.tasks')).find((x) => x.text === t)?.due, t);

  // celular (<1024 px): oculta formulario superior y deja solo + Anotar
  assert(!(await p.isVisible('#task-form')));
  assert(await p.isVisible('#qc-fab')); ok('celular oculta formulario superior y deja + Anotar');

  // fechas rápidas en computador (>=1024 px: conserva formulario compacto hasta escribir)
  await p.setViewportSize({ width: 1280, height: 800 });
  assert(!(await p.isVisible('#quick-due'))); ok('formulario compacto hasta tocarlo');
  await p.fill('#task-input', 'Pagar luz');
  assert(await p.isVisible('#quick-due')); ok('al escribir aparecen prioridad y fecha');
  await p.click('#quick-due [data-quick="1"]');
  assert.strictEqual(await p.inputValue('#task-due'), '2026-10-06'); ok('«Mañana» pone la fecha');
  assert(await p.locator('#quick-due [data-quick="1"]').evaluate((e) => e.classList.contains('active')));
  await p.click('#quick-due [data-quick="1"]');
  assert.strictEqual(await p.inputValue('#task-due'), ''); ok('tocar otra vez la quita');
  await p.click('#quick-due [data-quick="0"]'); await addInline('Pagar luz');
  // en el computador la ficha va al lado: cambiar el texto y tocar otra tarea guarda la primera y abre la segunda
  await addInline('Otra tarea');
  { const n = await p.locator('#task-groups .task-item').count(), fila = (i) => p.locator('#task-groups .task-item').nth(i); assert(n >= 2);
    const [idA, idB] = [await fila(0).getAttribute('data-id'), await fila(1).getAttribute('data-id')], q = (id) => p.locator(`#task-groups .task-item[data-id="${id}"]`);
    const abrir = (id) => q(id).locator('.task-text').click({ delay: 120 }), antes = await q(idA).locator('.task-text').innerText();
    await abrir(idA); await p.click('#ficha-text'); await p.keyboard.press('End'); await p.keyboard.type(' ya'); await abrir(idB);
    assert(await q(idB).evaluate((e) => e.classList.contains('elegida'))); assert.strictEqual(await q(idA).locator('.task-text').innerText(), antes + ' ya');
    await abrir(idA); await p.click('#ficha-text'); await p.keyboard.press('End'); for (let i = 0; i < 3; i++) await p.keyboard.press('Backspace'); await abrir(idB); assert.strictEqual(await q(idA).locator('.task-text').innerText(), antes);
    ok('en el computador, tocar otra tarea mientras escribes guarda y no pierde el toque'); }
  await p.evaluate(() => { state.tasks = state.tasks.filter((t) => t.text !== 'Otra tarea'); persistTasks(); });
  assert.strictEqual(await due('Pagar luz'), '2026-10-05'); ok('«Hoy» al crear');
  assert.strictEqual(await p.inputValue('#task-due'), '');
  assert(!(await p.locator('#quick-due .active').count())); ok('el campo queda limpio');

  // vuelta a celular para captura rápida, posponer, eliminar y borrar completadas
  await p.setViewportSize({ width: 390, height: 800 });

  // posponer con deshacer
  await task('Pagar luz').locator('[data-action=menu-task]').click();
  await p.click('#menu-postpone [data-postpone="1"]');
  assert.strictEqual(await due('Pagar luz'), '2026-10-06');
  assert.strictEqual(await p.innerText('#undo-msg'), 'Pasada a mañana'); ok('posponer a mañana');
  await p.click('#undo-btn');
  assert.strictEqual(await due('Pagar luz'), '2026-10-05'); assert(await p.locator('#undo-toast').isHidden()); ok('deshacer posponer');
  await task('Pagar luz').locator('[data-action=menu-task]').click(); await p.click('#menu-postpone [data-postpone="7"]');
  assert.strictEqual(await due('Pagar luz'), '2026-10-12'); ok('posponer una semana');
  await task('Pagar luz').locator('[data-action=menu-task]').click(); await p.click('#menu-postpone [data-postpone=""]');
  assert.strictEqual(await due('Pagar luz'), ''); assert.strictEqual(await p.innerText('#undo-msg'), 'Sin fecha'); ok('quitar fecha');
  await p.clock.runFor(6000); assert(await p.locator('#undo-toast').isHidden()); ok('el aviso se va solo');

  // eliminar con deshacer, en su sitio
  await addMob('Tres'); await addMob('Dos'); await addMob('Uno');
  const order = () => p.evaluate(() => JSON.parse(localStorage.getItem('prod.tasks')).map((x) => x.text).join(','));
  const start = await order();
  await task('Dos').locator('[data-action=menu-task]').click(); await p.click('#menu-delete');
  assert(!(await task('Dos').count())); assert.strictEqual(await p.innerText('#undo-msg'), 'Tarea eliminada');
  await p.click('#undo-btn');
  assert.strictEqual(await order(), start); ok('deshacer eliminar la deja en su sitio');

  // borrar completadas con deshacer
  await task('Uno').locator('input[type=checkbox]').click(); await task('Tres').locator('input[type=checkbox]').click();
  assert.strictEqual(await p.innerText('#ver-hechas'), '2 hechas'); await p.click('#ver-hechas'); await p.click('[data-action=clear-done]'); await p.click('#confirm-ok');
  assert.strictEqual(await order(), 'Dos,Pagar luz'); assert.strictEqual(await p.innerText('#undo-msg'), '2 tareas borradas');
  await p.click('#undo-btn');
  assert.strictEqual(await order(), start); ok('deshacer borrar completadas');
  assert.strictEqual(await task('Uno').locator('input[type=checkbox]').isChecked(), true);

  // notas: en el celular, su página; en el computador, dentro de la ficha
  const guardada = (t) => p.evaluate((t) => JSON.parse(localStorage.getItem('prod.tasks')).find((x) => x.text === t), t), texto = async (t) => ((await guardada(t)).doc || []).map((x) => x.text).join('|');
  await task('Uno').locator('input[type=checkbox]').click(); await task('Tres').locator('input[type=checkbox]').click();
  await task('Uno').locator('[data-action=menu-task]').click(); await p.click('#menu-notes'); assert(await p.isVisible('#notes-page #notes-editor')); assert.strictEqual(await p.innerText('#notes-title'), 'Uno');
  await p.keyboard.type('nota de uno'); await p.click('#notes-listo', { delay: 120 }); assert(await p.isHidden('#notes-page')); assert.strictEqual(await texto('Uno'), 'nota de uno'); assert(await task('Uno').locator('.has-notes').isVisible()); ok('celular: las notas en su página, con Listo');
  await p.setViewportSize({ width: 1280, height: 800 }); await p.waitForSelector('#ficha-notas #notes-editor'); const marca = (await guardada('Uno')).updatedAt;
  await task('Uno').locator('.task-main').click(); assert.strictEqual(await p.innerText('#notes-editor'), 'nota de uno'); await task('Dos').locator('.task-main').click(); assert.strictEqual((await p.innerText('#notes-editor')).trim(), ''); assert.strictEqual((await guardada('Uno')).updatedAt, marca); ok('mirar las notas no cuenta como cambiarlas');
  await p.click('#notes-editor'); await p.keyboard.type('nota de dos'); await task('Tres').locator('.task-main').click({ delay: 400 }); assert.strictEqual(await p.innerText('#ficha-text'), 'Tres'); assert.strictEqual((await p.innerText('#notes-editor')).trim(), ''); assert.strictEqual(await texto('Dos'), 'nota de dos'); assert.strictEqual(await texto('Tres'), ''); assert(await task('Dos').locator('.has-notes').count());
  await task('Dos').locator('[data-action=notes-task]').click(); await p.keyboard.type(', al final'); await p.click('.nav-btn[data-tab=home]'); assert.strictEqual(await texto('Dos'), 'nota de dos, al final'); await p.click('.nav-btn[data-tab=tasks]'); ok('computador: las notas en la ficha; cambiar de tarea o de pestaña las guarda');
  await task('Dos').locator('.task-main').click(); await p.click('#notes-editor'); await p.keyboard.press('Control+End'); await p.keyboard.type('!'); await p.click('#menu-delete', { delay: 120 }); assert(!(await task('Dos').count())); await p.click('#undo-btn'); assert.strictEqual(await texto('Dos'), 'nota de dos, al final!'); ok('eliminar desde la ficha mientras se escribe, y deshacer, conserva la nota');

  assert.deepStrictEqual(errs, []); ok('sin errores en consola');
  await b.close();
  console.log('pendientes-e2e: todo OK');
})().catch((e) => { console.error(e); process.exit(1); });

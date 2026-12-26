// Rutina en el navegador: añadir, marcar con un toque, reinicio diario, editar, resumen semanal y comentario
const { chromium } = require('playwright');
const assert = require('assert');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const p = await (await b.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await p.clock.install({ time: new Date('2026-10-07T10:00:00') }); // miércoles
  await p.goto('http://localhost:8123/');
  const ok = (n) => console.log('OK', n);
  const stored = () => p.evaluate(() => JSON.parse(localStorage.getItem('prod.routine') || '[]'));
  const add = async (text, freq, offDays = []) => {
    await p.click('[data-action=rt-add]'); await p.fill('#rt-text', text);
    if (freq !== 'daily') await p.click(`#rt-freq [data-freq=${freq}]`);
    for (const d of offDays) await p.click(`#rt-days [data-day="${d}"]`);
    assert.strictEqual(await p.inputValue('#rt-text'), text); // cambiar frecuencia o días no borra lo escrito
    await p.click('[data-action=rt-save]');
  };
  const row = (text) => p.locator('.rt-fila', { hasText: text }), reng = (text) => p.locator('.orden li', { hasText: text });
  const hoy = (text) => row(text).locator('.rt-chk[data-action=rt-cell]'), per = (text) => row(text).locator('.rt-chk[data-action=rt-per-toggle]'), marcado = (l) => l.getAttribute('aria-checked');
  const titulo = () => p.locator('#page-title').innerText(), sub = () => p.locator('#page-sub').innerText();

  // ---- pestaña vacía al principio
  assert.strictEqual(await p.locator('.nav-btn').count(), 5); await p.click('.nav-btn[data-tab=routine]');
  assert.strictEqual(await titulo(), 'Sin hábitos'); assert.strictEqual(await p.locator('[data-action=rt-ejemplo]').count(), 3); ok('pestaña Rutina con estado vacío y ejemplos');
  await p.locator('[data-action=rt-ejemplo]').first().click(); assert.strictEqual(await p.inputValue('#qc-input'), 'cada día leer'); await p.keyboard.press('Escape'); ok('un ejemplo abre «Anotar» ya escrito');
  await p.click('[data-action=rt-add]'); await p.click('[data-action=rt-save]'); assert((await p.locator('#rt-error').innerText()).includes('Escribe')); await p.click('[data-action=rt-cancel]'); assert.strictEqual(await titulo(), 'Sin hábitos');

  // ---- añadir hábitos de cada frecuencia
  await add('Hacer resumen del libro', 'daily'); assert.strictEqual(await titulo(), '0 de 1 hoy');
  await p.click('[data-action=rt-edit]'); // el resto se añade desde «Editar»
  await add('Revisar oportunidades', 'daily', [2, 4, 6, 7]); // quita martes, jueves, sábado y domingo → lunes, miércoles, viernes
  await add('Ir al gimnasio', 'daily', [3]);                 // todos menos miércoles: hoy no toca
  await add('Planear la semana', 'weekly'); await add('Pagar cuentas', 'monthly');
  assert.strictEqual(await titulo(), 'Editar rutina'); assert.strictEqual(await sub(), '5 hábitos');
  assert.strictEqual(await p.locator('.orden li').count(), 5); assert((await reng('Revisar oportunidades').innerText()).includes('lun, mié, vie'));
  await p.click('[data-action=rt-edit]');
  assert.strictEqual(await p.locator('.rt-fila').count(), 5); assert.strictEqual(await hoy('Ir al gimnasio').count(), 0); assert(await row('Ir al gimnasio').evaluate((e) => e.classList.contains('apagada'))); assert.strictEqual(await p.locator('.rt-aparte').innerText(), 'Hoy no toca'); // hoy (miércoles) no toca: va al final, apagado
  assert.strictEqual(await titulo(), '0 de 2 hoy');
  assert.strictEqual(await row('Planear la semana').locator('.rt-cuando').innerText(), 'Esta semana'); assert.strictEqual(await row('Pagar cuentas').locator('.rt-cuando').innerText(), 'Octubre');
  ok('añadir hábitos diarios (con días), semanales y mensuales; en lo de hoy solo cuenta lo que toca');

  // ---- un toque en la casilla de hoy marca, otro desmarca (en el celular no hay bloque fijo «Falta hoy»)
  assert.strictEqual(await p.locator('.falta-hoy').count(), 0);
  await hoy('Hacer resumen del libro').click(); assert.strictEqual(await marcado(hoy('Hacer resumen del libro')), 'true'); assert.strictEqual(await titulo(), '1 de 2 hoy');
  await hoy('Hacer resumen del libro').click(); assert.strictEqual(await titulo(), '0 de 2 hoy');
  await hoy('Hacer resumen del libro').tap(); assert.strictEqual(await marcado(hoy('Hacer resumen del libro')), 'true'); // con el dedo también
  await per('Planear la semana').click(); await per('Pagar cuentas').click();
  assert.strictEqual(await titulo(), '1 de 2 hoy'); assert.strictEqual(await sub(), '2 de 2 esta semana');
  let data = await stored(); assert.deepStrictEqual(data.filter((r) => r.kind === 'period').map((r) => r.id).sort(), ['p:2026-10', 'p:2026-10-07', 'p:2026-W41']);
  await p.reload(); await p.clock.resume?.(); assert.strictEqual(await titulo(), '1 de 2 hoy'); assert.strictEqual(await p.locator('.rt-chk[aria-checked=true]').count(), 3);
  ok('marcar con un toque (y desmarcar); se guarda y sigue tras recargar');

  // ---- la semana en siete puntos que actualizan el cumplimiento; al editar no se ve la lista
  const iHoy = (text) => row(text).locator('.rt-puntos i').evaluateAll((els) => els.findIndex((e) => e.classList.contains('es-hoy')));
  assert.strictEqual(await row('Hacer resumen del libro').locator('.rt-puntos i').count(), 7); assert.strictEqual(await iHoy('Hacer resumen del libro'), 2); // miércoles
  const wedOpp = row('Revisar oportunidades').locator('[data-date="2026-10-07"]');
  await wedOpp.click(); assert.strictEqual(await marcado(wedOpp), 'true'); assert.strictEqual(await sub(), '3 de 3 esta semana');
  await wedOpp.click(); assert.strictEqual(await marcado(wedOpp), 'false'); assert.strictEqual(await sub(), '2 de 2 esta semana');
  await p.click('[data-action=rt-edit]'); assert.strictEqual(await p.locator('.rt-lista').count(), 0); await p.click('[data-action=rt-edit]');
  ok('la semana: puntos que actualizan el cumplimiento; al editar se oculta');

  // ---- al día siguiente lo diario empieza de nuevo; lo semanal y mensual siguen hechos
  await p.clock.fastForward(24 * 3600 * 1000 + 40000); await p.waitForTimeout(200);
  assert.strictEqual(await marcado(hoy('Hacer resumen del libro')), 'false'); assert.strictEqual(await hoy('Ir al gimnasio').count(), 1); assert.strictEqual(await hoy('Revisar oportunidades').count(), 0);
  assert.strictEqual(await marcado(per('Planear la semana')), 'true'); assert.strictEqual(await titulo(), '0 de 2 hoy');
  ok('jueves: lo diario se reinicia solo y cambian los que tocan; semana y mes siguen marcados');
  assert.strictEqual(await p.locator('#routine-week-label').innerText(), '5 al 11 de octubre'); assert.strictEqual(await sub(), '2 de 3 esta semana'); assert.strictEqual(await iHoy('Hacer resumen del libro'), 3); // jueves
  ok('la semana refleja el día anterior a medias');

  // ---- detalle de la semana, corregir un día pasado y cambiar de semana
  assert.strictEqual(await p.locator('.rt-puntos').count(), 3);
  const cells = (text) => row(text).locator('.rt-puntos i').evaluateAll((els) => els.map((e) => e.classList[0].slice(2)));
  assert.deepStrictEqual(await cells('Hacer resumen del libro'), ['na', 'na', 'done', 'pending', 'future', 'future', 'future']); // se creó el miércoles
  assert.deepStrictEqual(await cells('Revisar oportunidades'), ['na', 'na', 'miss', 'na', 'future', 'na', 'na']);
  assert.deepStrictEqual(await cells('Ir al gimnasio'), ['na', 'na', 'na', 'pending', 'future', 'future', 'future']);
  await row('Revisar oportunidades').locator('.rt-nombre').tap(); const miercoles = row('Revisar oportunidades').locator('.rt-semana [data-date="2026-10-07"]');
  assert.strictEqual(await row('Revisar oportunidades').locator('.rt-semana button').count(), 1); // solo el miércoles se puede corregir: el resto no toca o no ha llegado
  await miercoles.tap(); assert.strictEqual(await sub(), '3 de 3 esta semana'); assert.strictEqual(await marcado(row('Revisar oportunidades').locator('.rt-semana [data-date="2026-10-07"]')), 'true'); await row('Revisar oportunidades').locator('.rt-semana [data-date="2026-10-07"]').tap(); assert.strictEqual(await sub(), '2 de 3 esta semana');
  await row('Revisar oportunidades').locator('.rt-nombre').tap(); assert.strictEqual(await p.locator('.rt-semana').count(), 0); ok('un día que se olvidó se corrige tocando el nombre y luego su día');
  assert.strictEqual(await p.locator('.rt-chk[data-action=rt-per-toggle][aria-checked=true]').count(), 2);
  assert.strictEqual(await p.locator('.comentario').count(), 0); assert(await p.locator('[data-action=rt-week-next]').isDisabled());
  await p.click('[data-action=rt-week-prev]'); assert(/^28 sept? al 4 oct$/.test(await p.locator('#routine-week-label').innerText())); assert.strictEqual(await sub(), 'Sin datos esa semana'); assert.strictEqual(await p.locator('.rt-chk').count(), 0); // otra semana: sin casillas de hoy
  await p.click('[data-action=rt-week-next]'); assert.strictEqual(await p.locator('#routine-week-label').innerText(), '5 al 11 de octubre');
  ok('puntos por día, cumplimiento, semanales/mensuales y navegación entre semanas');

  // ---- comentario de la semana (lo escribe Claude con el programa de escritorio): se muestra como texto, nunca como HTML
  await p.evaluate(() => { const l = JSON.parse(localStorage.getItem('prod.routine')); l.push({ id: 'r:2026-W41', kind: 'review', week: '2026-W41', text: 'Buen ritmo con los resúmenes.\nFaltó <b>revisar</b> oportunidades <img src=x onerror=window.__pwned=1>', by: 'Claude', at: Date.now(), updatedAt: Date.now() }); localStorage.setItem('prod.routine', JSON.stringify(l)); });
  await p.reload(); await p.clock.resume?.();
  const rev = await p.locator('.comentario p').innerText(); assert(rev.includes('Buen ritmo con los resúmenes.\nFaltó <b>revisar</b>')); assert.strictEqual(await p.locator('.comentario img, .comentario b').count(), 0); assert.strictEqual(await p.evaluate(() => window.__pwned), undefined);
  assert.strictEqual(await p.locator('.comentario small').innerText(), 'Claude'); ok('comentario semanal visible y seguro');

  // ---- editar: reordenar, renombrar, cambiar frecuencia y eliminar
  await p.click('[data-action=rt-edit]');
  const orden = () => p.locator('.orden li[data-freq=daily] strong').allInnerTexts();
  assert.deepStrictEqual(await orden(), ['Hacer resumen del libro', 'Revisar oportunidades', 'Ir al gimnasio']);
  await reng('Ir al gimnasio').locator('[data-action=rt-up]').click(); assert.deepStrictEqual(await orden(), ['Hacer resumen del libro', 'Ir al gimnasio', 'Revisar oportunidades']);
  await p.keyboard.press('Enter'); // el foco sigue en la flecha del mismo hábito
  assert.deepStrictEqual(await orden(), ['Ir al gimnasio', 'Hacer resumen del libro', 'Revisar oportunidades']); assert(await reng('Ir al gimnasio').locator('[data-action=rt-up]').isDisabled());
  await reng('Pagar cuentas').locator('.nombre').click(); await p.fill('#rt-text', 'Pagar servicios'); await p.click('#rt-freq [data-freq=weekly]'); await p.click('[data-action=rt-save]');
  assert.strictEqual(await p.locator('.orden li[data-freq=weekly]').count(), 2); assert.strictEqual(await p.locator('.orden li[data-freq=monthly]').count(), 0);
  await reng('Planear la semana').locator('.nombre').click(); await p.click('[data-action=rt-delete]'); assert.strictEqual(await reng('Planear la semana').count(), 0);
  await p.click('#undo-btn'); assert.strictEqual(await reng('Planear la semana').count(), 1); ok('un hábito borrado se puede deshacer');
  await reng('Planear la semana').locator('.nombre').click(); await p.click('[data-action=rt-delete]'); assert.strictEqual(await reng('Planear la semana').count(), 0);
  await reng('Pagar servicios').locator('.nombre').click(); await p.fill('#rt-text', 'Pagar la luz'); await p.click('.nav-btn[data-tab=tasks]'); await p.click('.nav-btn[data-tab=routine]');
  assert.strictEqual(await row('Pagar la luz').count(), 1); ok('cambiar de pestaña a mitad de edición no pierde lo escrito');
  data = await stored(); assert.strictEqual(data.filter((r) => r.kind === 'item').length, 4); assert(data.every((r) => r.updatedAt > 0));
  const tombs = await p.evaluate(() => JSON.parse(localStorage.getItem('prod.tomb')).filter((t) => t.col === 'routine'));
  assert.strictEqual(tombs.length, 1); assert(tombs[0].id.startsWith('i:') && !data.some((r) => r.id === tombs[0].id));
  ok('editar la rutina: orden, nombre, frecuencia y eliminar (el borrado queda listo para sincronizar)');

  // ---- computador: la misma lista, sin bloque «Falta hoy»
  await p.setViewportSize({ width: 1366, height: 768 }); await p.waitForTimeout(200); assert.strictEqual(await p.locator('.falta-hoy, .rt-lado').count(), 0); await p.locator('.rt-fila .rt-chk[data-action=rt-cell][aria-checked=false]').first().click(); assert.strictEqual(await titulo(), '1 de 2 hoy');
  await p.setViewportSize({ width: 390, height: 800 }); ok('en el computador, la misma lista también marca');

  // ---- las otras pestañas siguen igual y no hay desbordes
  await p.click('.nav-btn[data-tab=books]'); assert.strictEqual(await p.locator('.book-card').count(), 0); await p.click('.nav-btn[data-tab=tasks]'); assert.strictEqual(await p.locator('#page-title').innerText(), 'Nada por hacer');
  await p.click('.nav-btn[data-tab=routine]'); assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); ok('la rutina no aparece entre los resúmenes; sin scroll horizontal');

  console.log('errores:', errs); assert.deepStrictEqual(errs, []);
  await b.close();
})().catch((e) => { console.log('FALLO', e.message); process.exit(1); });

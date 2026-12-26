// Pestaña «Trabajo» en el navegador: oportunidades (añadir, estado desde edición, descartadas, cierre, enlace seguro)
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
  const card = (text) => p.locator('.wk-card', { hasText: text });
  const titulo = async () => [await p.locator('#page-title').innerText(), await p.locator('#page-sub').innerText()];
  const nombres = () => p.locator('.wk-title').allInnerTexts(), cerrar = () => p.click('#work-sheet-close');
  const add = async ({ title, url, closes, status, note }) => {
    await p.click('[data-action=wk-add]'); await p.fill('#wk-title', title);
    if (url) await p.fill('#wk-url', url); if (closes) await p.fill('#wk-closes', closes);
    if (status) await p.click(`#wk-state [data-status=${status}]`); if (note) await p.fill('#wk-note', note);
    await p.click('[data-action=wk-save]');
  };
  const abrir = (name) => card(name).locator('.nombre').click();
  const setOppStatus = async (name, status) => { await abrir(name); await p.click(`#wk-state [data-status=${status}]`); await cerrar(); };

  // ---- cuatro pestañas; Trabajo empieza vacía
  assert.deepStrictEqual(await p.locator('.nav-btn span').allInnerTexts(), ['Inicio', 'Pendientes', 'Rutina', 'Trabajo', 'Resúmenes']);
  await p.click('.nav-btn[data-tab=work]'); assert.deepStrictEqual(await titulo(), ['Sin ofertas', 'ni ingresos este mes']); assert.strictEqual(await p.locator('[data-action=ejemplo]').count(), 3);
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); ok('pestaña Trabajo (cuatro pestañas caben en el celular)');

  // ---- añadir: valida título y enlace
  await p.click('[data-action=wk-add]'); await p.click('[data-action=wk-save]'); assert((await p.locator('#wk-error').innerText()).includes('Escribe el nombre'));
  await p.fill('#wk-title', 'Redactor remoto de fin de semana'); await p.fill('#wk-url', 'javascript:alert(1)'); await p.click('[data-action=wk-save]'); assert((await p.locator('#wk-error').innerText()).includes('https://'));
  await p.fill('#wk-url', 'https://empleos.example.com/oferta/1'); await p.fill('#wk-closes', '2026-10-09'); await p.fill('#wk-note', 'Pago por artículo.\nEscribir a RR. HH.'); await p.click('[data-action=wk-save]');
  await add({ title: 'Asistente virtual', closes: '2026-10-20' }); await add({ title: 'Editor de video', url: 'https://x.example.com/v', closes: '2026-10-05', status: 'applied' }); await add({ title: 'Clases de fin de semana' });
  assert.deepStrictEqual(await nombres(), ['Editor de video', 'Redactor remoto de fin de semana', 'Asistente virtual', 'Clases de fin de semana']); // por fecha de cierre y sin fecha al final
  assert.deepStrictEqual(await titulo(), ['2 días', 'para el próximo cierre']);
  assert.deepStrictEqual(await p.locator('.cinta [data-cierra] b').allInnerTexts(), ['9', '20']); assert.strictEqual(await p.locator('.cinta').getAttribute('aria-label'), 'Redactor remoto de fin de semana cierra el viernes 9');
  ok('añadir oportunidades (título obligatorio, enlace solo https); orden por cierre y cinta de dos semanas');

  // ---- cierre, enlace y nota
  assert(await card('Redactor').evaluate((e) => e.classList.contains('proxima'))); assert.strictEqual(await card('Redactor').locator('.wk-close').count(), 0); // el titular y la cinta ya lo dicen
  assert.strictEqual(await card('Editor de video').locator('.wk-close').innerText(), 'Cerró el 5 oct'); assert(await card('Editor de video').locator('.wk-close').evaluate((e) => e.classList.contains('late')));
  assert.strictEqual(await card('Asistente').locator('.wk-close').innerText(), 'Cierra el martes 20'); assert(!(await card('Asistente').locator('.wk-close').evaluate((e) => e.classList.contains('late')))); assert.strictEqual(await card('Clases').locator('.wk-close').count(), 0);
  const link = card('Redactor').locator('a.wk-link'); assert.strictEqual(await link.getAttribute('href'), 'https://empleos.example.com/oferta/1'); assert.strictEqual(await link.getAttribute('target'), '_blank'); assert.strictEqual(await link.getAttribute('rel'), 'noopener noreferrer');
  assert.strictEqual(await card('Asistente').locator('a').count(), 0); assert((await card('Redactor').locator('.wk-src').innerText()).includes('Pago por artículo. · Escribir a RR. HH.'));
  ok('fecha de cierre (próxima / ya cerró), enlace que abre en otra pestaña, nota');

  // ---- cambiar el estado: desde la ficha y con un toque en la próxima (por revisar → apliqué → me respondieron)
  await abrir('Redactor'); assert.strictEqual(await p.locator('#wk-state button').count(), 4); assert.strictEqual(await p.locator('#wk-state .active').getAttribute('data-status'), 'review');
  await p.click('#wk-state [data-status=applied]'); await cerrar(); assert.strictEqual(await p.locator('#work-sheet.hidden').count(), 1); assert(await card('Redactor').evaluate((e) => e.classList.contains('s-applied')));
  await card('Redactor').locator('.via [data-status=replied]').click(); assert(await card('Redactor').evaluate((e) => e.classList.contains('s-replied')));
  await p.click('#undo-btn'); assert(await card('Redactor').evaluate((e) => e.classList.contains('s-applied'))); ok('cambiar de paso con un toque se puede deshacer');
  await setOppStatus('Redactor', 'replied'); assert.strictEqual(await card('Redactor').locator('.wk-close').count(), 0); // ya respondieron: la fecha deja de avisar
  assert.deepStrictEqual(await titulo(), ['13 días', 'para el próximo cierre']); assert(await card('Asistente').evaluate((e) => e.classList.contains('proxima')));
  let data = await stored(); assert.strictEqual(data.find((r) => r.title === 'Redactor remoto de fin de semana').status, 'replied'); assert(data.filter((r) => r.kind === 'opp').every((r) => r.id.startsWith('o:') && r.updatedAt > 0));
  ok('estado: por revisar → apliqué → me respondieron');

  // ---- descartar, ver / ocultar descartadas y recuperar
  const disc = p.locator('[data-action=wk-toggle-disc]');
  await setOppStatus('Clases', 'discarded'); assert.strictEqual(await card('Clases').count(), 0); assert.strictEqual(await disc.innerText(), 'Ver descartadas (1)');
  await disc.click(); assert.strictEqual(await p.locator('.wk-card').count(), 4); assert(await card('Clases').evaluate((e) => e.classList.contains('s-discarded'))); assert.strictEqual((await nombres()).at(-1), 'Clases de fin de semana'); assert.strictEqual(await disc.innerText(), 'Ocultar descartadas (1)');
  await card('Clases').locator('[data-action=wk-paso]').click(); assert(await card('Clases').evaluate((e) => e.classList.contains('s-review'))); assert.strictEqual(await disc.count(), 0); await setOppStatus('Clases', 'discarded');
  await disc.click(); assert.strictEqual(await p.locator('.wk-card').count(), 3); ok('las descartadas se ocultan, se ven al final y se recuperan');

  // ---- editar (se guarda solo) y eliminar; sigue tras recargar
  await abrir('Asistente'); assert.strictEqual(await p.inputValue('#wk-title'), 'Asistente virtual'); assert.strictEqual(await p.inputValue('#wk-closes'), '2026-10-20');
  await p.fill('#wk-url', 'mal'); await p.locator('#wk-title').focus(); assert((await p.locator('#wk-error').innerText()).includes('https://')); assert(!(await stored()).some((r) => r.url === 'mal'));
  await p.fill('#wk-url', 'https://x.example.com/a'); await p.fill('#wk-title', 'Asistente virtual bilingüe'); assert.strictEqual(await p.locator('#work-sheet a.wk-link').getAttribute('href'), 'https://x.example.com/a'); await p.keyboard.press('Escape'); assert.strictEqual(await card('bilingüe').locator('a.wk-link').count(), 1);
  await abrir('Editor de video'); await p.click('[data-action=wk-delete]'); assert.strictEqual(await card('Editor de video').count(), 0); await p.click('#undo-btn'); assert.strictEqual(await card('Editor de video').count(), 1);
  await abrir('Editor de video'); await p.click('[data-action=wk-delete]'); assert.strictEqual(await card('Editor de video').count(), 0);
  await p.reload(); assert.strictEqual((await titulo())[0], '13 días'); assert.deepStrictEqual(await nombres(), ['Redactor remoto de fin de semana', 'Asistente virtual bilingüe']);
  const tombs = await p.evaluate(() => JSON.parse(localStorage.getItem('prod.tomb')).filter((t) => t.col === 'routine')); assert.strictEqual(tombs.length, 1); assert(tombs[0].id.startsWith('o:'));
  ok('editar, eliminar (con deshacer; queda listo para sincronizar) y persistencia');

  // ---- computador: una columna por estado y la ficha al lado
  await p.setViewportSize({ width: 1366, height: 768 }); await p.waitForSelector('.columnas'); const col = (s) => p.locator(`.columnas [data-status=${s}] .wk-title`).allInnerTexts();
  assert.deepStrictEqual([await col('review'), await col('applied'), await col('replied')], [['Asistente virtual bilingüe'], [], ['Redactor remoto de fin de semana']]);
  await card('bilingüe').locator('[data-action=wk-paso]').click(); assert.deepStrictEqual(await col('applied'), ['Asistente virtual bilingüe']); await p.click('#undo-btn'); assert.deepStrictEqual(await col('review'), ['Asistente virtual bilingüe']);
  await abrir('bilingüe'); await p.fill('#wk-note', 'Llamar el lunes'); await card('Redactor').locator('.nombre').click({ delay: 120 }); // toque a velocidad humana: no se pierde al guardar
  assert.strictEqual(await p.inputValue('#wk-title'), 'Redactor remoto de fin de semana'); assert((await stored()).some((r) => r.note === 'Llamar el lunes'));
  await p.click('.nav-btn[data-tab=home]'); assert.strictEqual(await p.locator('#work-sheet.hidden').count(), 1); await p.click('.nav-btn[data-tab=work]'); await p.setViewportSize({ width: 390, height: 800 });
  ok('en el computador: columnas por estado, y pasar a otra oferta guarda la anterior');

  // ---- datos de otro dispositivo: el texto nunca es HTML y un enlace raro no se convierte en enlace
  await p.evaluate(() => { const l = JSON.parse(localStorage.getItem('prod.routine')); l.push({ id: 'o:evil', kind: 'opp', title: '<img src=x onerror=window.__pwned=1> oferta', url: 'javascript:window.__pwned=2', note: '<script>window.__pwned=3</script>', source: '<b>radar</b>', status: 'review', closes: '2026-10-08', createdAt: 5 }); localStorage.setItem('prod.routine', JSON.stringify(l)); });
  await p.reload(); assert.strictEqual(await card('onerror').count(), 1); assert.strictEqual(await card('onerror').locator('img, script, b, a').count(), 0); assert((await card('onerror').locator('.wk-src').innerText()).includes('<b>radar</b>')); assert.deepStrictEqual(await titulo(), ['1 día', 'para el próximo cierre']); assert.strictEqual(await p.evaluate(() => window.__pwned), undefined);
  ok('datos maliciosos: se muestran como texto y sin enlace');

  // ---- las otras pestañas no cambian: las oportunidades no salen en la rutina ni en los resúmenes
  await p.click('.nav-btn[data-tab=routine]'); assert.strictEqual(await p.locator('#page-title').innerText(), 'Sin hábitos'); await p.click('.nav-btn[data-tab=books]'); assert.strictEqual(await p.locator('.book-card').count(), 0);
  await p.click('.nav-btn[data-tab=tasks]'); assert.strictEqual(await p.locator('.task-item').count(), 0); ok('las oportunidades no aparecen en Rutina, Resúmenes ni Pendientes');

  console.log('errores:', errs); assert.deepStrictEqual(errs, []);
  await b.close();
})().catch((e) => { console.log('FALLO', e.message); process.exit(1); });

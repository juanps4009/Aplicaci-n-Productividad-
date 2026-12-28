// Lectura dentro de Resúmenes: estado, capítulo, «Leyendo ahora», resumir capítulo y filtros de la lista
const { chromium } = require('playwright');
const assert = require('assert');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const p = await (await b.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await p.clock.install({ time: new Date('2026-10-30T10:00:00') });
  await p.goto('http://localhost:8123/');
  const ok = (n) => console.log('OK', n);
  const stored = () => p.evaluate(() => JSON.parse(localStorage.getItem('prod.books') || '[]'));
  // en el celular, «Mis libros», «Ya lo leí» y «Escribir resumen» están en el botón de ajustes de arriba
  const accion = async (sel) => { await p.click('#open-settings'); await p.click(`#book-actions ${sel}`); };
  const abrirEstante = async () => { if (await p.locator('#book-shelf').isVisible() || !(await p.locator('#book-read .pie-libro').count())) return; await accion('#ver-estante'); };
  const newBook = async (title, author) => {
    await abrirEstante(); await p.click('#new-book'); await p.fill('[data-field=title]', title); await p.fill('[data-field=author]', author);
    await p.click('[data-action=done]');
  };
  const titulo = async () => [await p.locator('#page-title').innerText(), await p.locator('#page-sub').innerText()];
  const ver = async (t) => { await abrirEstante(); await p.click(`.book-card:has-text("${t}") .book-open`); };
  const editar = () => p.click('.pie-libro [data-action=edit]'), listo = () => p.click('[data-action=done]', { delay: 120 }); // toque a velocidad humana
  const libro = async (t) => (await stored()).find((x) => x.title === t);

  await p.click('.nav-btn[data-tab=books]'); assert.deepStrictEqual(await titulo(), ['Sin libros', 'todavía']);
  await newBook('Hábitos atómicos', 'James Clear'); assert.deepStrictEqual(await titulo(), ['Hábitos atómicos', 'Sin empezar']);
  await newBook('Céntrate', 'Cal Newport');
  assert.strictEqual(await p.locator('.book-card').count(), 2); await abrirEstante(); assert.deepStrictEqual(await titulo(), ['2 libros', 'Ninguno en lectura']);
  assert.strictEqual(await p.locator('#book-filter button').count(), 0); await p.click('[data-action=estante]'); ok('sin lecturas: lista de libros, sin filtros');

  // ---- empezar a leer, capítulo y total
  await ver('Hábitos'); await editar(); assert.strictEqual(await p.locator('#book-meta [aria-checked=true]').innerText(), 'Sin empezar'); await listo();
  await p.click('#book-read [data-value=reading]'); assert.deepStrictEqual(await titulo(), ['Hábitos atómicos', 'Capítulo 1']); assert.strictEqual(await p.locator('.recorrido').count(), 0); // sin total no hay tira
  await editar(); await p.fill('#book-chapters', '20'); await p.locator('#book-chapters').blur(); await listo(); assert.deepStrictEqual(await titulo(), ['Hábitos atómicos', 'Capítulo 1 de 20']);
  for (let i = 0; i < 6; i++) await accion('[data-action=cap-leido]');
  assert.deepStrictEqual(await titulo(), ['Hábitos atómicos', 'Capítulo 7 de 20']); assert.strictEqual(await p.innerText('#book-zone .cap-actual'), 'Capítulo 7 de 20'); assert.strictEqual(await p.locator('#book-zone .tira, #book-zone [data-action=cap-leido]').count(), 0);
  await p.click('#undo-btn'); assert.strictEqual((await titulo())[1], 'Capítulo 6 de 20'); await accion('[data-action=cap-leido]');
  let bk = await libro('Hábitos atómicos');
  assert.strictEqual(bk.reading, 'reading'); assert.strictEqual(bk.chapter, 7); assert.strictEqual(bk.chapters, 20); assert(bk.updatedAt); ok('leyendo: capítulo 7 de 20, guardado y listo para sincronizar');

  // ---- resumir el capítulo: va a «Notas / Resumen por capítulos» y pasa al siguiente
  const hoja = p.locator('#chapter-sheet textarea');
  await accion('[data-action=cap-edit]');
  assert.strictEqual(await p.locator('#chapter-sheet-title').innerText(), 'Hábitos atómicos, capítulo 7'); assert.strictEqual(await p.locator('#chapter-sheet .lleno').innerText(), 'Guardar y pasar al 8');
  await hoja.fill('Quitar la tentación de la vista.'); await p.click('#chapter-sheet .lleno');
  assert(await p.locator('#chapter-sheet.hidden').count() === 1); assert.strictEqual((await titulo())[1], 'Capítulo 8 de 20');
  assert.strictEqual((await libro('Hábitos atómicos')).notes, 'Capítulo 7: Quitar la tentación de la vista.'); assert.strictEqual(await p.locator('.cap[data-cap="7"] .cap-texto').innerText(), 'Quitar la tentación de la vista.');
  await accion('[data-action=cap-edit]'); await hoja.fill('a medias'); await p.keyboard.press('Escape');
  assert(await p.locator('#chapter-sheet.hidden').count() === 1); assert(!(await libro('Hábitos atómicos')).notes.includes('a medias'));
  await p.reload(); await p.click('.nav-btn[data-tab=books]'); await accion('[data-action=cap-edit]'); assert.strictEqual(await hoja.inputValue(), 'a medias'); await hoja.fill(''); await p.keyboard.press('Escape'); ok('resumir capítulo: se añade a Notas y avanza; cerrar no guarda, pero conserva lo escrito');

  // ---- corregir un capítulo ya escrito y añadir uno que faltaba, en su sitio
  await p.click('.cap[data-cap="7"] .cap-texto'); await hoja.fill('Quitar toda la tentación de la vista.\nY ponerla lejos.'); assert.strictEqual(await p.locator('#chapter-sheet .lleno').innerText(), 'Guardar'); await p.click('#chapter-sheet .lleno');
  assert.strictEqual((await titulo())[1], 'Capítulo 8 de 20'); // corregir no avanza
  for (let i = 0; i < 3; i++) await p.click('#book-zone [data-action=cap-prev]'); assert.strictEqual(await p.innerText('#book-zone .cap-actual'), 'Capítulo 5 de 20');
  await p.click('.cap[data-cap="5"] [data-action=cap-edit]'); await hoja.fill('El entorno manda'); await p.click('#chapter-sheet .lleno');
  assert.strictEqual((await libro('Hábitos atómicos')).notes, 'Capítulo 5: El entorno manda\nCapítulo 7: Quitar toda la tentación de la vista.\nY ponerla lejos.'); await p.click('#undo-btn'); assert(!(await libro('Hábitos atómicos')).notes.includes('El entorno'));
  for (let i = 0; i < 2; i++) await p.click('#book-zone [data-action=cap-next]'); assert.strictEqual(await p.innerText('#book-zone .cap-actual'), 'Capítulo 7 de 20'); ok('corregir un capítulo, escribir uno que faltaba, deshacer, y pasar de capítulo con las flechas');

  // ---- lista: avance y filtros
  await accion('[data-action=cap-leido]'); await abrirEstante(); assert.deepStrictEqual(await titulo(), ['2 libros', '1 en lectura']);
  assert.strictEqual(await p.locator('.book-card:has-text("Hábitos") .book-row-prog').innerText(), 'Capítulo 9 de 20');
  assert.deepStrictEqual(await p.locator('#book-filter button').allInnerTexts(), ['Todos', 'Leyendo', 'Terminados']);
  assert.strictEqual(await p.locator('.book-card').count(), 2);
  await p.click('#book-filter [data-filter=reading]'); assert.strictEqual(await p.locator('.book-card').count(), 1);
  await p.click('#book-filter [data-filter=done]'); assert.strictEqual(await p.locator('.book-card').count(), 0); assert((await p.locator('#book-list').innerText()).includes('Aún no terminas ningún libro'));
  await p.click('#book-filter [data-filter=all]'); assert.strictEqual(await p.locator('.book-card').count(), 2);
  await p.goBack(); assert(await p.locator('#book-shelf.hidden').count() === 1); assert.strictEqual((await titulo())[0], 'Hábitos atómicos'); ok('lista con avance y filtros; Atrás vuelve al libro');

  // ---- terminar
  await ver('Céntrate'); await editar(); await p.click('#book-meta [data-value=done]'); await p.click('.sec-editor[data-section=conclusion] .blk'); await p.keyboard.type('Menos cosas, mejor hechas.'); await listo();
  assert.deepStrictEqual(await titulo(), ['Céntrate', 'Terminado · oct 2026']); assert.strictEqual(await p.locator('.conclusion p').innerText(), 'Menos cosas, mejor hechas.');
  assert.strictEqual(await p.locator('.book-card:has-text("Céntrate") .book-row-prog').textContent(), 'Terminado · oct 2026');
  await p.click('.nav-btn[data-tab=books]'); assert.strictEqual((await titulo())[0], 'Hábitos atómicos'); ok('terminado: con mes y conclusión; la pestaña abre en el libro que lees');
  await editar(); await p.fill('#book-chapter', '20'); await p.locator('#book-chapter').blur(); await listo(); await accion('[data-action=cap-edit]'); assert.strictEqual(await p.locator('#chapter-sheet .lleno').innerText(), 'Guardar y terminar el libro');
  await hoja.fill('Fin'); await p.click('#chapter-sheet .lleno'); assert.strictEqual((await titulo())[1], 'Terminado · oct 2026'); await p.click('#undo-btn'); assert.strictEqual((await titulo())[1], 'Capítulo 20 de 20');
  await editar(); await p.fill('#book-chapter', '9'); await p.locator('#book-chapter').blur(); await listo(); ok('el último capítulo termina el libro, y se puede deshacer');

  // ---- computador: la lista queda al lado y se escribe dentro del texto
  await p.setViewportSize({ width: 1366, height: 768 }); await p.waitForSelector('.cap.nuevo textarea'); const cuadro = p.locator('.cap.nuevo textarea');
  assert(await p.locator('#book-shelf').isVisible()); assert.strictEqual(await p.locator('#book-zone').isVisible(), false); assert.strictEqual(await p.locator('.book-card[aria-current] .book-row-title').innerText(), 'Hábitos atómicos');
  await p.locator('[data-tira]').focus(); await p.keyboard.press('ArrowLeft'); assert(Number(await p.locator('[data-tira]').getAttribute('aria-valuenow')) < 9); // en el computador sigue la tira
  await p.evaluate(() => { state.cap = 0; renderBooks(); });
  await cuadro.click(); await p.keyboard.type('Dos minutos'); await p.evaluate(() => renderBooks()); assert.strictEqual(await cuadro.inputValue(), 'Dos minutos'); await p.keyboard.type(' bastan'); // una actualización de otro dispositivo no interrumpe
  await p.keyboard.press('Control+Enter'); assert.strictEqual((await titulo())[1], 'Capítulo 10 de 20'); assert((await libro('Hábitos atómicos')).notes.endsWith('Capítulo 9: Dos minutos bastan'));
  await p.click('.cap[data-cap="9"] .cap-texto'); await p.locator('.cap[data-cap="9"] textarea').fill('Dos minutos bastan para empezar'); await p.click('.cap[data-cap="9"] .lleno'); assert((await libro('Hábitos atómicos')).notes.endsWith('para empezar'));
  await editar(); await p.click('[data-field=author]'); await p.keyboard.press('End'); await p.keyboard.type(' Jr.'); await p.locator('.book-card:has-text("Céntrate") .book-open').click({ delay: 120 }); assert.strictEqual((await titulo())[0], 'Céntrate'); assert.strictEqual((await libro('Hábitos atómicos')).author, 'James Clear Jr.');
  await p.click('.book-card:has-text("Hábitos") .book-open'); await editar(); await p.click('.nav-btn[data-tab=home]'); assert(await p.locator('#book-page.hidden').count() === 1); await p.click('.nav-btn[data-tab=books]'); await p.click('.cap.nuevo [data-action=cap-leido]'); await p.click('#undo-btn');
  await p.setViewportSize({ width: 390, height: 800 }); await editar(); await p.fill('#book-chapter', '9'); await p.locator('#book-chapter').blur(); await listo(); ok('computador: lista al lado, escribir dentro del texto, y cambiar de libro o de pestaña guarda la edición');

  // ---- recarga: todo persiste; datos de lectura dañados no rompen la app
  await p.reload(); await p.click('.nav-btn[data-tab=books]');
  assert.strictEqual((await titulo())[1], 'Capítulo 9 de 20');
  await p.evaluate(() => { const L = JSON.parse(localStorage.getItem('prod.books')); L[0].chapter = 'x'; L[0].reading = 'raro'; L[0].chapters = -3; localStorage.setItem('prod.books', JSON.stringify(L)); });
  await p.reload(); await p.click('.nav-btn[data-tab=books]'); assert.strictEqual(await p.locator('.book-card').count(), 2);
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); ok('persiste al recargar; datos dañados se ignoran; no hay desplazamiento lateral');

  assert.deepStrictEqual(errs, []); ok('sin errores en la consola');
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });

// Secciones que se quitan del menú desde Ajustes, y la parte de abajo de Resúmenes en el celular:
// «‹ Capítulo 1 de 2 ›» sobre el menú, y las acciones del libro en el botón de arriba.
// Necesita la app servida en http://localhost:8123 (ver tests/README.md). Datos inventados.
const { chromium } = require('playwright'); const assert = require('assert');
const relleno = (t, n) => Array.from({ length: n }, (_, i) => ({ id: t + i, type: 'ul', text: `Idea ${i + 1}: cuando alguien se equivoca o no piensa como nosotros, la emoción nos empuja a criticarlo, y eso genera resentimiento.` }));
const libro = { id: 'L', title: 'Un libro de ejemplo', author: 'Autora', template: 'free', reading: 'reading', chapter: 2, chapters: 2, createdAt: 1, updatedAt: 1,
  doc: [{ id: 'c1', type: 'h1', text: 'Capítulo 1. Primera parte' }, { id: 'r1', type: 'h2', text: 'Regla 1' }, ...relleno('a', 6), { id: 'c2', type: 'h1', text: 'Capítulo 2. Segunda parte' }, { id: 'r2', type: 'h2', text: 'Regla 1' }, ...relleno('b', 8)] };
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const ok = (n) => console.log('OK', n), errs = [];
  async function abrir(viewport, movil) {
    const ctx = await b.newContext({ viewport, hasTouch: movil, isMobile: movil, timezoneId: 'America/Bogota' });
    const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(e.message));
    await p.addInitScript((libro) => { if (localStorage.getItem('prod.books')) return; const pon = (k, v) => localStorage.setItem(k, JSON.stringify(v));
      pon('prod.tasks', [{ id: 't', text: 'Tarea de ejemplo', priority: 'medium', due: '', done: false, createdAt: 1, reminders: [] }]); pon('prod.books', [libro]); }, libro);
    await p.goto('http://localhost:8123/');
    return p;
  }
  const visibles = (p) => p.$$eval('.nav-btn', (l) => l.filter((x) => x.offsetParent).map((x) => x.dataset.tab));
  const leer = (p, k) => p.evaluate((k) => localStorage.getItem(k), k);
  const todas = ['home', 'tasks', 'routine', 'work', 'books'];

  for (const [movil, viewport] of [[true, { width: 360, height: 780 }], [false, { width: 1366, height: 800 }]]) {
    const donde = movil ? 'celular' : 'computador';
    const p = await abrir(viewport, movil);
    const datos = [await leer(p, 'prod.tasks'), await leer(p, 'prod.books')];
    assert.deepStrictEqual(await visibles(p), todas);
    await p.click('#open-settings'); assert.strictEqual(await p.locator('#set-menu [role=switch]').count(), 5);
    await p.click('#set-menu [data-seccion=work]'); assert.deepStrictEqual(await visibles(p), todas.filter((t) => t !== 'work'));
    await p.reload(); assert.deepStrictEqual(await visibles(p), todas.filter((t) => t !== 'work'));
    assert.deepStrictEqual([await leer(p, 'prod.tasks'), await leer(p, 'prod.books')], datos); ok(`${donde}: quitar Trabajo deja cuatro, se conserva al recargar y los datos no cambian`);
    await p.click('#open-settings'); await p.click('#set-menu [data-seccion=work]'); assert.deepStrictEqual(await visibles(p), todas); ok(`${donde}: se vuelve a poner desde Ajustes`);
    // quitar la sección en la que estás lleva a la primera visible; la última no se puede quitar
    await p.click('#close-settings'); await p.click('.nav-btn[data-tab=home]'); await p.click('#open-settings');
    for (const t of ['home', 'tasks', 'routine', 'work']) await p.click(`#set-menu [data-seccion=${t}]`);
    assert.deepStrictEqual(await visibles(p), ['books']); assert.strictEqual(await p.getAttribute('body', 'data-tab'), 'books');
    assert(await p.locator('#set-menu [data-seccion=books]').isDisabled()); ok(`${donde}: queda al menos una, y si quitas donde estás pasa a otra`);
    await p.click('#close-settings');
    await p.click('#open-settings'); if (movil) await p.click('#book-actions [data-action=ajustes]'); assert(await p.locator('#set-menu').isVisible()); ok(`${donde}: Ajustes sigue a mano`);
    await p.context().close();
  }

  const p = await abrir({ width: 360, height: 780 }, true);
  await p.tap('.nav-btn[data-tab=books]');
  assert.strictEqual(await p.innerText('#book-zone'), 'Capítulo 1 de 2'); assert.strictEqual(await p.locator('#book-zone .tira').count(), 0);
  assert.strictEqual(await p.locator('#book-zone [data-action^=cap-]').count(), 2); ok('abajo solo «‹ Capítulo 1 de 2 ›», sin rayitas ni botones');
  const zona = await p.locator('#book-zone').boundingBox(), nav = await p.locator('.bottom-nav').boundingBox();
  assert(Math.abs(zona.y + zona.height - nav.y) <= 1, 'sin hueco entre la barra y el menú'); ok('la barra queda pegada al menú: el texto no asoma entre filas');
  assert(await p.locator('#book-read .dot-rail button').count() >= 2); ok('siguen los puntos por regla');
  await p.tap('#book-zone [data-action=cap-next]'); await p.waitForTimeout(700);
  assert.strictEqual(await p.innerText('#book-zone'), 'Capítulo 2 de 2'); ok('la flecha pasa al capítulo 2');

  await p.evaluate(() => window.scrollTo(0, 0)); await p.waitForTimeout(100);
  await p.tap('#open-settings');
  assert.deepStrictEqual(await p.locator('#book-actions-body button').allInnerTexts(), ['Escribir resumen', 'Ya lo leí', 'Mis libros', 'Ajustes']); ok('el botón de arriba ofrece las acciones del libro y Ajustes');
  await p.tap('#book-actions [data-action=cap-edit]'); assert(await p.locator('#chapter-sheet textarea').isVisible()); assert(await p.locator('#book-actions.hidden').count() === 1); ok('«Escribir resumen» abre la hoja');
  await p.tap('#chapter-sheet-close'); await p.waitForTimeout(300);
  await p.tap('#open-settings'); await p.goBack(); await p.waitForTimeout(300); assert(await p.locator('#book-actions.hidden').count() === 1); assert.strictEqual(await p.getAttribute('body', 'data-tab'), 'books'); ok('«Atrás» cierra el menú del libro');
  await p.tap('#open-settings'); await p.tap('#book-actions [data-action=estante]'); assert(await p.locator('#book-shelf').isVisible()); ok('«Mis libros» abre la lista');
  await p.tap('#open-settings'); assert(await p.locator('#set-menu').isVisible()); ok('en la lista, el botón vuelve a abrir Ajustes');
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); ok('sin desplazamiento lateral');
  assert.deepStrictEqual(errs, []); await b.close(); console.log('menu-lectura-e2e: todo OK');
})().catch((e) => { console.error('FALLO', e.message); process.exit(1); });

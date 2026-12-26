// Carril de puntos del resumen libre: un punto por subtítulo (cada regla) si hay al menos dos; si no, por título.
// Necesita la app servida en http://localhost:8123 (ver tests/README.md).
const { chromium } = require('playwright');
const assert = require('assert');
const long = (t) => Array.from({ length: 6 }, (_, i) => ({ id: t + 'p' + i, type: 'ul', text: 'Idea de ejemplo número ' + i + '. '.repeat(1) + 'Texto de relleno para que haya scroll. '.repeat(3) }));
const reglas = { id: 'r', title: 'Libro con reglas', author: 'Autor de ejemplo', template: 'free', updatedAt: 1, doc: [
  { id: 'c1', type: 'h1', text: 'Capítulo 1. Primera parte' },
  { id: 'r11', type: 'h2', text: 'Regla 1. Primera', marks: [{ s: 0, e: 16, c: '#9333ea', z: 1 }] }, ...long('a'),
  { id: 'r12', type: 'h2', text: 'Regla 2. Segunda' }, ...long('b'),
  { id: 'r13', type: 'h2', text: 'Regla 3. Tercera' }, ...long('c'),
  { id: 'c2', type: 'h1', text: 'Capítulo 2. Segunda parte' },
  { id: 'r21', type: 'h2', text: 'Regla 1. Otra primera' }, ...long('d') ] };
const titulos = { id: 't', title: 'Libro con títulos', author: '', template: 'free', updatedAt: 1, doc: [
  { id: 'h1a', type: 'h1', text: 'Inicio' }, ...long('e'), { id: 'h1b', type: 'h1', text: 'Final' }, { id: 'solo', type: 'h2', text: 'Un subtítulo suelto' }, ...long('f') ] };
const muchos = { id: 'm', title: 'Libro con muchas reglas', author: '', template: 'free', updatedAt: 1,
  doc: Array.from({ length: 30 }, (_, i) => [{ id: 'm' + i, type: 'h2', text: 'Regla ' + (i + 1) }, { id: 'mp' + i, type: 'p', text: 'Texto.' }]).flat() };
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', hasTouch: true });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.addInitScript((books) => { if (!localStorage.getItem('prod.books')) localStorage.setItem('prod.books', JSON.stringify(books)); }, [reglas, titulos, muchos]);
  await p.goto('http://localhost:8123/');
  const ok = (n) => console.log('OK', n);
  const open = async (title) => { await p.click('.nav-btn[data-tab=books]'); await p.click(`.book-open:has-text("${title}")`); await p.waitForSelector('#book-page:not(.hidden)'); };
  const labels = () => p.$$eval('#book-page .dot-rail button', (bs) => bs.map((x) => x.getAttribute('aria-label')));

  await open('Libro con reglas');
  assert.deepStrictEqual(await labels(), ['Ir a Regla 1. Primera', 'Ir a Regla 2. Segunda', 'Ir a Regla 3. Tercera', 'Ir a Regla 1. Otra primera']); ok('un punto por regla, también en el capítulo 2');
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT });
  await p.click('#book-page .dot-rail button:nth-child(3)'); await p.waitForTimeout(1200);
  const top = await p.$eval('#book-page .blk[data-id="r13"]', (e) => e.getBoundingClientRect().top); assert(top > -4 && top < 200, 'la regla 3 queda arriba: ' + top);
  assert.strictEqual(await p.$eval('#book-page .dot-rail button.active', (e) => e.dataset.target), 'r13'); ok('el punto lleva a la regla y queda activo');
  await p.click('#book-back');

  await open('Libro con títulos');
  assert.deepStrictEqual(await labels(), ['Ir a Inicio', 'Ir a Final']); ok('con un solo subtítulo siguen los puntos por título, como antes');
  await p.click('#book-page .dot-rail button:nth-child(2)'); await p.waitForTimeout(1200);
  assert.strictEqual(await p.$eval('#book-page .dot-rail button.active', (e) => e.dataset.target), 'h1b'); ok('y llevan a su título');
  await p.click('#book-back');

  await open('Libro con muchas reglas');
  assert.strictEqual((await labels()).length, 30); assert(await p.locator('#book-page .dot-rail.dense').count() === 1);
  const h = await p.$eval('#book-page .dot-rail', (e) => e.getBoundingClientRect().height); assert(h <= 600, 'alto del carril: ' + h); ok('con muchas reglas los puntos se juntan y caben');
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); ok('sin scroll horizontal');
  assert.deepStrictEqual(errs, []);
  await b.close();
  console.log('todas las pruebas del carril pasan');
})().catch((e) => { console.error(e); process.exit(1); });

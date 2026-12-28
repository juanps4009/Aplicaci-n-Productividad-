// Hoja libre sin total de capítulos: desde «Capítulo N» se pasa de un capítulo escrito a otro.
// Necesita la app servida en http://localhost:8123 (ver tests/README.md).
const { chromium } = require('playwright');
const assert = require('assert');
const relleno = (t) => Array.from({ length: 8 }, (_, i) => ({ id: t + i, type: 'ul', text: 'Idea de ejemplo ' + i + '. ' + 'Texto de relleno para que haya scroll. '.repeat(3) }));
const libro = (extra) => ({ id: 'L', title: 'Libro de ejemplo', author: 'Autor', template: 'free', updatedAt: 1, ...extra });
const tres = libro({ doc: [
  { id: 'c1', type: 'h1', text: 'Capítulo 1. Primera parte', marks: [{ s: 0, e: 25, z: 2 }] }, { id: 'r1', type: 'h2', text: 'Regla 1' }, ...relleno('a'),
  { id: 'c2', type: 'h1', text: 'Capítulo 2. Segunda parte' }, ...relleno('b'),
  { id: 'c4', type: 'h1', text: 'Capítulo 4. Cuarta parte' }, ...relleno('c') ] });
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const ok = (n) => console.log('OK', n), errs = [];
  async function abrir(book, theme = 'dark') {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, colorScheme: theme, hasTouch: true });
    const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(e.message));
    await p.addInitScript((bk) => { if (!localStorage.getItem('prod.books')) localStorage.setItem('prod.books', JSON.stringify([bk])); }, book);
    await p.goto('http://localhost:8123/'); await p.click('.nav-btn[data-tab=books]'); await p.waitForSelector('#book-read .free-body');
    return p;
  }
  const nav = '#book-zone .recorrido.sin-total';
  const estado = (p) => p.$eval(nav, (n) => ({ t: n.querySelector('.cap-actual').textContent, prev: n.querySelector('[data-action=cap-prev]').disabled, next: n.querySelector('[data-action=cap-next]').disabled }));

  let p = await abrir(tres);
  assert.deepStrictEqual(await estado(p), { t: 'Capítulo 1 de 4', prev: true, next: false }); ok('sin total: «Capítulo 1 de 4» (los escritos) con flechas');
  for (const [theme, f] of [['dark', 'oscuro'], ['light', 'claro']]) if (process.env.SHOTS) {
    const q = theme === 'dark' ? p : await abrir(tres, 'light'); await q.screenshot({ path: `${process.env.SHOTS}/cap-${f}.png` }); if (q !== p) await q.context().close();
  }
  await p.click(`${nav} [data-action=cap-next]`); await p.waitForTimeout(600);
  assert.deepStrictEqual(await estado(p), { t: 'Capítulo 2 de 4', prev: false, next: false });
  let top = await p.$eval('#book-read .blk[data-id="c2"]', (e) => e.getBoundingClientRect().top); assert(top >= 0 && top <= 180, 'el capítulo 2 queda arriba: ' + top); ok('la flecha lleva al capítulo 2');
  await p.click(`${nav} [data-action=cap-next]`); await p.waitForTimeout(600);
  assert.deepStrictEqual(await estado(p), { t: 'Capítulo 4 de 4', prev: false, next: true }); ok('salta al siguiente capítulo escrito (del 2 al 4) y se detiene en el último');
  await p.click(`${nav} [data-action=cap-prev]`); await p.waitForTimeout(600); assert.strictEqual((await estado(p)).t, 'Capítulo 2 de 4'); ok('y vuelve');
  await p.evaluate(() => window.scrollTo(0, 0)); await p.waitForTimeout(300); await p.mouse.wheel(0, 1); await p.waitForTimeout(300);
  await p.evaluate(() => { const el = document.querySelector('#book-read .blk[data-id="c4"]'); window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 100); }); await p.waitForTimeout(400);
  assert.strictEqual((await estado(p)).t, 'Capítulo 4 de 4'); ok('al desplazarse a mano, «Capítulo N» sigue al capítulo que estás leyendo');
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); ok('sin scroll horizontal');
  await p.context().close();

  p = await abrir(libro({ doc: [{ id: 'x', type: 'h1', text: 'Capítulo 1' }, ...relleno('d')] }));
  assert.strictEqual(await p.locator('#book-zone .recorrido').count(), 0); ok('con un solo capítulo no hay flechas');
  await p.context().close();

  p = await abrir({ ...tres, reading: 'reading', chapter: 2, chapters: 5 });
  assert.strictEqual(await p.locator('#book-zone .tira').count(), 0); assert.strictEqual(await p.innerText('#book-zone .cap-actual'), 'Capítulo 1 de 5'); ok('con total, en el celular se lee «Capítulo 1 de 5», sin rayitas');
  await p.context().close();

  assert.deepStrictEqual(errs, []);
  await b.close();
  console.log('todas las pruebas de capítulos pasan');
})().catch((e) => { console.error(e); process.exit(1); });

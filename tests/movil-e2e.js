// Celular sin piezas fijas que tapen: abajo solo el menú (con un «+» pequeño), frase corta en Inicio,
// Rutina sin «Falta hoy», y en Resúmenes el menú y los controles se esconden al leer hacia abajo.
// Necesita la app servida en http://localhost:8123 (ver tests/README.md). Datos inventados.
const { chromium } = require('playwright'); const assert = require('assert');
const largo = 'Método de lectura: leer el capítulo una vez, subrayar una frase por página y resumirlo sin mirar el libro';
const relleno = (t, n) => Array.from({ length: n }, (_, i) => ({ id: t + i, type: 'ul', text: `Idea ${i + 1}: cuando alguien se equivoca o no piensa como nosotros, la emoción nos empuja a criticarlo, y eso genera resentimiento.` }));
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const ok = (n) => console.log('OK', n), errs = [];
  for (const width of [360, 412]) {
    const ctx = await b.newContext({ viewport: { width, height: 780 }, hasTouch: true, isMobile: true, timezoneId: 'America/Bogota', locale: 'es-CO' });
    const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(e.message));
    const leer = (k) => p.evaluate((k) => JSON.parse(localStorage.getItem(k)), k);
    await p.clock.install({ time: new Date('2026-12-23T10:00:00-05:00') });
    await p.addInitScript(({ largo, doc }) => { if (localStorage.getItem('prod.tasks')) return; const pon = (k, v) => localStorage.setItem(k, JSON.stringify(v));
      pon('prod.tab', 'home'); pon('prod.tasks', [{ id: 't', text: 'Tarea de ejemplo', priority: 'medium', due: '2026-12-23', done: false, createdAt: 1, reminders: [] }]);
      pon('prod.routine', [{ id: 'i:l', kind: 'item', text: largo, freq: 'daily', days: [], order: 0, createdAt: 1 }]);
      pon('prod.books', [{ id: 'L', title: 'Un libro de ejemplo con un título bastante largo para probar', author: 'Autora', template: 'free', reading: 'reading', chapter: 2, createdAt: 1, updatedAt: 1, doc }]); },
      { largo, doc: [{ id: 'c1', type: 'h1', text: 'Capítulo 1. Primera parte', marks: [{ s: 0, e: 25, z: 2 }] }, { id: 'r1', type: 'h2', text: 'Regla 1. Una regla', marks: [{ s: 0, e: 18, z: 1, c: '#9333ea' }] }, ...relleno('a', 6),
        { id: 'c2', type: 'h1', text: 'Capítulo 2. Segunda parte' }, { id: 'r2', type: 'h2', text: 'Regla 1. Otra regla' }, ...relleno('b', 8)] });
    await p.goto('http://localhost:8123/');

    // abajo solo el menú: el «+» es pequeño, va dentro de la franja del menú y no hay más piezas fijas
    const fab = await p.locator('#qc-fab').boundingBox(), nav = await p.locator('.bottom-nav').boundingBox();
    assert(fab.width <= 48 && fab.height <= 48 && fab.y >= nav.y - 1, 'el «+» va dentro de la franja del menú');
    const ultimo = await p.$eval('.bottom-nav .nav-btn:last-child', (e) => e.getBoundingClientRect().right); assert(ultimo <= fab.x, 'el «+» no tapa «Resúmenes»');
    const fijos = await p.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => { const s = getComputedStyle(e); return (s.position === 'fixed' || s.position === 'sticky') && e.offsetParent !== null && e.getBoundingClientRect().bottom >= innerHeight - 2 && !e.closest('.bottom-nav') && e.id !== 'qc-fab'; }).map((e) => e.id || e.className));
    assert.deepStrictEqual(fijos, []); ok(`${width} px: abajo solo el menú y un «+» pequeño que no tapa nada`);

    // el «+» abre el campo, entiende la frase y al guardar se esconde
    await p.tap('#qc-fab'); assert(await p.isVisible('#qc-input')); await p.fill('#qc-input', 'mañana llamar a Ana sobre el contrato !!'); await p.click('#qc-save');
    await p.waitForTimeout(300); assert(!(await p.isVisible('#qc-input'))); const nueva = (await leer('prod.tasks')).find((t) => /llamar a ana/i.test(t.text));
    assert(nueva && nueva.due === '2026-12-24' && nueva.priority === 'high', 'entiende «mañana» y «!!»'); ok('«+» abre el campo, entiende frases y signos, y se esconde al guardar');
    await p.tap('#qc-fab'); await p.keyboard.press('Escape'); await p.waitForTimeout(200); assert(!(await p.isVisible('#qc-input'))); ok('al cerrar, el campo se esconde');

    await p.tap('.nav-btn[data-tab=home]'); // al guardar, «Anotar» lleva a donde quedó la tarea
    // Inicio: una sola frase corta (dos líneas como máximo) que lleva al resumen; nada se monta sobre la semana
    const f = await p.$eval('.frase.corta span', (e) => ({ h: e.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(e).lineHeight), bottom: e.closest('.leer').getBoundingClientRect().bottom }));
    const sem = await p.$eval('.semana', (e) => e.getBoundingClientRect().top);
    assert(f.h <= f.lh * 2 + 1 && f.bottom <= sem + 1); assert.strictEqual(await p.locator('.ultimo').count(), 0); ok('Inicio: frase de dos líneas como máximo, sin montarse sobre la semana');
    await p.tap('.frase.corta'); assert.strictEqual(await p.getAttribute('body', 'data-tab'), 'books'); ok('tocar la frase abre el resumen');

    // Resúmenes: títulos más pequeños y, al leer hacia abajo, se esconden el menú y los controles; al subir vuelven
    const t = await p.evaluate(() => ['c1', 'r1'].map((id) => { const el = document.querySelector(`#book-read .blk[data-id="${id}"] .rt`); return parseFloat(getComputedStyle(el).fontSize); }));
    assert(t[0] <= 20.5 && t[1] <= 17.5 && t[0] > t[1], 'títulos: ' + t); ok('títulos de capítulo y regla más pequeños, el capítulo sigue más grande');
    await p.evaluate(() => window.scrollTo(0, 300)); await p.waitForTimeout(80); await p.evaluate(() => window.scrollTo(0, 700)); await p.waitForTimeout(400);
    assert(await p.evaluate(() => document.body.classList.contains('leyendo'))); const navY = await p.locator('.bottom-nav').boundingBox(); assert(navY.y >= 780 - 2, 'menú escondido');
    await p.evaluate(() => window.scrollTo(0, 600)); await p.waitForTimeout(400); assert(!(await p.evaluate(() => document.body.classList.contains('leyendo')))); ok('al leer se esconden menú y controles; al subir un poco, vuelven');
    assert(await p.locator('#book-read .dot-rail button').count() >= 2); const rail = await p.locator('#book-read .dot-rail').boundingBox(), txt = await p.locator('#book-read .doc').boundingBox(); assert(rail.x >= txt.x + txt.width - 1); ok('los puntos por regla se quedan, al lado del texto');

    // Rutina: sin «Falta hoy»; se marca tocando la casilla de hoy; nombre largo en una línea, completo al tocarlo
    await p.evaluate(() => window.scrollTo(0, 0)); await p.tap('.nav-btn[data-tab=routine]'); assert.strictEqual(await p.locator('.falta-hoy').count(), 0);
    await p.tap('.rt-fila .rt-chk'); assert.strictEqual(await p.getAttribute('.rt-fila .rt-chk', 'aria-checked'), 'true'); assert((await leer('prod.routine')).some((r) => r.id === 'p:2026-12-23' && r.done['i:l'])); ok('Rutina: se marca tocando la casilla de hoy con el dedo');
    const n1 = await p.$eval('.rt-nombre', (e) => e.getBoundingClientRect().height); await p.tap('.rt-nombre'); const n2 = await p.$eval('.rt-nombre', (e) => e.getBoundingClientRect().height);
    assert(n2 > n1 * 1.5 && (await p.getAttribute('.rt-nombre', 'aria-expanded')) === 'true'); ok('nombre largo en una línea; al tocarlo se ve completo');
    const fin = await p.$eval('.rt-lista', (e) => e.getBoundingClientRect().bottom); assert(fin <= 780 - 54, 'la rutina se ve sin desplazarse'); ok('Rutina en lista: todo a la vista, sin barras altas');
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); ok('sin desplazamiento lateral');
    await ctx.close();
  }
  // en el computador no cambia nada
  const ctx = await b.newContext({ viewport: { width: 1366, height: 800 } }); const p = await ctx.newPage(); await p.goto('http://localhost:8123/');
  assert((await p.locator('#qc-fab').boundingBox() || { width: 0 }).width > 48 || !(await p.isVisible('#qc-fab'))); assert.strictEqual(await p.$eval('.bottom-nav', (e) => getComputedStyle(e).transform), 'none'); ok('computador: sin cambios');
  await ctx.close();
  assert.deepStrictEqual(errs, []); await b.close(); console.log('movil-e2e: todo OK');
})().catch((e) => { console.error('FALLO', e.message); process.exit(1); });

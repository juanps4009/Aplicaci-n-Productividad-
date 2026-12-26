// Rutina «Hoy primero»: casilla de hoy, siete puntos por hábito, lo que no toca al final, nombre y semana al tocarlo.
// Necesita la app servida en http://localhost:8123. Datos inventados.
const { chromium } = require('playwright'); const assert = require('assert');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const ok = (n) => console.log('OK', n), errs = [];
  for (const v of ['celular']) {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, timezoneId: 'America/Bogota' });
    const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(e.message));
    const leer = () => p.evaluate(() => JSON.parse(localStorage.getItem('prod.routine')));
    await p.clock.install({ time: new Date('2026-12-23T10:00:00-05:00') });
    await p.addInitScript((v) => { if (localStorage.getItem('prod.routine')) return;
      const it = (id, text, freq, days, o) => ({ id, kind: 'item', text, freq, days, order: o, createdAt: 1 });
      localStorage.setItem('prod.routine', JSON.stringify([it('i:l', 'Un hábito con un nombre largo que no cabe en una sola línea del celular', 'daily', [], 0), it('i:x', 'Solo lunes', 'daily', [1], 1), it('i:s', 'Semanal', 'weekly', [], 2)])); }, v);
    await p.goto('http://localhost:8123/'); await p.tap('.nav-btn[data-tab=routine]');
    assert.strictEqual(await p.locator('.tecla, .falta-hoy').count(), 0); assert.strictEqual(await p.innerText('#page-title'), '0 de 1 hoy'); ok(`${v}: sin barras ni «Falta hoy»; se conserva el avance`);
    const marcar = '.rt-fila[data-id="i:l"] .rt-chk';
    const caja = await p.locator(marcar).boundingBox(); assert(caja.width >= 44 && caja.height >= 44, 'zona de toque ' + JSON.stringify(caja));
    await p.tap(marcar); assert.strictEqual(await p.getAttribute(marcar, 'aria-checked'), 'true'); assert((await leer()).some((r) => r.id === 'p:2026-12-23' && r.done['i:l'])); assert.strictEqual(await p.innerText('#page-title'), '1 de 1 hoy'); ok(`${v}: se marca hoy con el dedo (zona de 44 px)`);
    await p.tap('.rt-fila[data-id="i:s"] .rt-chk'); assert((await leer()).some((r) => r.id === 'p:2026-W52' && r.done['i:s'])); ok(`${v}: lo semanal también se marca`);
    assert.strictEqual(await p.locator('.rt-aparte').innerText(), 'Hoy no toca'); assert(await p.locator('.rt-fila.apagada[data-id="i:x"]').count() === 1); ok('lo que hoy no toca va al final, apagado');
    assert.strictEqual(await p.locator('.rt-fila[data-id="i:l"] .rt-puntos i').count(), 7); ok('siete puntos con la semana debajo del nombre');
    const n = '.rt-fila[data-id="i:l"] .rt-nombre', h1 = (await p.locator(n).boundingBox()).height; await p.tap(n); assert((await p.locator(n).boundingBox()).height > h1 * 1.5); ok('nombre en una línea, completo al tocarlo');
    const lunes = '.rt-fila[data-id="i:l"] .rt-semana [data-date="2026-12-21"]', c = await p.locator(lunes).boundingBox(); assert(c.width >= 44 && c.height >= 44, 'día ' + JSON.stringify(c));
    await p.tap(lunes); assert((await leer()).some((r) => r.id === 'p:2026-12-21' && r.done['i:l'])); assert.strictEqual(await p.getAttribute(lunes, 'aria-checked'), 'true'); ok('al abrirlo, un día pasado se corrige tocándolo (44 px)');
    await p.tap('[data-action=rt-week-prev]'); assert((await p.innerText('#routine-week-label')).includes('14')); await p.tap('[data-action=rt-edit]'); assert(await p.locator('.orden').count() === 1); ok(`${v}: cambiar de semana y Editar siguen`);
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await ctx.close();
  }
  assert.deepStrictEqual(errs, []); await b.close(); console.log('rutina-hoy-e2e: todo OK');
})().catch((e) => { console.error('FALLO', e.message); process.exit(1); });

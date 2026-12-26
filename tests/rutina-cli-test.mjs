// Programa de escritorio (herramientas/rutina.mjs) contra el código real del servidor sobre una base simulada.
// Comprueba que Claude puede leer y cambiar la rutina y que todo viaja cifrado como registros «books» con id "rt:…".
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import worker from '../worker/index.js';
import { run } from '../herramientas/rutina.mjs';

const require = createRequire(import.meta.url);
const Sync = require('../sync.js'), Routine = require('../routine.js');
const ok = (m) => console.log('OK', m);

function mockD1() { const db = new DatabaseSync(':memory:');
  const mk = (sql) => { let args = []; const o = { bind(...a){args=a;return o;}, async run(){db.prepare(sql).run(...args);return {success:true};}, async all(){return {results:db.prepare(sql).all(...args)};}, async first(){return db.prepare(sql).get(...args)??null;}, _run(){db.prepare(sql).run(...args);} }; return o; };
  return { prepare: mk, async batch(list){ for (const s of list) s._run(); return []; }, raw: db }; }
const env = { DB: mockD1() };
const SERVER = 'https://avisos.test';
const code = Sync.makeCode(crypto.getRandomValues(new Uint8Array(20)));
let clock = new Date(2026, 9, 7, 10, 0, 0).getTime(); // miércoles 7 de octubre de 2026
const base = { code, server: SERVER, now: () => clock, fetch: (url, init) => { worker._test.resetRate(); return worker.fetch(new Request(url, init), env); } };
const cli = (...argv) => run(argv, base);
const rows = () => env.DB.raw.prepare('SELECT id, col, deleted, data FROM records ORDER BY id').all();
const tmp = mkdtempSync(join(tmpdir(), 'rutina-'));

// ---- añadir y ver
assert((await cli('ver')).includes('_Sin pendientes diarios._'));
let out = await cli('agregar', 'Hacer', 'resumen', 'del', 'libro'); assert(/Añadido i:\w+: Hacer resumen del libro \(diaria\)/.test(out) && out.includes('Guardado en el servidor'));
out = await cli('agregar', 'Revisar oportunidades', '--frecuencia', 'diaria', '--dias', 'lunes, miércoles y viernes'); assert(out.includes('lunes, miércoles, viernes'));
await cli('agregar', 'Planear la semana', '--frecuencia', 'semanal'); await cli('agregar', 'Pagar cuentas', '--frecuencia', 'mensual');
out = await cli('ver'); assert(out.includes('semana 2026-W41 (5–11 oct)') && out.includes('| Hacer resumen del libro |') && out.includes('- [ ] Planear la semana') && out.includes('- [ ] Pagar cuentas'));
assert.strictEqual(rows().length, 4); assert(rows().every((r) => r.col === 'books' && r.id.startsWith('rt:i:') && r.data.startsWith('e1:')));
assert(!/resumen|oportunidades|Planear|Pagar/.test(rows().map((r) => r.data).join('|'))); ok('agregar y ver; el servidor solo guarda registros «books» cifrados con id rt:…');

// ---- marcar por texto o por id, hoy u otra fecha
clock += 1000; out = await cli('marcar', 'resumen'); assert(out.includes('Marcado «Hacer resumen del libro» (2026-10-07)'));
clock += 1000; await cli('marcar', 'oportunidades', '--fecha', '2026-10-05'); clock += 1000; await cli('marcar', 'Planear');
out = await cli('ver'); assert(out.includes('| Hacer resumen del libro | – | – | ✓ |') && out.includes('- [x] Planear la semana'));
assert(/\| Revisar oportunidades _\(lunes, miércoles, viernes\)_ \| – \| – \| · \|/.test(out)); // el lunes aún no existía el pendiente; hoy sigue sin marcar
clock += 1000; await cli('desmarcar', 'Planear'); assert((await cli('ver')).includes('- [ ] Planear la semana'));
const json = JSON.parse(await cli('ver', '--json')); assert.strictEqual(json.hoy, '2026-10-07'); assert.strictEqual(json.items.length, 4); assert.strictEqual(json.daily[0].cells[2], 'done');
ok('marcar y desmarcar (por texto o id, con fecha); salida en Markdown y en JSON');

// ---- editar, quitar y errores claros
clock += 1000; out = await cli('editar', 'Pagar', '--texto', 'Pagar servicios', '--frecuencia', 'semanal'); assert(out.includes('Pagar servicios (semanal)'));
clock += 1000; out = await cli('quitar', 'Pagar servicios'); assert(out.includes('Quitado')); assert.strictEqual(rows().filter((r) => r.deleted && !r.id.includes('p:')).length, 1); assert.strictEqual(JSON.parse(await cli('ver', '--json')).items.length, 3);
await assert.rejects(cli('marcar', 'no existe'), /No hay ningún pendiente/); await assert.rejects(cli('marcar', 'r'), /coincide con varios/); await assert.rejects(cli('agregar', 'x', '--frecuencia', 'anual'), /Frecuencia desconocida/);
await assert.rejects(cli('agregar', 'x', '--dias', 'lunes,festivo'), /Día desconocido/); await assert.rejects(cli('marcar', 'resumen', '--fecha', 'ayer'), /Fecha inválida/); await assert.rejects(cli('bailar'), /Orden desconocida/);
ok('editar y quitar; los errores se explican en español');

// ---- comentario semanal
writeFileSync(join(tmp, 'c.md'), 'Vas bien con los resúmenes.\r\nFalta constancia en oportunidades.\n');
clock += 1000; out = await cli('comentario', '--archivo', join(tmp, 'c.md')); assert(out.includes('Comentario de la semana 2026-W41 guardado'));
assert((await cli('ver')).includes('Vas bien con los resúmenes.\nFalta constancia en oportunidades.'));
clock += 1000; await cli('comentario', '--semana', '2026-W40', '--texto', 'Semana anterior.'); assert((await cli('ver', '--semana', '2026-W40')).includes('Semana anterior.'));
clock += 1000; await cli('comentario', '--semana', '2026-W40', '--texto', ''); assert((await cli('ver', '--semana', '2026-W40')).includes('_Sin comentario todavía._'));
await assert.rejects(cli('comentario'), /Falta --archivo o --texto/); await assert.rejects(cli('comentario', '--semana', '41', '--texto', 'x'), /Semana inválida/);
ok('comentario de la semana: desde archivo o texto, otra semana, y quitarlo');

// ---- importar la lista que arme el Proyecto (formato de RUTINA-GUIA.md) y exportar
writeFileSync(join(tmp, 'rutina.json'), '\uFEFF' + JSON.stringify({ rutina: [
  { texto: 'Hacer resumen del libro', frecuencia: 'diaria', dias: ['lunes', 'martes', 'miércoles', 'jueves', 'viernes'] },
  { texto: 'Leer 20 páginas', frecuencia: 'diaria' }, { texto: 'Revisar finanzas', frecuencia: 'mensual' },
] }));
clock += 1000; out = await cli('importar', join(tmp, 'rutina.json')); assert(out.includes('2 añadido(s), 1 cambiado(s)') && out.includes('5 pendiente(s)'));
const exp = JSON.parse(await cli('exportar')); assert.strictEqual(exp.rutina.length, 5); assert.deepStrictEqual(exp.rutina.find((x) => x.texto === 'Hacer resumen del libro').dias, ['lunes', 'martes', 'miércoles', 'jueves', 'viernes']);
assert((await cli('ver')).includes('| Hacer resumen del libro _(lunes a viernes)_ | – | – | ✓ |')); // importar no borra lo ya marcado
clock += 1000; out = await cli('importar', join(tmp, 'rutina.json'), '--reemplazar'); assert(out.includes('0 añadido(s), 0 cambiado(s), 2 quitado(s)') && out.includes('3 pendiente(s)'));
writeFileSync(join(tmp, 'mal.json'), '{ "rutina": [ { "frecuencia": "diaria" } ] }'); await assert.rejects(cli('importar', join(tmp, 'mal.json')), /no tiene texto/);
assert((await cli('importar', join(tmp, 'rutina.json'))).includes('No había nada que cambiar'));
ok('importar (sin duplicar, conserva las marcas, --reemplazar) y exportar');

// ---- lo que hace la app también lo ve el programa: otro dispositivo marca un pendiente
const key = await Sync.deriveKey(code), space = await Sync.spaceId(code);
const pid = 'rt:p:2026-10-07', item = JSON.parse(await cli('ver', '--json')).items.find((x) => x.text === 'Leer 20 páginas');
const prev = JSON.parse(await Sync.decryptText(key, rows().find((r) => r.id === pid).data, pid + '|books'));
const rec = { ...prev, done: { ...prev.done, [item.id]: clock }, updatedAt: clock + 5000 };
await base.fetch(SERVER + '/space/sync', { method: 'POST', body: JSON.stringify({ space, since: 0, records: [{ id: pid, col: 'books', updatedAt: rec.updatedAt, deleted: 0, data: await Sync.encryptText(key, JSON.stringify(rec), pid + '|books') }] }) });
assert((await cli('ver')).includes('| Leer 20 páginas | – | – | ✓ |'));
// …y lo que el programa escribe después gana aunque su reloj vaya atrasado (sello siempre mayor que el del servidor)
out = await cli('desmarcar', 'Leer'); assert(out.includes('Desmarcado')); assert((await cli('ver')).includes('| Leer 20 páginas | – | – | · |'));
ok('convive con la app: ve lo marcado en otro dispositivo y sus cambios no se pierden por el reloj');

// ---- tareas: Claude puede añadir a «Pendientes»; se guardan como registros «tasks» con la forma que usa la app
clock += 1000; out = await cli('tarea', 'agregar', 'Enviar', 'hoja', 'de', 'vida', '--prioridad', 'alta', '--vence', '2026-10-09'); assert(out.includes('Tarea añadida: Enviar hoja de vida (prioridad alta, vence 2026-10-09)') && out.includes('Guardado en el servidor'));
const trows = rows().filter((r) => r.col === 'tasks'); assert.strictEqual(trows.length, 1); assert(trows[0].data.startsWith('e1:') && !trows[0].id.startsWith('rt:'));
const task = JSON.parse(await Sync.decryptText(key, trows[0].data, trows[0].id + '|tasks'));
assert.deepStrictEqual({ id: task.id, text: task.text, done: task.done, priority: task.priority, due: task.due, reminders: task.reminders, doc: task.doc }, { id: trows[0].id, text: 'Enviar hoja de vida', done: false, priority: 'high', due: '2026-10-09', reminders: [], doc: [] });
await assert.rejects(cli('tarea', 'agregar'), /Falta el texto/); await assert.rejects(cli('tarea', 'agregar', 'x', '--prioridad', 'urgente'), /Prioridad desconocida/); await assert.rejects(cli('tarea', 'agregar', 'x', '--vence', 'mañana'), /vencimiento inválida/); await assert.rejects(cli('tarea', 'borrar', 'x'), /se puede: tarea agregar/); await assert.rejects(cli('tarea', 'quitar'), /Falta el id/); await assert.rejects(cli('tarea', 'quitar', 'no-existe'), /ninguna tarea con el id/);
clock += 1000; await cli('marcar', 'resumen'); assert.strictEqual(rows().filter((r) => r.col === 'tasks').length, 1); // cambiar la rutina no toca ni duplica las tareas
ok('tarea agregar: crea una tarea cifrada con la misma forma que la app');
clock += 1000; await cli('tarea', 'agregar', 'Tarea', 'para', 'borrar');
{ const extra = rows().find((r) => r.col === 'tasks' && r.id !== trows[0].id);
  clock += 1000; out = await cli('tarea', 'quitar', extra.id); assert(out.includes('Tarea quitada') && out.includes('Tarea para borrar') && out.includes('Guardado en el servidor'));
  const after = rows().find((r) => r.id === extra.id); assert.strictEqual(after.deleted, 1); assert.strictEqual(after.data, '');
  assert.strictEqual(rows().find((r) => r.id === trows[0].id).deleted, 0); // las demás tareas no se tocan
  const left = JSON.parse(await cli('hoy', '--json')).tareas.map((t) => t.texto); assert.deepStrictEqual(left, ['Enviar hoja de vida']); }
ok('tarea quitar: sube el borrado (deleted: 1) solo de esa tarea y ya no sale en «hoy»');

// ---- oportunidades: agregar sin duplicar, cambiar estado, editar, quitar
clock += 1000; out = await cli('oportunidad', 'agregar', 'Redactor remoto de fin de semana', '--enlace', 'https://empleos.example.com/oferta/1', '--cierra', '2026-10-09', '--fuente', 'Radar', '--nota', 'Pago por artículo');
assert(/Oportunidad añadida o:\w+: Redactor remoto de fin de semana \(por revisar, cierra 2026-10-09\)/.test(out));
clock += 1000; out = await cli('oportunidad', 'agregar', 'La misma oferta otra vez', '--enlace', 'https://EMPLEOS.example.com/oferta/1/'); assert(out.includes('Ya estaba') && out.includes('No había nada que cambiar'));
clock += 1000; await cli('oportunidad', 'agregar', 'Asistente virtual', '--estado', 'apliqué');
out = await cli('oportunidades'); assert(out.includes('1 por revisar · 1 aplicadas') && out.includes('**Redactor remoto de fin de semana** — Por revisar — Cierra en 2 días · 9 oct') && out.includes('Origen: Radar') && out.includes('Nota: Pago por artículo'));
clock += 1000; out = await cli('oportunidad', 'estado', 'Redactor', 'me', 'respondieron'); assert(out.includes('(me respondieron, cierra 2026-10-09)'));
clock += 1000; await cli('oportunidad', 'estado', 'https://empleos.example.com/oferta/1', 'descartada');
assert(!(await cli('oportunidades')).includes('Redactor')); assert((await cli('oportunidades', '--todas')).includes('**Redactor remoto de fin de semana** — Descartada'));
clock += 1000; out = await cli('oportunidad', 'editar', 'Asistente', '--cierra', '2026-10-08', '--estado', 'por revisar', '--enlace', 'https://x.example.com/a'); assert(out.includes('(por revisar, cierra 2026-10-08)'));
await assert.rejects(cli('oportunidad', 'agregar', 'x', '--enlace', 'javascript:alert(1)'), /Enlace inválido/); await assert.rejects(cli('oportunidad', 'estado', 'Asistente', 'contratado'), /Estado desconocido/);
await assert.rejects(cli('oportunidad', 'estado', 'nadie', 'apliqué'), /No hay ninguna oportunidad/); await assert.rejects(cli('oportunidad', 'agregar'), /Falta el título/); await assert.rejects(cli('oportunidad', 'archivar', 'x'), /agregar, estado, editar o quitar/);
const orow = rows().filter((r) => r.id.startsWith('rt:o:')); assert.strictEqual(orow.length, 2); assert(orow.every((r) => r.col === 'books' && r.data.startsWith('e1:'))); assert(!/Redactor|Asistente|empleos\.example/.test(rows().map((r) => r.data).join('|')));
ok('oportunidades: agregar (sin duplicar por enlace), estados, editar; viajan cifradas como «books» rt:o:…');

// ---- «hoy»: lo que Claude lee en sus resúmenes programados
const hoy = JSON.parse(await cli('hoy', '--json'));
assert.strictEqual(hoy.hoy, '2026-10-07'); assert.deepStrictEqual(hoy.tareas.map((t) => [t.texto, t.prioridad, t.vence, t.vencida]), [['Enviar hoja de vida', 'high', '2026-10-09', false]]);
assert.deepStrictEqual([hoy.rutina.hechos, hoy.rutina.total, hoy.rutina.diarios.length, hoy.rutina.mensuales.length], [1, 3, 2, 1]); assert.strictEqual(hoy.semana.semana, '2026-W41'); assert.strictEqual(hoy.semana.dias.length, 7); assert.strictEqual(hoy.semana.dias[2].estado, 'today');
assert.deepStrictEqual(hoy.oportunidades.cuenta, { review: 1, applied: 0, replied: 0, discarded: 1, total: 2 }); assert.deepStrictEqual(hoy.oportunidades.cierranPronto.map((o) => [o.titulo, o.enlace, o.cierre]), [['Asistente virtual', 'https://x.example.com/a', 'Cierra mañana · 8 oct']]);
out = await cli('hoy'); assert(out.includes('# Hoy — miércoles 2026-10-07') && out.includes('## Tareas pendientes (1)') && out.includes('- [alta] Enviar hoja de vida — vence 2026-10-09') && out.includes('## Rutina de hoy (1 de 3)') && out.includes('- [x] Hacer resumen del libro') && out.includes('- Asistente virtual — Cierra mañana · 8 oct — https://x.example.com/a'));
clock += 3 * 86400000; assert((await cli('hoy')).includes('vence 2026-10-09 (VENCIDA)')); clock -= 3 * 86400000;
clock += 1000; out = await cli('oportunidad', 'quitar', 'Asistente'); assert(out.includes('Oportunidad quitada: Asistente virtual')); assert.strictEqual(JSON.parse(await cli('oportunidades', '--todas', '--json')).oportunidades.length, 1);
ok('hoy: tareas pendientes, rutina del día, semana y oportunidades que cierran pronto (Markdown y JSON)');

// ---- el código: variable de entorno PENDIENTES_CODIGO o archivo local; nunca se imprime; con otro código no se ve nada
const sinCodigo = { ...base, code: undefined, envCode: '' };
await assert.rejects(run(['ver'], { ...sinCodigo, codeFile: join(tmp, 'no-existe.txt') }), /Falta tu código de sincronización[\s\S]*PENDIENTES_CODIGO/);
writeFileSync(join(tmp, 'malo.txt'), 'hola'); await assert.rejects(run(['ver'], { ...sinCodigo, codeFile: join(tmp, 'malo.txt') }), /no contiene un código válido/);
writeFileSync(join(tmp, 'bueno.txt'), '  ' + Sync.formatCode(code).toLowerCase() + '\r\n'); assert((await run(['revisar'], { ...sinCodigo, codeFile: join(tmp, 'bueno.txt') })).includes('3 pendiente(s) y hay 1 oportunidad(es)'));
assert((await run(['revisar'], { ...sinCodigo, envCode: Sync.formatCode(code), codeFile: join(tmp, 'malo.txt') })).includes('3 pendiente(s)')); // la variable de entorno manda sobre el archivo
await assert.rejects(run(['ver'], { ...sinCodigo, envCode: 'no-es-un-codigo', codeFile: join(tmp, 'bueno.txt') }), /PENDIENTES_CODIGO no contiene un código válido/);
const otro = Sync.makeCode(crypto.getRandomValues(new Uint8Array(20))); assert((await run(['ver'], { ...base, code: otro })).includes('_Sin pendientes diarios._')); assert((await run(['oportunidades', '--todas'], { ...base, code: otro })).includes('_No hay oportunidades._'));
for (const a of [['ver'], ['revisar'], ['exportar'], ['hoy'], ['oportunidades']]) assert(!(await cli(...a)).includes(code) && !(await cli(...a)).includes(Sync.formatCode(code)));
assert((await run(['ayuda'], {})).includes('node herramientas/rutina.mjs') && (await run(['ayuda'], {})).includes('PENDIENTES_CODIGO'));
ok('el código se toma de PENDIENTES_CODIGO o del archivo local, se valida y nunca se imprime; con otro código no se ve nada');

// ---- resúmenes de libros (datos de ejemplo): la app guarda cada libro como un registro «books» con su id (sin «rt:»)
{
  const RT = require('../richtext.js');
  const { parseDoc, formatDoc, parseInline } = await import('../herramientas/resumen-texto.mjs');
  const appBook = async (b) => { await base.fetch(SERVER + '/space/sync', { method: 'POST', body: JSON.stringify({ space, since: 0, records: [{ id: b.id, col: 'books', updatedAt: b.updatedAt, deleted: 0, data: await Sync.encryptText(key, JSON.stringify(b), b.id + '|books') }] }) }); };
  const bookRow = async (id) => { const r = rows().find((x) => x.id === id); return r.deleted ? null : JSON.parse(await Sync.decryptText(key, r.data, id + '|books')); };
  // libros que ya estaban en la app: uno libre con texto, uno por bloques con cuadros llenos y uno por bloques vacío
  const libre = { id: 'bk1', title: 'Libro de prueba', author: 'Autora Uno', template: 'free', ideas: '', notes: '', quotes: '', conclusion: '', collapsed: false, reading: 'reading', chapter: 2,
    doc: [{ id: 'd1', type: 'h1', text: 'Capítulo 1' }, { id: 'd2', type: 'p', text: 'Idea vieja', marks: [{ s: 0, e: 4, b: 1 }] }], updatedAt: clock };
  const bloques = { id: 'bk2', title: 'Otro libro', author: 'Autor Dos', template: 'blocks', ideas: 'Una idea', notes: '', quotes: '', conclusion: '', doc: [], updatedAt: clock };
  const vacio = { id: 'bk3', title: 'Libro vacío por bloques', author: '', template: 'blocks', ideas: '', notes: '', quotes: '', conclusion: '', doc: [], updatedAt: clock };
  for (const b of [libre, bloques, vacio]) await appBook(b);
  const before = rows().length, rutinaAntes = await cli('exportar'), opAntes = await cli('oportunidades', '--todas', '--json'), tareasAntes = JSON.parse(await cli('hoy', '--json')).tareas;

  // el formato: bloques, negrita, colores, resaltado, subrayado, tamaños, alineación y signos escapados; ida y vuelta sin pérdidas
  const muestra = ['# Capítulo 2 {centro}', '## Ideas', 'Texto con **negrita**, [rojo grande]{rojo grande} y [marcado]{resaltado=amarillo subrayado=#123456}.',
    '- Lista con [**neg** morada]{morado}', '> Una cita {derecha}', '\\- no es lista', 'Signos \\* \\[ \\] \\{ \\} \\\\ y [chico]{pequeño} [enorme]{tamaño=enorme}', ''].join('\r\n');
  const doc = parseDoc(muestra);
  assert.deepStrictEqual(doc.map((b) => b.type), ['h1', 'h2', 'p', 'ul', 'quote', 'p', 'p']);
  assert.deepStrictEqual(doc[0], { type: 'h1', text: 'Capítulo 2', align: 'center' }); assert.strictEqual(doc[4].align, 'right');
  assert.deepStrictEqual(doc[2].marks, [{ s: 10, e: 17, b: 1 }, { s: 19, e: 30, c: '#dc2626', z: 1 }, { s: 33, e: 40, h: '#ca8a04', u: '#123456' }]);
  assert.deepStrictEqual(doc[3].marks, [{ s: 10, e: 13, b: 1, c: '#9333ea' }, { s: 13, e: 20, c: '#9333ea' }]);
  assert.strictEqual(doc[5].text, '- no es lista'); assert.strictEqual(doc[6].text, 'Signos * [ ] { } \\ y chico enorme');
  assert.deepStrictEqual(doc[6].marks, [{ s: 21, e: 26, z: -1 }, { s: 27, e: 33, z: 2 }]);
  assert.deepStrictEqual(parseDoc(formatDoc(doc)), doc); // lo que se lee de vuelta es lo mismo que se guardó
  doc.forEach((b) => assert.deepStrictEqual(RT.clean(b.text, b.marks), b.marks || [])); // tramos válidos para la app
  assert.throws(() => parseInline('**sin cerrar'), /negrita/); assert.throws(() => parseInline('[x]{fucsia}'), /color desconocido/);
  assert.throws(() => parseInline('[x]{tamaño=gigante}'), /tamaño desconocido/); assert.throws(() => parseInline('[x] sin formato'), /falta el formato/);

  // agregar a un libro libre: el texto va al final, lo anterior y los demás campos (lectura, autor) no cambian
  writeFileSync(join(tmp, 'resumen.md'), muestra);
  clock += 1000; out = await cli('resumen', 'agregar', '--libro', 'libro de prueba', '--archivo', join(tmp, 'resumen.md'));
  assert(out.includes('Agregado al final de «Libro de prueba»: 7 bloque(s); ahora tiene 9') && out.includes('Guardado en el servidor'));
  let b1 = await bookRow('bk1');
  assert.deepStrictEqual(b1.doc.slice(0, 2), libre.doc); assert.deepStrictEqual(b1.doc.slice(2).map(({ id, ...x }) => x), doc);
  assert(b1.doc.every((x) => x.id) && new Set(b1.doc.map((x) => x.id)).size === 9);
  assert.strictEqual(b1.template, 'free'); assert.strictEqual(b1.author, 'Autora Uno'); assert.strictEqual(b1.reading, 'reading'); assert.strictEqual(b1.chapter, 2); assert(b1.updatedAt > libre.updatedAt);
  assert.strictEqual(rows().length, before); // no crea registros nuevos…
  assert.deepStrictEqual(await bookRow('bk2'), bloques); assert.deepStrictEqual(await bookRow('bk3'), vacio); // …ni toca los otros libros
  // leerlo de vuelta
  out = await cli('resumen', 'ver', '--libro', 'Libro de prueba');
  assert(out.startsWith('Libro de prueba — Autora Uno (plantilla libre, 9 bloque(s))') && out.includes('# Capítulo 1\n**Idea** vieja\n# Capítulo 2 {centro}') && out.includes('[rojo grande]{rojo grande}'));
  const vj = JSON.parse(await cli('resumen', 'ver', '--libro', 'Libro de prueba', '--json')); assert.strictEqual(vj.plantilla, 'libre'); assert.strictEqual(vj.bloques.length, 9);
  clock += 1000; await cli('resumen', 'agregar', '--libro', 'Libro de prueba', '--texto', 'Otra línea'); assert.strictEqual((await bookRow('bk1')).doc.at(-1).text, 'Otra línea');

  // libro nuevo: se crea con título, autor y plantilla libre
  clock += 1000; out = await cli('resumen', 'agregar', '--libro', 'Libro nuevo de ejemplo', '--autor', 'Autor Tres', '--texto', '## Parte 1');
  assert(out.includes('Resumen nuevo: «Libro nuevo de ejemplo» — Autor Tres (plantilla libre) con 1 bloque(s).'));
  const nr = rows().filter((r) => r.col === 'books' && !r.id.startsWith('rt:') && !['bk1', 'bk2', 'bk3'].includes(r.id)); assert.strictEqual(nr.length, 1); assert(nr[0].data.startsWith('e1:'));
  const nb = await bookRow(nr[0].id);
  assert.deepStrictEqual({ title: nb.title, author: nb.author, template: nb.template, ideas: nb.ideas, notes: nb.notes, quotes: nb.quotes, conclusion: nb.conclusion, collapsed: nb.collapsed },
    { title: 'Libro nuevo de ejemplo', author: 'Autor Tres', template: 'free', ideas: '', notes: '', quotes: '', conclusion: '', collapsed: false });
  assert.deepStrictEqual(nb.doc.map(({ id, ...x }) => x), [{ type: 'h2', text: 'Parte 1' }]);

  // por bloques: vacío pasa a libre; con cuadros escritos no se cambia sin --forzar-libre (y los cuadros se conservan)
  clock += 1000; out = await cli('resumen', 'agregar', '--libro', 'Libro vacío por bloques', '--autor', 'Autora Cuatro', '--texto', 'Hola');
  assert(out.includes('pasó a la plantilla libre') && out.includes('autor: Autora Cuatro'));
  const b3 = await bookRow('bk3'); assert.strictEqual(b3.template, 'free'); assert.strictEqual(b3.author, 'Autora Cuatro');
  await assert.rejects(cli('resumen', 'agregar', '--libro', 'Otro libro', '--texto', 'x'), /plantilla por bloques[\s\S]*--forzar-libre/); assert.deepStrictEqual(await bookRow('bk2'), bloques);
  clock += 1000; out = await cli('resumen', 'agregar', '--libro', 'Otro libro', '--autor', 'Otro nombre', '--texto', 'x', '--forzar-libre');
  const b2 = await bookRow('bk2'); assert.strictEqual(b2.template, 'free'); assert.strictEqual(b2.ideas, 'Una idea'); assert.strictEqual(b2.author, 'Autor Dos'); // el autor que ya tenía no se cambia

  // cambiar un bloque ya guardado: mismo id y lugar, sin duplicar; lo demás queda igual
  { const antes = await bookRow('bk1'), i = antes.doc.findIndex((x) => x.text.startsWith('Lista con'));
    clock += 1000; out = await cli('resumen', 'cambiar', '--libro', 'Libro de prueba', '--empieza', 'lista con', '--texto', '- [Lista cambiada]{resaltado=amarillo} y más');
    assert(out.includes(`Cambiado el bloque ${i + 1}`) && out.includes('ahora: - [Lista cambiada]{resaltado=amarillo} y más'));
    const ahora = await bookRow('bk1'); assert.strictEqual(ahora.doc.length, antes.doc.length);
    assert.deepStrictEqual(ahora.doc[i], { id: antes.doc[i].id, type: 'ul', text: 'Lista cambiada y más', marks: [{ s: 0, e: 14, h: '#ca8a04' }] });
    ahora.doc.forEach((x, j) => { if (j !== i) assert.deepStrictEqual(x, antes.doc[j]); });
    clock += 1000; await cli('resumen', 'cambiar', '--libro', 'Libro de prueba', '--empieza', 'Una cita', '--texto', '> Cita nueva {derecha}');
    assert.deepStrictEqual((await bookRow('bk1')).doc.find((x) => x.text === 'Cita nueva').align, 'right');
    await assert.rejects(cli('resumen', 'cambiar', '--libro', 'Libro de prueba', '--empieza', 'no hay', '--texto', 'x'), /ningún bloque que empiece/);
    await assert.rejects(cli('resumen', 'cambiar', '--libro', 'Libro de prueba', '--empieza', 'Cap', '--texto', 'x'), /hay 2 bloques/);
    await assert.rejects(cli('resumen', 'cambiar', '--libro', 'Libro de prueba', '--empieza', 'Otra línea', '--texto', 'a\nb'), /un solo bloque/);
    await assert.rejects(cli('resumen', 'cambiar', '--libro', 'Libro de prueba', '--texto', 'x'), /Falta --empieza/);
    await assert.rejects(cli('resumen', 'cambiar', '--libro', 'Libro de prueba', '--empieza', 'Otra'), /Falta --archivo o --texto/); }

  // errores y lista
  await assert.rejects(cli('resumen', 'ver', '--libro', 'No existe'), /No hay ningún resumen/); await assert.rejects(cli('resumen', 'agregar', '--texto', 'x'), /Falta --libro/);
  await assert.rejects(cli('resumen', 'agregar', '--libro', 'Libro de prueba'), /Falta --archivo o --texto/); await assert.rejects(cli('resumen', 'agregar', '--libro', 'Libro de prueba', '--texto', '  '), /vacío/);
  await assert.rejects(cli('resumen', 'agregar', '--libro', 'libro', '--texto', 'x'), /coincide con varios/); await assert.rejects(cli('resumen', 'borrar', '--libro', 'x'), /resumen agregar/);
  await assert.rejects(cli('resumen', 'agregar', '--libro', 'Libro de prueba', '--texto', '[x]{fucsia}'), /Línea 1: color desconocido/);
  out = await cli('resumenes'); assert(out.includes('- Libro de prueba — Autora Uno (libre)') && out.includes('- Otro libro — Autor Dos (libre)'));
  assert.strictEqual(await cli('exportar'), rutinaAntes); assert.strictEqual(await cli('oportunidades', '--todas', '--json'), opAntes); assert.deepStrictEqual(JSON.parse(await cli('hoy', '--json')).tareas, tareasAntes); // rutina, oportunidades y tareas siguen igual
  for (const a of [['resumenes'], ['resumen', 'ver', '--libro', 'Libro de prueba']]) assert(!(await cli(...a)).includes(code));
  ok('resumen agregar / ver y resumenes: añade al final en plantilla libre (con formato), crea el libro si no existe y no toca lo demás');
}

rmSync(tmp, { recursive: true, force: true });
console.log('todas las pruebas del programa de escritorio pasan');

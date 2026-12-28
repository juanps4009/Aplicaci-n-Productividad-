# Pruebas

Necesitas Node 22.13 o más reciente (usa `node:sqlite` para simular la base D1 del servidor).

```
cd tests
npm install                       # instala Playwright
npx playwright install chromium   # el navegador de pruebas (solo la primera vez)
npm run unit                      # lógica pura y servidor: sin navegador, tarda segundos
```

Las pruebas de navegador (`npm run e2e`) necesitan la app servida en `http://localhost:8123`:

```
# en otra terminal, desde la carpeta raíz del repositorio:
python -m http.server 8123
# y aquí:
npm run e2e
```

(Si usas otro Chromium: `CHROMIUM_PATH=/ruta/al/chrome`.)

| Archivo | Qué prueba |
|---|---|
| `rem-test.js` | `reminders.js`: cálculo de avisos (una vez, antes del vencimiento, diario, semanal, cada X h), por dispositivo |
| `sync-test.js` | `sync.js`: códigos, sellos de cambio, borrados, fusión «gana lo más reciente» |
| `rt-test.js` | `richtext.js`: texto con formato (tramos de negrita, colores, tamaño; limpieza de datos ajenos; HTML seguro) |
| `routine-test.js` | `routine.js`: rutina diaria/semanal/mensual (semanas ISO, marcar, resumen semanal, racha, limpieza de datos ajenos) |
| `work-test.js` | `work.js`: oportunidades (validación, enlaces solo http(s), orden, días al cierre, no duplicar por enlace) e ingresos (monto en pesos, total del mes) |
| `pendientes-e2e.js` | Pendientes: botones Hoy/Mañana, posponer desde ⋮ y Deshacer al posponer, eliminar o borrar completadas |
| `work-e2e.js` | Pestaña Trabajo en el navegador: añadir, estado con un toque, filtro, cierre, enlace seguro, datos maliciosos |
| `income-e2e.js` | Trabajo → Ingresos en el navegador: añadir, total del mes con desglose por tipo, cambiar de mes, editar, borrar, datos ajenos |
| `rutina-cli-test.mjs` | `herramientas/rutina.mjs`: el programa de escritorio contra el servidor real (D1 simulada): rutina, comentario, importar, `hoy`, tareas, oportunidades y código por `PENDIENTES_CODIGO` |
| `routine-e2e.js` | Rutina en el navegador: añadir, marcar con un toque, reinicio diario (reloj simulado), editar, resumen semanal, comentario |
| `sync-crypto-test.js` | Cifrado de extremo a extremo (AES-GCM + HKDF); imprime un vector que usa la prueba Java del widget |
| `sw-test.js` | `sw.js`: descifrado de avisos push con la clave del dispositivo |
| `worker-test.mjs` | `worker/index.js`: API, cifrado Web Push, firma VAPID, sincronización, límites (con D1 simulada) |
| `sync-e2e.mjs` | Dos dispositivos + un Android simulado contra el código real del servidor |
| `format-e2e.js` | Formato de texto en el navegador: tareas, notas, resúmenes, Enter/Retroceso, datos maliciosos |
| `full4.js`, `full5.js` | Tareas, notas, resúmenes, recordatorios, tema |
| `rail-e2e.js` | Carril de puntos del resumen libre: un punto por subtítulo (regla) o por título |
| `capitulos-e2e.js` | Hoja libre sin total: pasar de un capítulo escrito a otro con las flechas |
| `movil-e2e.js` | Celular a 360 y 412 px: abajo solo el menú y un «+», frase corta en Inicio, Rutina sin «Falta hoy», Resúmenes que esconde los controles al leer |
| `menu-lectura-e2e.js` | Secciones que se quitan del menú desde Ajustes; en el celular, «Capítulo 1 de 2» y las acciones del libro en el botón de arriba |
| `rutina-hoy-e2e.js` | Rutina «Hoy primero»: marcar hoy con el dedo, puntos de la semana, lo que no toca al final, corregir un día pasado |
| `push-client.js`, `deeplink.js`, `legacy.js`, `mig.js`, `cfg.js` | Avisos push, enlace `#task=`, datos de versiones antiguas, migraciones, `config.js` |

La lógica del widget de Android (`android/…/TaskLogic.java`, `TaskCrypto.java`, `ServerChoice.java`) se probó aparte con Java
normal y las clases reales de Android 14 (`android-all` de Robolectric); esas pruebas no están en el repositorio: la compilación
completa la hace GitHub Actions (`.github/workflows/android-widget.yml`).

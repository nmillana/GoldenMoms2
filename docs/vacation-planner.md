# Planificador de vacaciones

La pestaña **Vacaciones** usa el runtime actual de Golden (`index.html`, `app.js` y `vacation-planner.js`). No requiere nuevas variables de entorno, servicios de pago ni dependencias de frontend.

Cada temporada cubre diciembre a febrero. Las semanas van de lunes a domingo, recortando las etiquetas al principio y final del verano. Una semana que cruza de mes conserva una sola respuesta. Diciembre 2026 a febrero 2027 tiene 13 semanas.

Cada jugadora activa puede guardar su propia disponibilidad y consultar los totales del plantel activo por semana y equipo. Las respuestas son **Disponible**, **No disponible** o **Sin responder**. Solo las respuestas guardadas alimentan los totales. Una ausencia parcial se registra como semana no disponible; el planificador no reemplaza la confirmación de asistencia a cada evento.

## Activación en Supabase

Proyecto de Golden: `xglojvvbgaivwbpdxvne`.

Ejecutar en su SQL Editor la migración `supabase/migrations/20261216132258_vacation_planner.sql`. Requiere las tablas existentes `players`, `player_users` y `fitness_auth_sessions`, creadas por la configuración actual y `018_fitness_challenge.sql`. No ejecutar todos los SQL históricos: incluyen mantenimiento de otros módulos.

La migración agrega `vacation_availability`, políticas RLS explícitas y dos funciones públicas. El guardado es una transacción que aplica únicamente las semanas editadas; no recibe un ID de jugadora desde el cliente. No elimina disponibilidad de compañeras ni de otras temporadas.

La identidad proviene del token opaco validado en `fitness_auth_sessions`, que ya emite `fitness_create_session` al ingresar a Golden. Se verifica expiración, revocación, cuenta activa y jugadora activa. Si el token ha vencido, se pide la contraseña dentro del planificador. La función privada con `SECURITY DEFINER` solo resuelve la identidad desde las tablas privadas de sesiones; el guardado usa `SECURITY INVOKER` y RLS. No se usa el rol guardado en el navegador para autorizar.

Sin la migración la pestaña muestra que falta activar el guardado compartido, sin presentar conteos ficticios.

## Verificación

`tests/vacation-planner.test.cjs` prueba las políticas con PostgreSQL aislado (PGlite) y la interfaz con datos de prueba en Playwright. Requiere `playwright`, Chromium y `@electric-sql/pglite` instalados fuera de los archivos publicados. Ejecutar `node tests/vacation-planner.test.cjs`, configurando `NODE_PATH` si las dependencias están en una carpeta temporal. Opcionalmente `PLAYWRIGHT_CHROMIUM_EXECUTABLE` indica un Chromium ya instalado y `VAC_SCREENSHOT` una ruta para la captura móvil.

Las pruebas locales verifican permisos propios y ajenos, sesiones inválidas y vencidas, límites de temporada, año bisiesto, guardado diferencial y recuperación de errores. No sustituyen la comprobación final con dos cuentas reales en el proyecto de Golden después de aplicar la migración.

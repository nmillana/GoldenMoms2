# Planificador de vacaciones

La pestaña **Vacaciones** usa el runtime actual de Golden (`index.html`, `app.js`, `vacation-calendar.js` y `vacation-calendar.css`). No requiere nuevas variables de entorno ni dependencias de frontend. El módulo semanal anterior queda sin cargar.

Cada temporada cubre diciembre a febrero en un calendario mensual, de lunes a domingo. Cada jugadora puede marcar un día o un rango exacto, incluso cruzando de mes. La vista usa azul marino, lima para disponibilidad y coral para vacaciones, siguiendo las referencias entregadas.

El flujo principal es **tocar un día y tocar Disponible o No disponible**. Se abre un panel sobre el calendario con la fecha, el apodo y la respuesta actual. Al elegir una opción se guarda ese único día, se cierra el panel y se actualizan el color y los conteos. No hace falta rellenar fechas ni pulsar otro botón de guardar. Si falla la conexión, el panel queda abierto para reintentar y conserva la respuesta anterior. Se puede cerrar sin cambiar nada o dejar la fecha sin responder.

Los conteos y los apodos del equipo se agrupan por **Disponible**, **No disponible** y **Sin responder**. Solo las respuestas guardadas alimentan los totales. Las opciones para marcar un rango o confirmar días pendientes del mes están plegadas como acciones secundarias; conservan los días ya marcados como no disponibles. El estado interno `vacation` se mantiene para no cambiar el esquema ni las respuestas existentes. Abajo se muestran los rangos por apodo y una tabla diaria desplegable.

El calendario marca todos los martes y jueves del verano como **Entrenamiento por evaluar**, excepto feriados nacionales, el 24 y el 31 de diciembre. Es una regla visual de planificación compartida, sin crear filas en `events`, horarios ni convocatorias. Diciembre 2026 a febrero 2027 tiene 23 fechas: 7 en diciembre, 8 en enero y 8 en febrero. Los conteos por día y los apodos permiten evaluar la factibilidad; no se presupone un mínimo de jugadoras.

Se excluyen el 8 de diciembre, el 25 de diciembre y el 1 de enero; además, el 2 de enero cuando el 1 cae domingo. Fuentes revisadas el 16-12-2026: [Gobierno de Chile, feriados 2026](https://www.gob.cl/noticias/feriados-2026-revisa-cuantos-habra-y-cuales-son-irrenunciables/), [Dirección del Trabajo, ORD. 594/23](https://dt.gob.cl/legislacion/1624/w3-article-126661.html) y [Ley 20.983](https://www.bcn.cl/leychile/navegar?i=1098384). No hay feriados nacionales permanentes en febrero. Por petición del equipo también se excluyen **Nochebuena (24 de diciembre)** y **Fin de año (31 de diciembre)**. Todas estas fechas se muestran en gris, incluso si la jugadora había marcado disponibilidad; sus respuestas se conservan y siguen siendo editables.

Los eventos reales de `events` se mantienen, con la fecha local de Santiago. Si ya existe un entrenamiento ese día para el equipo visible, no se agrega otra etiqueta de entrenamiento. No se eliminan eventos ya creados, incluso si caen en feriado. Se puede filtrar el plantel por equipo; los datos se actualizan al abrir la pestaña o pulsar **Actualizar**. Las respuestas se leen con paginación para no truncar los conteos al límite de 1000 filas de Supabase.

## Activación en Supabase

Proyecto de Golden: `xglojvvbgaivwbpdxvne`.

Ejecutar en su SQL Editor **únicamente** `supabase/migrations/20261216134810_vacation_daily_calendar.sql`. Requiere las tablas existentes `players`, `player_users`, `fitness_auth_sessions`, `auth.users` y `events`. La migración semanal anterior es opcional: si se ejecutó y tiene respuestas, la nueva migra cada semana a sus días, recortando los límites de verano. Conserva las tablas anteriores y las respuestas diarias que ya existan. No ejecutar todos los SQL históricos.

La migración agrega `vacation_days`, políticas RLS explícitas y dos funciones públicas. El guardado es una transacción que aplica únicamente los días enviados; no recibe un ID de jugadora ni un apodo del cliente. Un trigger registra el apodo real desde `players` y la hora de actualización. No elimina disponibilidad de compañeras ni de otras temporadas.

**No hay formulario de contraseña ni acceso separado dentro del calendario.** Se reutiliza el token de sesión que Golden ya crea al ingresar; alternativamente funciona la sesión real de Supabase Auth mediante `auth.uid()` y el email de la ficha. Se verifican expiración, revocación, cuenta activa y jugadora activa. La función privada con `SECURITY DEFINER` solo resuelve la identidad consultando las tablas privadas existentes; el guardado usa `SECURITY INVOKER` y RLS. No se emiten nuevas credenciales ni se confía en el ID o rol del navegador.

Si una sesión antigua conserva solo el perfil local, pero ya no tiene token validado ni sesión real de Supabase, necesita renovarse en el ingreso principal de Golden. El calendario no introduce otro login ni permite suplantar una jugadora con un ID local.

Sin la migración la pestaña muestra que falta activar el guardado compartido, sin presentar conteos ficticios.

## Verificación

`tests/vacation-calendar.test.cjs` prueba las políticas con PostgreSQL aislado (PGlite) y el arranque real de Golden con respuestas de prueba en Playwright. Requiere `playwright`, Chromium y `@electric-sql/pglite` instalados fuera de los archivos publicados. Ejecutar `node tests/vacation-calendar.test.cjs`, configurando `NODE_PATH` si las dependencias están en una carpeta temporal. `SUPABASE_BROWSER_BUNDLE` debe indicar una copia local del bundle UMD de Supabase para la prueba sin red real. Opcionalmente `PLAYWRIGHT_CHROMIUM_EXECUTABLE` indica un Chromium instalado y `VAC_SCREENSHOT` una ruta para la captura móvil.

Las pruebas verifican permisos propios y ajenos, apodos registrados por el servidor, migración y preservación de respuestas semanales, sesiones existentes, paginación de más de 2000 respuestas, rangos entre meses, año bisiesto, errores y visualización móvil. No sustituyen la comprobación final con dos cuentas reales en el proyecto de Golden después de aplicar la migración.

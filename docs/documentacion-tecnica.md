# Documentación Técnica — AD Motor's

## 1. Descripción de la arquitectura

AD Motor's es una plataforma de dos capas:

- **Frontend web** — aplicación estática (HTML, CSS, JavaScript vanilla) servida desde Vercel. No existe servidor propio: toda la lógica se ejecuta en el navegador del cliente y se comunica directamente con el backend mediante su SDK de JavaScript.
- **App móvil de administración** — aplicación Android desarrollada con React Native y Expo. Comparte el mismo backend.
- **Backend** — el servicio de base de datos actúa como backend completo: base de datos PostgreSQL, sistema de autenticación por OTP, almacenamiento de imágenes (Storage), canal de eventos en tiempo real (Realtime), funciones Edge (Deno/TypeScript) y Database Webhooks.
- **Email** — dos cuentas de correo gestionan el envío de correos transaccionales desde el navegador sin servidor propio. Supabase Auth envía los correos de cuenta y EmailJS las visitas y el soporte.
- **Citas y Google Calendar** — el chatbot de la web consulta la disponibilidad real en Supabase y guarda las citas confirmadas en `solicitudes_revision`. Un Database Webhook invoca la función Edge `google-calendar`, que crea, actualiza o borra el evento en el calendario compartido mediante una cuenta de servicio. Google Calendar recibe copias: la disponibilidad se decide siempre en Supabase.

```
┌─────────────────────┐     ┌──────────────────────┐
│   Cliente Web       │     │   App Android        │
│   (Vercel)          │     │   (React Native)     │
│   HTML/CSS/JS       │     │   TypeScript/Expo    │
└────────┬────────────┘     └──────────┬───────────┘
         │                             │
         │     HTTPS / WebSocket       │
         ▼                             ▼
┌─────────────────────────────────────────────────┐
│                  BACKEND                         │
│                                                  │
│  ┌──────────────┐  ┌──────────┐  ┌───────────┐  │
│  │  PostgreSQL  │  │   Auth   │  │  Storage  │  │
│  │  (tablas)    │  │  (OTP)   │  │ (imágenes)│  │
│  └──────────────┘  └──────────┘  └───────────┘  │
│  ┌──────────────┐                                │
│  │   Realtime   │  (notificaciones móvil)        │
│  └──────────────┘                                │
└─────────────────────────────────────────────────┘
         │
         ▼
┌─────────────────────┐
│   Correo automático │
│  (correos automát.) │
└─────────────────────┘
```

Flujo del chatbot de citas:

```
Widget web → RPCs Supabase → solicitudes_revision → Database Webhook → Edge Function google-calendar → Google Calendar
```

La función Edge también actualiza en `solicitudes_revision` el ID del evento (`google_event_id`) y el estado de sincronización (`PENDIENTE`, `SINCRONIZANDO`, `SINCRONIZADA`, `ERROR`, `NO_APLICA`). Si Google falla, la cita se mantiene y el administrador puede reintentar desde el panel.

---

## 2. Diagrama de la base de datos

```
┌──────────────────────────────────────────────────────────────────────┐
│  auth.users (Auth)                                                   │
│  id | email | created_at | user_metadata                            │
└────────────────────────┬─────────────────────────────────────────────┘
                         │ 1:1
                         ▼
┌─────────────────────────────────────────────────────────────────────┐
│  usuario                                                            │
│  id_usuario (uuid, PK, FK → auth.users) | nombre | email | phone   │
└────────────────────────┬────────────────────────────────────────────┘
                         │ 1:N
                         ▼
┌─────────────────────────────────────────────────────────────────────┐
│  solicitudes_revision                                               │
│  id (uuid, PK) | id_vehiculo (FK) | id_usuario (FK)                 │
│  marca | modelo | marca_modelo | nombre_asistente | telefono        │
│  fecha_visita | hora_visita | duracion_min | estado | tipo (visita) │
│  google_event_id | google_sync_estado | google_sync_error           │
│  google_sync_at | fecha_creacion                                    │
└─────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────┐
│  configuracion_citas (fila única, id = 1)                           │
│  dias_semana | hora_apertura | hora_cierre | duracion_min           │
│  intervalo_min | capacidad | dias_anticipacion | actualizado_en     │
└─────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────┐
│  dias_bloqueados_citas                                              │
│  fecha (PK) | motivo | creado_en                                    │
└─────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────┐
│  franjas_bloqueadas_citas                                           │
│  id (bigint, PK) | fecha | hora_inicio | hora_fin | motivo          │
│  creado_en                                                          │
└─────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────┐
│  vehiculo                                                           │
│  id_vehiculo (text, PK) | marca | modelo | precio                  │
│  ano_fabricacion | tipo_combustible | kilometraje | color           │
│  transmision (MANUAL/AUTOMATICA) | potencia (CV) | orden           │
│  descripcion | estado | fecha_creacion | fecha_actualizacion      │
└────────────────────────────┬────────────────────────────────────────┘
                             │ 1:N
                             ▼
┌─────────────────────────────────────────────────────────────────────┐
│  vehiculo_imagenes                                                  │
│  id (uuid, PK) | id_vehiculo (FK) | imagen | orden | created_at     │
└─────────────────────────────────────────────────────────────────────┘
```

Todas las tablas tienen **Row Level Security (RLS)** activado. Los usuarios solo pueden leer y modificar sus propios registros (políticas `usuario_*_own`, incluidas `usuario_update_own` y `usuario_delete_own`, restauradas por `supabase/fix-cuenta.sql`). Las imágenes se almacenan en el bucket `ad-motors-images` del almacenamiento.

---

## 3. Tecnologías utilizadas

### Web
| Capa | Tecnología | Versión |
|---|---|---|
| Frontend | HTML5, CSS3, JavaScript ES6+ | — |
| Backend | Cliente JS del backend | 2.x |
| Autenticación | Auth (OTP) | — |
| Base de datos | PostgreSQL | 15 |
| Almacenamiento | Storage | — |
| Funciones Edge | Supabase Edge Functions (Deno / TypeScript) | — |
| Calendario | Google Calendar API (cuenta de servicio) | v3 |
| Email | Servicio de correo | 3.x |
| Iconos | Font Awesome | 6.5 |
| Tipografía | Google Fonts (Barlow) | — |
| Despliegue | Vercel | — |

### App móvil
| Capa | Tecnología | Versión |
|---|---|---|
| Framework | React Native | 0.74.5 |
| Plataforma | Expo | 51.0.39 |
| Lenguaje | TypeScript | 5.3.3 |
| Navegación | React Navigation Native Stack | — |
| Backend | Cliente JS del backend | 2.45.1 |
| Imágenes | expo-image-picker | 15.1.0 |
| Notificaciones | expo-notifications | — |
| Iconos | @expo/vector-icons (Ionicons) | 14.0.3 |
| Build | EAS Build | — |

---

## 4. Estructura del proyecto

### Web
```
web/
├── index.html                   # Catálogo principal
├── confirm.html                 # Verificación de email
├── assets/
│   └── admotors.png
├── css/
│   ├── base.css                 # Variables, reset, componentes globales
│   ├── header.css               # Cabecera, drawer, footer
│   ├── index.css                # Catálogo y tarjetas de vehículos
│   ├── auth.css                 # Formularios de autenticación
│   ├── detalle.css              # Página de detalle de vehículo
│   ├── perfil.css               # Perfil de usuario
│   ├── admin.css                # Panel de administración
│   └── chatbot.css              # Widget flotante del chatbot de citas
├── js/
│   ├── config.js                # Configuración del backend y del correo
│   ├── ui.js                    # Utilidades UI compartidas
│   ├── main.js                  # Catálogo, filtros y búsqueda
│   ├── auth.js                  # Login, registro y OTP
│   ├── forgotPassword.js        # Recuperación de contraseña
│   ├── detalle.js               # Detalle y solicitudes de visita
│   ├── perfil.js                # Perfil, solicitudes y configuración
│   ├── admin.js                 # Vehículos, solicitudes y calendario de citas
│   ├── chatbot.js               # Chatbot de reserva de visitas
│   └── soporte.js               # Formulario de soporte
├── pages/
│   ├── auth.html
│   ├── forgotPassword.html
│   ├── detalle.html
│   ├── perfil.html
│   ├── admin.html
│   ├── resetPassword.html
│   └── terminos.html
└── email-templates/
    ├── emailjs-unificada.html
    ├── emailjs-soporte.html
    ├── supabase-confirmar-registro.html
    ├── supabase-reset-password.html
    ├── supabase-cambiar-email.html
    ├── supabase-contrasena-cambiada.html
    ├── supabase-email-cambiado.html
    └── supabase-telefono-cambiado.html
```

### Backend (SQL)
```
supabase/
├── fix-cuenta.sql              # RPC de perfil, policies y sincronización de email
├── cambio-correo-seguro.sql    # Cambio de correo con confirmación en el correo actual
├── chatbot-citas.sql           # Configuración, RPCs, trigger y campos de Google Calendar
└── functions/
    └── google-calendar/
        └── index.ts            # Función Edge: crear/actualizar/borrar eventos
```

### App móvil
```
ADMotors/
├── App.tsx                      # Punto de entrada y navegación
├── app.json                     # Configuración Expo
├── eas.json                     # Perfiles de build EAS
├── tsconfig.json
└── src/
    ├── config/
    │   └── backend.ts           # Cliente del backend
    ├── types/
    │   └── index.ts             # Interfaces y tipos TypeScript
    ├── services/
    │   ├── imageService.ts      # Cámara y galería
    │   ├── supabaseVehiculoService.ts
    │   ├── vehiculoService.ts
    │   └── notificationService.ts
    ├── screens/
    │   ├── homeScreen.tsx
    │   ├── listVehiculosScreen.tsx
    │   ├── anadirVehiculoScreen.tsx
    │   ├── editarVehiculoScreen.tsx
    │   ├── detalleVehiculoScreen.tsx
    │   ├── solicitudesScreen.tsx
    │   └── citaReservaScreen.tsx
    ├── components/
    │   ├── header.tsx
    │   ├── input.tsx
    │   ├── button.tsx
    │   └── radioButton.tsx
    ├── constants/
    │   └── colors.ts
    └── styles/
        └── global.ts
```

---

## 5. Explicación de los CRUD

### Vehículos (administración — app móvil)

| Operación | Descripción | Pantalla |
|---|---|---|
| **CREATE** | El administrador rellena el formulario con marca, modelo, precio, año, combustible, transmisión, potencia (CV), kilometraje, color y fotos. Se inserta en la tabla `vehiculo` y las imágenes en `vehiculo_imagenes` mediante el almacenamiento. | panel web `admin.html` |
| **READ** | Se obtienen todos los vehículos ordenados por el campo `orden` (el que fija el administrador), con fecha de creación como desempate. En el detalle se cargan también las imágenes asociadas. | `index.html`, `pages/detalle.html`, `admin.html` |
| **UPDATE** | El administrador modifica los campos del vehículo y su estado (activo, reservado o vendido), puede reordenar el catálogo arrastrando las filas o con los botones de subir/bajar y puede ordenar las imágenes de cada vehículo; las RPC `reordenar_vehiculos()` y `reordenar_imagenes()` persisten ambos órdenes. | `admin.html` |
| **DELETE** | Se eliminan primero las imágenes del Storage y luego la fila de la base de datos. | `detalleVehiculoScreen` |

### Usuarios (web)

| Operación | Descripción |
|---|---|
| **CREATE** | Registro con email, nombre, teléfono y contraseña. El sistema de autenticación envía un OTP de 8 dígitos. Tras verificarlo, se crea la fila en la tabla `usuario`. |
| **READ** | El perfil carga los datos del usuario desde la tabla `usuario` con fallback a `user_metadata`. |
| **UPDATE** | El usuario puede cambiar nombre, teléfono, email y contraseña desde "Mi cuenta". El nombre y el teléfono se guardan con la RPC `actualizar_mi_perfil()`. El correo usa un flujo propio para enviar la confirmación al correo **actual**: `solicitar_cambio_correo()` guarda la solicitud y `signInWithOtp()` envía la plantilla **Magic Link** al buzón antiguo; al pulsar el botón, `confirmar_cambio_correo()` aplica el cambio en `auth.users`, `auth.identities` y `public.usuario`. Así se evita el flujo nativo `updateUser({ email })`, que envía la confirmación al correo nuevo (o a ambos con *Secure email change*). El `confirm.html` solo muestra el éxito si la RPC aplicó el cambio de verdad. La contraseña se actualiza con `updateUser({ password })` y Supabase envía el aviso **Password changed** con un botón. El teléfono envía un correo de confirmación mediante `signInWithOtp()`. Todos los avisos de cuenta usan Supabase Auth (sin EmailJS). Requiere las policies de `supabase/fix-cuenta.sql` y el script `supabase/cambio-correo-seguro.sql`. |
| **DELETE** | Se llama a la RPC `eliminar_mi_cuenta()`, que borra el registro de `auth.users` y, por CASCADE, la fila de `usuario`. Como respaldo se mantiene el trigger que borra de Auth al borrar de `usuario`. |
| **Recuperación** | Desde `pages/auth.html`, el enlace **He olvidado mi contraseña** abre `pages/forgotPassword.html`. Allí se llama a `resetPasswordForEmail()` con `redirectTo` a `pages/resetPassword.html`. El enlace del correo se valida en esa página con el hash `#access_token=...&type=recovery` que genera Supabase. |

### Solicitudes de visita (web + app)

| Operación | Descripción |
|---|---|
| **CREATE** | El cliente puede usar el formulario actual de visita (queda en estado `PENDIENTE`) o el chatbot flotante de `index.html` y `pages/detalle.html` (solo con sesión iniciada). El chatbot llama a la RPC `crear_cita_chatbot()`, que valida horario, día, bloqueos, capacidad y vehículo, y guarda la cita directamente como `CONFIRMADA` con `google_sync_estado = 'PENDIENTE'`. |
| **READ** | El administrador ve todas las solicitudes en el panel web y en la app móvil. El usuario ve sus citas en **Mis solicitudes** con su estado (`PENDIENTE`, `CONFIRMADA`, `CANCELADA`). |
| **UPDATE** | El administrador puede confirmar solicitudes pendientes (RPC `confirmar_solicitud_visita`), cancelar citas (RPC `cancelar_cita`) y reintentar la sincronización (RPC `reintentar_sincronizacion_cita`) desde **Administración → Solicitudes de visita**. Al confirmar o cancelar se marca la fila como pendiente de sincronizar con Google Calendar. |
| **Configuración** | Desde **Administración → Calendario de disponibilidad** se bloquean días completos o franjas horarias por fecha (por ejemplo, el 21 de diciembre de 09:00 a 12:00). El horario base es lunes a viernes de 09:00 a 21:00: cada cita dura 60 minutos y puede empezar cada 30 minutos (última cita a las 20:00). Las RPC `guardar_configuracion_citas()`, `bloquear_dia_cita()`, `desbloquear_dia_cita()`, `obtener_bloqueos_citas()`, `bloquear_franja_cita()` y `desbloquear_franja_cita()` validan permisos de administrador y límites. |

#### Chatbot de citas y Google Calendar

- **Widget:** `js/chatbot.js` y `css/chatbot.css` montan un botón flotante **Asistente de AD Motor´s** y un panel de conversación con respuestas rápidas y un campo de texto siempre visible. No usa IA externa ni servicios de terceros. El flujo de reserva es: iniciar sesión → elegir vehículo → fechas y franja horaria → nombre y teléfono (9 dígitos) → resumen → confirmar. El campo de texto se reutiliza para pedir nombre y teléfono cuando el flujo lo requiere.
- **Dudas escritas:** `normalizarTexto()` pasa la frase a minúsculas, quita tildes y signos, y `responderPregunta()` la clasifica con expresiones regulares locales en intenciones: consultar/cambiar/cancelar citas, reservar, ubicación, garantía, horario, precios, financiación, formas de pago, permutas, catálogo, cuenta, contacto, saludos, agradecimientos, despedidas y respuesta genérica. Las respuestas de ubicación y garantía están en `RESPUESTAS_FAQ` al principio de `js/chatbot.js` para concretarlas sin tocar la lógica. Cada respuesta añade botones de acción (reservar visita, ver catálogo, abrir `modalSoporte`, ir a Mis solicitudes o iniciar sesión). Las respuestas de dudas se calculan en el navegador: no requieren sesión ni guardan datos; si el texto pide reservar, se ejecuta el mismo flujo guiado del chatbot (que sí consulta la agenda en Supabase).
- **Disponibilidad:** `obtener_info_citas()`, `obtener_horas_disponibles()`, `obtener_dias_disponibles()` y `obtener_disponibilidad_rango()` calculan en Supabase los huecos reales con inicios cada 30 minutos según la configuración, los días bloqueados, las franjas bloqueadas y las citas `PENDIENTE`/`CONFIRMADA` (contando solapamientos, no solo horas exactas). El chatbot pide al usuario un rango de fechas y una franja horaria, y usa `obtener_disponibilidad_rango()` para devolver solo los huecos en los que la cita completa (60 min) cabe dentro de esa disponibilidad, agrupados por día; si no hay ninguno, propone otro día o cambiar las fechas y horas. El horario siempre queda dentro de `09:00-21:00`; el bloqueo nocturno, las franjas bloqueadas y la capacidad se refuerzan en el trigger `validar_cita_visita()` y en las RPCs, no solo en el navegador.
- **Sincronización:** un Database Webhook sobre `public.solicitudes_revision` (eventos `INSERT` y `UPDATE`) invoca la Edge Function `google-calendar` con la cabecera `x-calendar-secret`. La función reclama la fila de forma atómica (`PENDIENTE → SINCRONIZANDO`), usa la cuenta de servicio para autenticarse contra Google Calendar API y crea, actualiza o borra el evento. Al terminar guarda `google_event_id` y `google_sync_estado` (`SINCRONIZADA` o `ERROR` con `google_sync_error`).
- **Credenciales:** `GOOGLE_SERVICE_ACCOUNT_JSON`, `GOOGLE_CALENDAR_ID` y `CALENDAR_WEBHOOK_SECRET` son secrets de Supabase Edge Functions. El JSON de la cuenta de servicio nunca se guarda en el repositorio ni en Storage (`.gitignore` excluye esos archivos).
- **Reintentos:** si Google Calendar falla, la cita permanece guardada. El panel muestra el error y el botón **Reintentar sync**, que vuelve a poner la fila en `PENDIENTE` y relanza el webhook.

---

## 6. Capturas de pruebas

Las capturas de pantalla del funcionamiento real de la aplicación se encuentran en la carpeta `docs/capturas/` del repositorio e incluyen:

- Catálogo de vehículos (escritorio y móvil)
- Proceso de registro y verificación OTP
- Detalle de vehículo y galería de imágenes
- Formulario de solicitud de visita
- Perfil de usuario con solicitudes
- Panel de solicitudes en la app Android
- Notificación push al recibir una nueva solicitud
- Formularios de soporte

---

## 7. Explicación del despliegue

### Web — Vercel

1. Conectar el repositorio de GitHub a Vercel desde [vercel.com](https://vercel.com).
2. Configurar el directorio raíz como `web/` (o la carpeta que contenga `index.html`).
3. No se requiere paso de build — es un sitio estático.
4. Tras el despliegue, copiar la URL generada (p. ej. `https://admotors.vercel.app`).
5. En el panel de tu backend → **Authentication → URL Configuration**:
   - **Site URL**: `https://admotors.vercel.app`
   - **Redirect URLs**: `https://admotors.vercel.app/**`

### App Android — EAS Build

1. Instalar EAS CLI: `npm install -g eas-cli`
2. Autenticarse: `eas login`
3. Generar APK de prueba: `eas build --platform android --profile preview`
4. Generar AAB para Play Store: `eas build --platform android --profile production`
5. Descargar el APK desde el panel de [expo.dev](https://expo.dev) e instalarlo en el dispositivo.

### Edge Function y webhook — Supabase

1. Ejecutar `supabase/chatbot-citas.sql` en **SQL Editor**.
2. Configurar los secrets `GOOGLE_SERVICE_ACCOUNT_JSON`, `GOOGLE_CALENDAR_ID` y `CALENDAR_WEBHOOK_SECRET` en **Edge Functions → Secrets**.
3. Desplegar `supabase/functions/google-calendar/index.ts` como función `google-calendar` sin verificación JWT (`npx supabase functions deploy google-calendar --no-verify-jwt --project-ref TU_PROJECT_REF`).
4. Crear el Database Webhook en **Integrations → Webhooks** sobre `solicitudes_revision` (`INSERT` y `UPDATE`) con la cabecera `x-calendar-secret`.
5. El detalle paso a paso y la comprobación en producción están en `docs/manual-instalacion.md`, sección 2.8.
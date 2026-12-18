# Documentación Técnica — AD Motor's

## 1. Descripción de la arquitectura

AD Motor's es una plataforma de dos capas:

- **Frontend web** — aplicación estática (HTML, CSS, JavaScript vanilla) servida desde Vercel. No existe servidor propio: toda la lógica se ejecuta en el navegador del cliente y se comunica directamente con el backend mediante su SDK de JavaScript.
- **App móvil de administración** — aplicación Android desarrollada con React Native y Expo. Comparte el mismo backend.
- **Backend** — el servicio de base de datos actúa como backend completo: base de datos PostgreSQL, sistema de autenticación por OTP, almacenamiento de imágenes (Storage) y canal de eventos en tiempo real (Realtime).
- **Email** — dos cuentas de correo gestionan el envío de correos transaccionales desde el navegador sin servidor propio.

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
│  nombre_asistente | telefono | fecha_visita | hora_visita           │
│  estado | tipo (visita) | marca_modelo                             │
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
│   └── perfil.css               # Perfil de usuario
├── js/
│   ├── config.js                # Configuración del backend y del correo
│   ├── ui.js                    # Utilidades UI compartidas
│   ├── main.js                  # Catálogo, filtros y búsqueda
│   ├── auth.js                  # Login, registro y OTP
│   ├── detalle.js               # Detalle y solicitudes de visita
│   ├── perfil.js                # Perfil, solicitudes y configuración
│   └── soporte.js               # Formulario de soporte
├── pages/
│   ├── auth.html
│   ├── forgotPassword.html
│   ├── detalle.html
│   ├── perfil.html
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
└── cambio-correo-seguro.sql    # Cambio de correo con confirmación en el correo actual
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
| **Recuperación** | Desde `pages/auth.html`, el enlace **¿Has olvidado tu contraseña?** abre `pages/forgotPassword.html`. Allí se llama a `resetPasswordForEmail()` con `redirectTo` a `pages/resetPassword.html`. El enlace del correo se valida en esa página con el hash `#access_token=...&type=recovery` que genera Supabase. |

### Solicitudes de visita (web + app)

| Operación | Descripción |
|---|---|
| **CREATE** | El cliente rellena el formulario de visita. Se inserta en `solicitudes_revision` con `tipo = 'visita'`. |
| **READ** | El administrador ve todas las solicitudes en la app móvil con filtros por estado. |
| **UPDATE** | El administrador acepta o rechaza cada solicitud cambiando el campo `estado`. |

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
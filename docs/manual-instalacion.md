# Manual de Instalación — AD Motor's

## Requisitos previos

Antes de comenzar asegúrate de tener instalado:

| Herramienta | Versión mínima | Enlace |
|---|---|---|
| Node.js | 18.x o superior | [nodejs.org](https://nodejs.org) |
| npm | 9.x o superior | Incluido con Node.js |
| Git | Cualquiera | [git-scm.com](https://git-scm.com) |
| Expo CLI | Última versión | `npm install -g expo-cli` |
| EAS CLI | Última versión | `npm install -g eas-cli` |
| Cuenta de base de datos | Gratuita | Alta en el proveedor elegido |
| Cuenta de correo transaccional | Gratuita | Alta en el proveedor elegido |

---

## 1. Clonar el repositorio

```bash
git clone https://github.com/Ghuinz17/ad-motors.git
cd ad-motors
```

El repositorio contiene dos proyectos:
- `web/` — plataforma web estática
- `ADMotors/` — app móvil React Native

---

## 2. Configurar el backend

### 2.1 Crear el proyecto

1. Accede al panel de tu proveedor de base de datos e inicia sesión.
2. Crea un nuevo proyecto. Anota la **URL** y la **clave anónima** (anon key).

### 2.2 Crear las tablas

Ve al **editor SQL** de tu proveedor y ejecuta el siguiente SQL:

```sql
-- Tabla de usuarios
CREATE TABLE usuario (
  id_usuario uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  nombre     varchar,
  email      varchar,
  phone      varchar
);

-- Tabla de vehículos
CREATE TABLE vehiculo (
  id_vehiculo         text PRIMARY KEY,
  marca               varchar,
  modelo              varchar,
  descripcion         text,
  precio              numeric,
  ano_fabricacion     integer,
  tipo_combustible    varchar,
  kilometraje         integer,
  color               varchar,
  transmision         varchar,      -- MANUAL | AUTOMATICA
  potencia            integer,      -- CV
  orden               integer DEFAULT 0,
  estado              varchar DEFAULT 'activo',
  fecha_creacion      timestamptz DEFAULT now(),
  fecha_actualizacion timestamptz DEFAULT now()
);

-- Imágenes de vehículos
CREATE TABLE vehiculo_imagenes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  id_vehiculo text REFERENCES vehiculo(id_vehiculo) ON DELETE CASCADE,
  imagen      text,
  orden       integer NOT NULL DEFAULT 0,
  created_at  timestamptz DEFAULT now()
);

-- Solicitudes de visita
CREATE TABLE solicitudes_revision (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  id_vehiculo      text REFERENCES vehiculo(id_vehiculo),
  id_usuario       uuid REFERENCES auth.users(id),
  marca_modelo     varchar,
  marca            varchar,
  modelo           varchar,
  nombre_asistente varchar,
  telefono         varchar,
  fecha_visita     date,
  hora_visita      time,
  estado           varchar DEFAULT 'PENDIENTE',
  tipo             varchar DEFAULT 'visita',
  fecha_creacion   timestamptz DEFAULT now()
);
```

### 2.3 Activar Row Level Security (RLS)

```sql
-- RLS en todas las tablas
ALTER TABLE usuario           ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehiculo          ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehiculo_imagenes ENABLE ROW LEVEL SECURITY;
ALTER TABLE solicitudes_revision ENABLE ROW LEVEL SECURITY;

-- Políticas de usuario
CREATE POLICY "usuario_select" ON usuario FOR SELECT USING (auth.uid() = id_usuario);
CREATE POLICY "usuario_insert" ON usuario FOR INSERT WITH CHECK (auth.uid() = id_usuario);
CREATE POLICY "usuario_update" ON usuario FOR UPDATE USING (auth.uid() = id_usuario);
CREATE POLICY "usuario_delete" ON usuario FOR DELETE USING (auth.uid() = id_usuario);

-- Vehículos públicos
CREATE POLICY "vehiculo_public_select" ON vehiculo FOR SELECT USING (true);
CREATE POLICY "vehiculo_insert" ON vehiculo FOR INSERT WITH CHECK (true);
CREATE POLICY "vehiculo_update" ON vehiculo FOR UPDATE USING (true);
CREATE POLICY "vehiculo_delete" ON vehiculo FOR DELETE USING (true);

-- Imágenes públicas
CREATE POLICY "imagenes_public" ON vehiculo_imagenes FOR SELECT USING (true);
CREATE POLICY "imagenes_insert" ON vehiculo_imagenes FOR INSERT WITH CHECK (true);
CREATE POLICY "imagenes_delete" ON vehiculo_imagenes FOR DELETE USING (true);

-- Solicitudes
CREATE POLICY "solicitudes_select" ON solicitudes_revision FOR SELECT USING (true);
CREATE POLICY "solicitudes_insert" ON solicitudes_revision FOR INSERT WITH CHECK (true);
CREATE POLICY "solicitudes_update" ON solicitudes_revision FOR UPDATE USING (true) WITH CHECK (true);
```

### 2.3.1 Cuenta de usuario y permisos

Después de las policies anteriores, ejecuta también [`supabase/fix-cuenta.sql`](../supabase/fix-cuenta.sql). Este script:

- repara `es_admin()` para que se evalúe con permisos de propietario (`SECURITY DEFINER`);
- restaura las policies `usuario_select_own`, `usuario_insert_own`, `usuario_update_own` y `usuario_delete_own` para que el usuario pueda leer y guardar sus datos sin errores de administrador;
- crea la RPC `actualizar_mi_perfil(p_nombre, p_telefono)`, que actualiza solo la fila del usuario autenticado;
- crea un trigger que mantiene `usuario.email` sincronizado cuando cambia el correo en Auth.

Es idempotente: se puede volver a ejecutar sin perder datos. El script guarda primero las RPC y las policies y, si el rol del SQL Editor no puede crear el trigger sobre `auth.users`, muestra un aviso y continúa sin abortar el script. La RPC `eliminar_mi_cuenta()` y el resto de funciones de catálogo deben existir ya en el proyecto; si instalas desde cero, créalas antes de probar el borrado de cuenta.

#### Orden de las imágenes del vehículo

Ejecuta también [`supabase/vehiculo-imagenes-orden.sql`](../supabase/vehiculo-imagenes-orden.sql). Este script:

- añade la columna `orden` a `vehiculo_imagenes`;
- rellena el orden inicial según la fecha de subida, sin alterar el orden actual;
- crea la RPC `reordenar_imagenes(p_ids)` para guardar el orden de las miniaturas;
- añade la policy de `UPDATE` necesaria para administradores.

Es idempotente y se puede volver a ejecutar. La primera imagen de la lista (orden 0) es la portada que aparece en el catálogo y en la galería.

#### Cambio de correo con confirmación en el correo actual

Ejecuta también [`supabase/cambio-correo-seguro.sql`](../supabase/cambio-correo-seguro.sql). Este script:

- crea la tabla `public.solicitudes_cambio_correo`;
- crea la RPC `solicitar_cambio_correo(p_correo_nuevo)`, que guarda la solicitud del usuario autenticado;
- crea la RPC `confirmar_cambio_correo(p_id)`, que comprueba que la sesión se creó con un enlace de correo y aplica el cambio en `auth.users`, `auth.identities` y `public.usuario`;
- deja la tabla sin acceso directo para `anon` y `authenticated`.

Es idempotente. Sin este script, al pedir el cambio de correo la web mostrará un error claro y no se aplicará nada. La plantilla de correo que se usa es **Magic Link** (no **Change email address**), como se explica en la sección 2.7.

#### Si sale `permission denied for table administradores`

Significa que `es_admin()` se está evaluando con los permisos del usuario en lugar de los del propietario. Vuelve a ejecutar el script completo y comprueba:

```sql
select proname, prosecdef, pg_get_userbyid(proowner) as propietario
  from pg_proc
 where proname = 'es_admin';
-- prosecdef debe ser true (SECURITY DEFINER)
-- el propietario debe ser un rol con acceso a public.administradores (postgres)
```

Tras corregirlo, prueba a cambiar el teléfono desde **Mi cuenta**; el error debería desaparecer. Si usas un panel de administración, recuerda que `js/ui.js` también llama a `es_admin()` para mostrar el botón de administrador.

### 2.4 Trigger para eliminar usuario de auth al borrar de la tabla

```sql
CREATE OR REPLACE FUNCTION delete_user_from_auth()
RETURNS TRIGGER AS $$
BEGIN
  DELETE FROM auth.users WHERE id = OLD.id_usuario;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER on_usuario_deleted
  AFTER DELETE ON usuario
  FOR EACH ROW
  EXECUTE FUNCTION delete_user_from_auth();
```

### 2.5 Crear el bucket de Storage

1. Ve a **Storage** en el panel de tu proveedor.
2. Crea un bucket llamado `ad-motors-images`.
3. Marca la opción **Public bucket**.

### 2.6 Configurar SMTP para los correos de Auth

Los correos de **registro**, **recuperación de contraseña**, **cambio de correo**, **cambio de contraseña** y **confirmación del teléfono** los envía Supabase Auth, no EmailJS. Si no configuras un SMTP propio, Supabase usa un servicio de pruebas que:

- solo entrega a las direcciones que son miembros del equipo del proyecto;
- está limitado a 2 correos por hora.

Por eso un usuario real puede registrarse y no recibir nunca el código, o recibir `Email address not authorized`.

1. Ve a **Authentication → Emails → SMTP Settings**.
2. Activa **Enable custom SMTP** y rellena los datos del proveedor:
   - **Sender email**: una dirección que el proveedor te permita usar.
   - **Sender name**: `AD Motors`.
   - **Host**, **Port**, **Username** y **Password**: los del proveedor.
   - Usa el puerto `587` (STARTTLS) o `465` (SSL). Evita el `25`.
3. Guarda y prueba un registro con un correo que **no** pertenezca a tu equipo de Supabase.
4. Revisa **Authentication → Rate Limits**: con SMTP propio el límite inicial es 30 correos/hora. Súbelo si lo necesitas.

#### Gmail

- Activa la verificación en dos pasos en la cuenta de Google.
- Crea una **contraseña de aplicación** de 16 caracteres y úsala como contraseña SMTP. La contraseña normal de Gmail no funciona.
- Host `smtp.gmail.com`, puerto `587`, usuario el correo completo y remitente el mismo correo.
- Gmail limita el envío masivo (unos 500 destinatarios al día). Para producción es mejor un proveedor transaccional con dominio verificado (Resend, Brevo, SendGrid, Postmark, etc.).

#### Comprueba la longitud del código

La pantalla de verificación de `pages/auth.html` tiene **8 casillas**. En **Authentication → Sign In / Providers → Email → OTP Settings**, pon **OTP Length** en `8`. Si el proyecto usa 6 dígitos, el código correcto se marcará como incorrecto y el registro no se completará.

#### Si sale `Error sending confirmation email` o `Error sending email change email` (500)

Supabase oculta el motivo real y solo devuelve ese mensaje genérico. El registro puede haberse creado igualmente. Para ver la causa:

1. Ve a **Logs** en el panel de Supabase.
2. Filtra **Log Type: Auth** y **Level: error** (importante: no **Edge**).
3. Abre la línea del `POST /auth/v1/signup` (o `POST /auth/v1/otp` si es el enlace de cambio de correo/teléfono) y mira el campo `error` del **Raw JSON**.

Causas habituales según ese campo:

- `535 …` → usuario/contraseña SMTP incorrectos (en Gmail, genera una contraseña de aplicación nueva).
- `550 …` → el remitente no está verificado o el proveedor rechaza el destino.
- `4xx` → límite temporal de envío; espera y vuelve a intentarlo.
- `unencrypted connection` o errores TLS → usa el puerto `587` con STARTTLS o `465`.
- `email_address_not_authorized` → sigues con el SMTP integrado; configura el propio.
- `over_email_send_rate_limit` / 429 → has agotado el límite (2/hora integrado, 30/hora propio por defecto).

Si el intento falló después de crear el usuario, en **Authentication → Users** puede aparecer como no confirmado. Bórralo o, una vez arreglado el SMTP, pulsa **Reenviar código** en la web.

Tras corregirlo, prueba de nuevo el registro o solicita un correo nuevo desde **Mi cuenta** si era un cambio: el intento anterior que falló ya no sirve.

> **Prueba rápida sin correo:** puedes desactivar **Confirm email** en **Authentication → Sign In / Providers → Email**. La web detecta que `signUp` devuelve sesión y entra directamente, sin pedir OTP. No lo dejes así en producción: permitiría registros con correos falsos.

### 2.7 Configurar plantillas de email en el backend

Los correos de cuenta (**registro**, **cambio de correo**, **cambio de contraseña** y **confirmación del teléfono**) los envía **Supabase Auth** usando el SMTP configurado. EmailJS queda reservado para las visitas y el formulario de soporte: el cambio de correo ya no usa EmailJS.

Ve a **Authentication → Emails → Email Templates** y revisa estas plantillas. Las notificaciones de seguridad (**Password changed**, **Email address changed**) solo se envían si están activadas en esa sección; si no ves la opción, revisa que las plantillas de notificaciones de seguridad estén disponibles en tu proyecto.

#### Confirm signup (registro)

Debe incluir el código de 8 dígitos `{{ .Token }}`. Es el código que el usuario escribe en las 8 casillas de `pages/auth.html`.

#### Reset password (recuperación de contraseña)

Es la plantilla que se envía cuando el usuario pulsa **He olvidado mi contraseña** en `pages/auth.html`.

- El enlace debe usar `{{ .ConfirmationURL }}`; no escribas la URL a mano.
- La web llama a `resetPasswordForEmail()` con `redirectTo` apuntando a `pages/resetPassword.html`.
- Ejemplo de botón:

```html
<p>Has solicitado restablecer la contraseña de tu cuenta de AD Motor´s.</p>
<p>
  <a href="{{ .ConfirmationURL }}"
     style="display:inline-block;padding:12px 24px;background:#e63946;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">
    Crear nueva contraseña
  </a>
</p>
<p>Si no has sido tú, ignora este mensaje. El enlace caduca y solo puede usarse una vez.</p>
```

- Añade `https://<tu-dominio>/pages/resetPassword.html` (o `https://<tu-dominio>/**`) a **Authentication → URL Configuration → Redirect URLs**.
- `pages/resetPassword.html` ya existente acepta el hash `#access_token=...&refresh_token=...&type=recovery` que genera Supabase con `{{ .ConfirmationURL }}`.
- Al cambiar la contraseña se muestra la confirmación y se envía el aviso **Password changed** si está activado.

#### Change email address (cambio de correo)

**Importante:** el flujo nativo de Supabase envía el correo de confirmación al buzón **nuevo** (o a ambos si activas *Secure email change*). No existe una opción nativa para enviarlo solo al buzón **antiguo**. Por eso la web usa un flujo propio:

1. El usuario pide el cambio en **Mi cuenta**.
2. La RPC `solicitar_cambio_correo()` guarda la solicitud en `public.solicitudes_cambio_correo`.
3. La web envía un enlace de la plantilla **Magic Link** al correo **actual** del usuario, con `?ok=correo&solicitud=<uuid>`.
4. Al pulsar el botón, `pages/confirm.html` llama a la RPC `confirmar_cambio_correo()`, que aplica el cambio en `auth.users`, `auth.identities` y `public.usuario`, y muestra la pantalla de proceso completado.

Requisitos:

- Ejecuta una vez [`supabase/cambio-correo-seguro.sql`](../supabase/cambio-correo-seguro.sql) en el SQL Editor de Supabase. Crea la tabla de solicitudes, las dos RPC y los permisos.
- Configura la plantilla **Magic Link** como se explica en el apartado siguiente. Es la plantilla que recibe el correo actual.
- La plantilla **Change email address** ya no se usa para este flujo; puedes dejarla como está.
- **Secure email change** no afecta a este flujo. Puedes dejarlo como prefieras.

> Si no ejecutas el script SQL, la web mostrará un error claro al pedir el cambio (*"Falta configurar la base de datos..."*). No se aplicará ningún cambio.

#### Password changed (contraseña)

Activa el aviso **Password changed** en **Authentication → Emails**; es el correo que se envía al cambiar la contraseña. Añade un botón a la pantalla de confirmación:

```html
<p>Tu contraseña se ha cambiado correctamente.</p>
<p>
  <a href="{{ .SiteURL }}/pages/confirm.html?ok=password"
     style="display:inline-block;padding:12px 24px;background:#e63946;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">
    Confirmar cambio
  </a>
</p>
<p>Si no has sido tú, restablece la contraseña y contacta con soporte.</p>
```

La web no envía un segundo correo de contraseña: usa este aviso de Supabase. `pages/confirm.html?ok=password` muestra el proceso completado, confirma el cambio y vuelve al inicio a los 10 segundos.

> **Site URL:** en **Authentication → URL Configuration**, `Site URL` debe ser la raíz del sitio (`https://<tu-dominio>`), no una página concreta como `index.html`. La plantilla de contraseña usa `{{ .SiteURL }}` para construir el botón.

> **Secure password change:** si está activado, Supabase puede pedir un código de reautenticación cuando la sesión tiene más de 24 horas. Como este flujo no usa códigos numéricos, desactívalo si quieres que el cambio de contraseña se aplique directamente y solo se envíe el aviso con el botón.

#### Magic Link or OTP (confirmación de correo y teléfono)

Esta plantilla se usa para **dos** cosas:

- el enlace que confirma el **cambio de correo** y que llega al correo **actual**;
- el aviso de **cambio de teléfono**.

Configúrala con un botón y sin código numérico. El `.Data.cambio_correo_pendiente` solo existe cuando la solicitud es un cambio de correo:

```html
{{ if .Data.cambio_correo_pendiente }}
<p>Has solicitado cambiar el correo de tu cuenta de AD Motor´s a
   <strong>{{ .Data.cambio_correo_pendiente }}</strong>.</p>
<p>Pulsa el botón para confirmar el cambio. El cambio se aplicará en ese momento.</p>
{{ else }}
<p>Se ha actualizado el teléfono de tu cuenta de AD Motor´s.</p>
<p>Pulsa el botón para confirmar el cambio.</p>
{{ end }}
<p>
  <a href="{{ .ConfirmationURL }}"
     style="display:inline-block;padding:12px 24px;background:#e63946;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">
    Confirmar cambio
  </a>
</p>
<p>Si no has sido tú, ignora este mensaje y contacta con soporte.</p>
```

> **Plantilla lista para copiar:** tienes el diseño completo, con la cabecera de AD Motor's, el detalle de la solicitud y el botón, en [`formato-magic-link.html`](../formato-magic-link.html). Pega su contenido en el cuerpo de la plantilla **Magic Link**. Usa el asunto *"Confirma el cambio de tu cuenta — AD Motor's"*.

- No incluyas `{{ .Token }}` si no quieres que aparezca un código numérico.
- El enlace de cambio de correo vuelve a `pages/confirm.html?ok=correo&solicitud=...` y aplica el cambio al pulsar el botón.
- El enlace de teléfono vuelve a `pages/confirm.html?ok=telefono`, muestra el proceso completado y redirige al inicio a los 10 segundos.
- Esta plantilla también se usa para el login sin contraseña; la web no ofrece ese login, así que puedes personalizarla como confirmación de cambios.
- Si tu proyecto no admite las condicionales `{{ if ... }}`, usa un texto genérico: *"Has solicitado un cambio en tu cuenta. Pulsa el botón para confirmar."*

#### Redirect URLs

Añade a **Authentication → URL Configuration → Redirect URLs**:

```text
https://<tu-dominio>/confirm.html
https://<tu-dominio>/confirm.html**
https://<tu-dominio>/pages/confirm.html
https://<tu-dominio>/pages/confirm.html**
https://<tu-dominio>/pages/perfil.html
https://<tu-dominio>/pages/resetPassword.html
```

Si el panel limita el número de Redirect URLs, puedes sustituir las anteriores por una sola entrada con comodín:

```text
https://<tu-dominio>/**
```

Esa entrada cubre también `pages/resetPassword.html`, `pages/confirm.html`, `pages/perfil.html` y cualquier parámetro de la URL.

Para probar en local con Live Server, añade también las URLs que uses (el puerto puede variar):

```text
http://localhost:5500/pages/confirm.html
http://localhost:5500/pages/confirm.html**
http://127.0.0.1:5500/pages/confirm.html
http://127.0.0.1:5500/pages/confirm.html**
```

> **Aviso de correo cambiado:** con este flujo propio, el correo antiguo ya recibe el enlace de confirmación; no se envía el aviso nativo **Email address changed** de Supabase porque el cambio no pasa por `updateUser({ email })`. Puedes dejar esa notificación activada o desactivada; no afecta al cambio.

> **`Auth session missing!`:** este error aparece cuando se abre un enlace caducado, ya usado o en otro navegador. La página `confirm.html` lo explica y pide solicitar un enlace nuevo. No se debe a un fallo del SMTP.

### 2.8 Chatbot de citas y Google Calendar

El chatbot flotante de `index.html` y `pages/detalle.html` reserva citas guiadas por botones, sin IA externa. La disponibilidad real vive en Supabase; Google Calendar recibe una copia automática de cada cita confirmada.

#### 1. Ejecutar el SQL de citas

En **Supabase → SQL Editor**, ejecuta el archivo completo [`supabase/chatbot-citas.sql`](../supabase/chatbot-citas.sql). Es idempotente y:

- añade a `solicitudes_revision` las columnas `duracion_min`, `google_event_id`, `google_sync_estado`, `google_sync_error` y `google_sync_at`;
- crea `configuracion_citas` (una sola fila, con `intervalo_min` para el paso de huecos), `dias_bloqueados_citas` (días completos) y `franjas_bloqueadas_citas` (franjas horarias), con RLS de solo lectura para administradores;
- crea las RPC `obtener_info_citas()`, `obtener_horas_disponibles()`, `obtener_dias_disponibles()`, `obtener_disponibilidad_rango()`, `crear_cita_chatbot()`, `guardar_configuracion_citas()`, `bloquear_dia_cita()`, `desbloquear_dia_cita()`, `obtener_bloqueos_citas()`, `bloquear_franja_cita()`, `desbloquear_franja_cita()`, `confirmar_solicitud_visita()`, `cancelar_cita()` y `reintentar_sincronizacion_cita()`;
- instala el trigger `validar_cita_visita()`, que valida en la propia base de datos el bloqueo nocturno **21:00–09:00**, las franjas bloqueadas y la capacidad sin solapar citas, aunque la petición no venga del chatbot.

> Si ya habías ejecutado una versión anterior del archivo, vuelve a ejecutarlo completo en **SQL Editor** para añadir la columna `intervalo_min`, la tabla de franjas bloqueadas, la búsqueda por rangos y las funciones actualizadas. Es idempotente y no borra datos.

Configuración inicial: lunes a viernes, `09:00–21:00`; cada cita dura 60 minutos y puede empezar cada 30 minutos (última cita `20:00–21:00`), capacidad 1 y 30 días de antelación máxima. Desde el panel de administración solo se gestionan los bloqueos por fecha en **Calendario de disponibilidad**.

#### 2. Preparar Google Calendar

1. En **Google Cloud Console**, habilita **Google Calendar API** en el proyecto.
2. Crea una **cuenta de servicio** y descarga su clave en formato JSON.
3. En Google Calendar, abre **Configuración y compartir** del calendario que uses como principal (por ejemplo, el calendario «Citas AD Motor´s» visible en el iPhone) y compártelo con el correo de la cuenta de servicio con permiso **Hacer cambios en eventos**.
4. Copia el **ID del calendario** (Configuración del calendario → Integrar calendario → ID del calendario).

> **Seguridad:** el JSON de la cuenta de servicio contiene una clave privada. No lo subas al repositorio, no lo publiques y no lo guardes en Supabase Storage. El archivo `.gitignore` ya excluye `ad-motors-citas-*.json`, `*service-account*.json` y `informacioncalendario.txt`. Si la clave se filtra, bórrala en Google Cloud y crea otra.

#### 3. Crear los secrets en Supabase

En **Supabase → Edge Functions → Secrets** (o **Project Settings → Edge Functions**) crea estos tres secrets de la función:

| Secret | Valor |
|---|---|
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Contenido completo del JSON de la cuenta de servicio |
| `GOOGLE_CALENDAR_ID` | ID del calendario compartido |
| `CALENDAR_WEBHOOK_SECRET` | Cadena larga y aleatoria inventada por ti (se usará en la cabecera del webhook) |

También puedes crearlos con la CLI:

```bash
npx supabase secrets set \
  GOOGLE_SERVICE_ACCOUNT_JSON="$(cat ruta/al/archivo.json)" \
  GOOGLE_CALENDAR_ID="TU_CALENDAR_ID" \
  CALENDAR_WEBHOOK_SECRET="TU_SECRETO_LARGO" \
  --project-ref TU_PROJECT_REF
```

En PowerShell, pasa el JSON leído con `Get-Content -Raw` o cópialo desde el panel para evitar problemas de comillas.

#### 4. Desplegar la función Edge

El código está en [`supabase/functions/google-calendar/index.ts`](../supabase/functions/google-calendar/index.ts). Despliégalo con la CLI:

```bash
npx supabase functions deploy google-calendar --no-verify-jwt --project-ref TU_PROJECT_REF
```

O desde el panel: **Edge Functions → Deploy a new function**, nombre `google-calendar`, pega el contenido de `index.ts` y desactiva la verificación JWT de la función.

> La función no usa la sesión de usuario: el webhook la autentica con la cabecera `x-calendar-secret`. Por eso se despliega sin verificación JWT; el secreto compartido se comprueba dentro de la función y las credenciales de Google solo existen como secrets.

#### 5. Crear el Database Webhook

En **Supabase → Integrations → Webhooks → Create a new webhook**:

- **Nombre:** `google-calendar-citas`
- **Tabla:** `public.solicitudes_revision`
- **Eventos:** `Insert` y `Update`
- **Tipo:** **Supabase Edge Functions** → función `google-calendar` (o **HTTP Request** a `https://TU_PROJECT_REF.supabase.co/functions/v1/google-calendar` con método `POST`)
- **Cabeceras:**
  - `Content-Type: application/json`
  - `x-calendar-secret: TU_SECRETO_LARGO` (el mismo valor de `CALENDAR_WEBHOOK_SECRET`)

Guarda el webhook. La función solo procesa filas con `tipo = 'visita'` y `google_sync_estado = 'PENDIENTE'`:

- cita del chatbot o solicitud confirmada por el administrador → crea o actualiza el evento en Google Calendar;
- cita cancelada → borra el evento;
- fallo de Google → la cita se conserva y queda con `google_sync_estado = 'ERROR'` para reintentar desde el panel.

#### 6. Comprobar en producción

1. Inicia sesión con un usuario normal y pulsa **Asistente de AD Motor´s** en la web.
2. Reserva un hueco futuro y comprueba que aparece en **Mis solicitudes** como **Confirmada**.
3. En **Administración → Solicitudes de visita** debe figurar el estado **Google Calendar OK**; el evento debe aparecer en el calendario compartido y, por tanto, en el iPhone.
4. Cancela esa cita de prueba desde el panel y verifica que desaparece de Google Calendar.
5. Prueba una solicitud del formulario actual: al pulsarla como administrador (**Confirmar**), debe crearse el evento.
6. En **Administración → Calendario de disponibilidad**, bloquea una franja en un día laborable (por ejemplo, de 09:00 a 12:00) y comprueba que, al indicar ese día en el chatbot con una franja que incluya la bloqueada, solo ofrece los huecos libres a partir de las 12:00; desbloquéala después.
7. Escribe en el cuadro de texto del chat «¿Dónde están los coches?» y «¿Tienen garantía?» y comprueba que responde con la información de la web y los botones de acción. Si quieres concretar la dirección o las condiciones de garantía, edita `RESPUESTAS_FAQ` al inicio de `js/chatbot.js`.
8. Si algo falla, revisa **Edge Functions → google-calendar → Logs** y pulsa **Reintentar sync** en el panel.

---

## 3. Configurar EmailJS (visitas y soporte)

Los correos de **cuenta** (registro, cambios de correo/contraseña/teléfono y recuperación) no usan EmailJS: se configuran en la sección 2.7 con Supabase Auth. EmailJS solo se usa para las visitas y el formulario de soporte.

1. Crea una cuenta en tu proveedor de correo transaccional.
2. Ve a **Email Services** y conecta tu cuenta de Gmail.
3. Crea una plantilla con el HTML de `web/email-templates/emailjs-unificada.html`.
4. En cada plantilla, configura el campo **To email** como `{{to_email}}`.
5. Crea una segunda cuenta en el proveedor de correo para el formulario de soporte.
6. En la segunda cuenta, crea una plantilla con el HTML de `emailjs-soporte.html`.
7. Anota los IDs de servicio, plantillas y clave pública de ambas cuentas.

---

## 4. Variables de entorno y configuración

### Web — editar `js/config.js`

```js
const decodeConfig      = (value) => atob(value);
const SUPABASE_URL      = decodeConfig('URL_CODIFICADA_EN_BASE64');
const SUPABASE_ANON_KEY = decodeConfig('CLAVE_CODIFICADA_EN_BASE64');

const EMAILJS_PUBLIC_KEY              = 'TU_PUBLIC_KEY';
const EMAILJS_SERVICE_ID              = 'service_xxxxxxx';
const EMAILJS_TEMPLATE_VISITA_CLIENTE = 'template_xxxxxxx';

const EMAILJS_PUBLIC_KEY_SOPORTE  = 'TU_SEGUNDA_PUBLIC_KEY';
const EMAILJS_SERVICE_ID_SOPORTE  = 'service_xxxxxxx';
const EMAILJS_TEMPLATE_SOPORTE    = 'template_xxxxxxx';

const ADMIN_EMAIL = 'tuemail@gmail.com';
```

### App móvil — crear `.env.local` en la raíz de `ADMotors/`

```env
EXPO_PUBLIC_SUPABASE_URL=https://TU_PROYECTO.DOMINIO
EXPO_PUBLIC_SUPABASE_KEY=TU_CLAVE_ANONIMA
```

---

## 5. Ejecutar la web en local

La web es estática — no necesita servidor. Abre `web/index.html` directamente en el navegador o usa una extensión como **Live Server** en VS Code.

---

## 6. Ejecutar la app móvil en desarrollo

```bash
cd ADMotors

# Instalar dependencias
npm install --legacy-peer-deps

# Instalar módulos de notificaciones
npx expo install expo-notifications expo-device

# Iniciar el servidor de desarrollo
npx expo start
```

Escanea el código QR con la app **Expo Go** en tu dispositivo Android para probar en tiempo real.

---

## 7. Generar el APK de Android

```bash
# Iniciar sesión en Expo
eas login

# Build de prueba (APK directo)
eas build --platform android --profile preview

# Build de producción (AAB para Play Store)
eas build --platform android --profile production
```

Una vez completado el build, descarga el APK desde [expo.dev](https://expo.dev) e instálalo en tu dispositivo habilitando la opción **Instalar de fuentes desconocidas** en los ajustes de Android.

---

## 8. Desplegar la web en Vercel

1. Sube el proyecto a un repositorio de GitHub.
2. Ve a [vercel.com](https://vercel.com) e importa el repositorio.
3. Configura el directorio raíz como la carpeta `web/`.
4. Pulsa **Deploy**.
5. Copia la URL generada y configúrala en el panel de autenticación de tu backend → **URL Configuration**.

---

## 9. Configurar URL en el backend tras el despliegue

1. Ve a **Authentication → URL Configuration** en el panel de tu backend.
2. **Site URL**: `https://tu-proyecto.vercel.app`
3. **Redirect URLs**: `https://tu-proyecto.vercel.app/**`
4. Guarda los cambios.
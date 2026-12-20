// ============================================================
// AD Motor´s — Sincronización de citas con Google Calendar
//
// Función Edge invocada por un Database Webhook de Supabase sobre
// public.solicitudes_revision. Verifica el secreto compartido,
// reclamación atómica de la fila pendiente y crea / actualiza / borra
// el evento en el calendario de la cuenta de servicio.
//
// Secrets necesarios en la función:
//   GOOGLE_SERVICE_ACCOUNT_JSON  (JSON completo de la cuenta de servicio)
//   GOOGLE_CALENDAR_ID           (correo/ID del calendario compartido)
//   CALENDAR_WEBHOOK_SECRET      (cabecera x-calendar-secret del webhook)
//
// SUPABASE_URL y la clave de servicio (SUPABASE_SECRET_KEYS o, en
// proyectos antiguos, SUPABASE_SERVICE_ROLE_KEY) los inyecta Supabase.
// ============================================================

import "jsr:@supabase/functions-js@^2.0.0/edge-runtime.d.ts";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_CALENDAR_API = "https://www.googleapis.com/calendar/v3";
const TIMEZONE = "Europe/Madrid";
const SCOPE = "https://www.googleapis.com/auth/calendar";

// deno-lint-ignore no-explicit-any
type JsonRecord = Record<string, any>;

let serviceAccountCache: JsonRecord | null = null;
let tokenCache: { token: string; expiresAt: number } | null = null;

function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Falta configurar el secret ${name}`);
  return value;
}

function jsonResponse(body: JsonRecord, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function getServiceAccount(): JsonRecord {
  if (serviceAccountCache) return serviceAccountCache;
  let parsed: JsonRecord;
  try {
    parsed = JSON.parse(requireEnv("GOOGLE_SERVICE_ACCOUNT_JSON"));
  } catch (err) {
    throw new Error(
      `GOOGLE_SERVICE_ACCOUNT_JSON no es un JSON válido: ${
        String((err as Error)?.message || err).slice(0, 120)
      }`,
    );
  }
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error(
      "GOOGLE_SERVICE_ACCOUNT_JSON no contiene client_email o private_key",
    );
  }
  serviceAccountCache = parsed;
  return parsed;
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === "string"
    ? new TextEncoder().encode(input)
    : input;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function getAccessToken(): Promise<string> {
  if (tokenCache && Date.now() < tokenCache.expiresAt - 60_000) {
    return tokenCache.token;
  }

  const sa = getServiceAccount();
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(JSON.stringify({
    iss: sa.client_email,
    scope: SCOPE,
    aud: GOOGLE_TOKEN_URL,
    iat: now,
    exp: now + 3600,
  }));
  const signingInput = `${header}.${payload}`;

  const pem = String(sa.private_key).replace(/\\n/g, "\n");
  const pemBody = pem
    .replace("-----BEGIN PRIVATE KEY-----", "")
    .replace("-----END PRIVATE KEY-----", "")
    .replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pemBody), (c) => c.charCodeAt(0));

  const key = await crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );
  const assertion =
    `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(
      `Google token ${res.status}: ${text.slice(0, 400)}`,
    );
  }
  const data = await res.json();
  if (!data.access_token) {
    throw new Error("Google no devolvió access_token");
  }
  tokenCache = {
    token: data.access_token,
    expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000,
  };
  return tokenCache.token;
}

function supabaseUrl(): string {
  return requireEnv("SUPABASE_URL").replace(/\/+$/, "");
}

function supabaseSecretKey(): string {
  // Proyectos nuevos: SUPABASE_SECRET_KEYS es un JSON con las claves secretas.
  const secretKeys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (secretKeys) {
    try {
      const parsed = JSON.parse(secretKeys);
      if (typeof parsed === "string" && parsed) return parsed;
      if (parsed && typeof parsed === "object") {
        if (typeof parsed.default === "string" && parsed.default) {
          return parsed.default;
        }
        const first = Object.values(parsed).find((value): value is string =>
          typeof value === "string" && value.length > 0
        );
        if (first) return first;
      }
    } catch {
      // Si el formato no es JSON válido, probar la variable heredada.
    }
  }

  // Proyectos con la clave service_role clásica.
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;

  throw new Error(
    "Falta configurar la clave de servicio de Supabase " +
      "(SUPABASE_SECRET_KEYS o SUPABASE_SERVICE_ROLE_KEY)",
  );
}

function supabaseHeaders(): Record<string, string> {
  const key = supabaseSecretKey();
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
}

// Reclama la fila de forma atómica: solo una ejecución puede pasar de
// PENDIENTE a SINCRONIZANDO. Evita crear eventos duplicados.
async function claimCita(id: string): Promise<JsonRecord | null> {
  const url = `${supabaseUrl()}/rest/v1/solicitudes_revision` +
    `?id=eq.${encodeURIComponent(id)}&google_sync_estado=eq.PENDIENTE`;
  const res = await fetch(url, {
    method: "PATCH",
    headers: { ...supabaseHeaders(), Prefer: "return=representation" },
    body: JSON.stringify({
      google_sync_estado: "SINCRONIZANDO",
      google_sync_at: new Date().toISOString(),
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(
      `No se pudo reclamar la cita (${res.status}): ${text.slice(0, 250)}`,
    );
  }
  const rows = await res.json();
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function patchCita(
  id: string,
  patch: JsonRecord,
  filtroExtra = "",
): Promise<JsonRecord[]> {
  const url = `${supabaseUrl()}/rest/v1/solicitudes_revision` +
    `?id=eq.${encodeURIComponent(id)}${filtroExtra}`;
  const res = await fetch(url, {
    method: "PATCH",
    headers: { ...supabaseHeaders(), Prefer: "return=representation" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(
      `No se pudo actualizar la cita (${res.status}): ${text.slice(0, 250)}`,
    );
  }
  const rows = await res.json();
  return Array.isArray(rows) ? rows : [];
}

async function fetchEmailUsuario(idUsuario: string): Promise<string> {
  if (!idUsuario) return "";
  try {
    const url = `${supabaseUrl()}/rest/v1/usuario` +
      `?id_usuario=eq.${encodeURIComponent(idUsuario)}&select=email`;
    const res = await fetch(url, { headers: supabaseHeaders() });
    if (!res.ok) return "";
    const rows = await res.json();
    return rows?.[0]?.email || "";
  } catch {
    return "";
  }
}

function normalizarHora(value: unknown): string {
  const match = String(value || "").match(/^(\d{2}):(\d{2})/);
  if (!match) throw new Error("La cita no tiene una hora válida");
  const horas = Number(match[1]);
  const minutos = Number(match[2]);
  if (horas > 23 || minutos > 59) {
    throw new Error("La cita no tiene una hora válida");
  }
  return `${match[1]}:${match[2]}`;
}

function sumarMinutos(hora: string, minutos: number): string {
  const [h, m] = hora.split(":").map(Number);
  const total = h * 60 + m + minutos;
  const hh = String(Math.floor(total / 60)).padStart(2, "0");
  const mm = String(total % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

function buildEvento(cita: JsonRecord, email: string): JsonRecord {
  const fecha = String(cita.fecha_visita || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    throw new Error("La cita no tiene una fecha válida");
  }
  const hora = normalizarHora(cita.hora_visita);
  const duracion = Math.max(15, Number(cita.duracion_min) || 60);
  const horaFin = sumarMinutos(hora, duracion);

  const marca = String(cita.marca || "").trim();
  const modelo = String(cita.modelo || "").trim();
  const vehiculo = String(cita.marca_modelo || `${marca} ${modelo}`).trim() ||
    "Vehículo";
  const nombre = String(cita.nombre_asistente || "Cliente").trim();
  const telefono = String(cita.telefono || "").trim();

  const descripcion = [
    "Cita confirmada desde la web de AD Motor´s.",
    "",
    `Cliente: ${nombre}`,
    `Teléfono: ${telefono || "—"}`,
    `Email: ${email || "—"}`,
    `Vehículo: ${vehiculo}`,
    `Duración: ${duracion} min.`,
    "",
    "La cita está registrada en la agenda interna de AD Motor´s.",
  ].join("\n");

  return {
    summary: `Visita AD Motor´s — ${vehiculo}`,
    description: descripcion,
    start: { dateTime: `${fecha}T${hora}:00`, timeZone: TIMEZONE },
    end: { dateTime: `${fecha}T${horaFin}:00`, timeZone: TIMEZONE },
    status: "confirmed",
    reminders: { useDefault: true },
    extendedProperties: { private: { admotors_cita_id: String(cita.id) } },
  };
}

async function calendarFetch(
  path: string,
  init: RequestInit,
  token: string,
): Promise<Response> {
  const calendarId = encodeURIComponent(requireEnv("GOOGLE_CALENDAR_ID"));
  return await fetch(
    `${GOOGLE_CALENDAR_API}/calendars/${calendarId}/events${path}`,
    {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init.headers || {}),
      },
    },
  );
}

async function leerError(res: Response): Promise<string> {
  const text = await res.text();
  return `Google Calendar ${res.status}: ${text.slice(0, 400)}`;
}

async function sincronizarCita(cita: JsonRecord): Promise<JsonRecord> {
  const token = await getAccessToken();
  const ahora = new Date().toISOString();

  if (cita.estado === "CONFIRMADA") {
    const email = await fetchEmailUsuario(String(cita.id_usuario || ""));
    const evento = buildEvento(cita, email);
    let eventId: string | null = cita.google_event_id
      ? String(cita.google_event_id)
      : null;
    let creado = false;

    if (eventId) {
      const res = await calendarFetch(
        `/${encodeURIComponent(eventId)}`,
        { method: "PATCH", body: JSON.stringify(evento) },
        token,
      );
      if (res.status === 404 || res.status === 410) {
        eventId = null; // Evento borrado manualmente: se vuelve a crear.
      } else if (!res.ok) {
        throw new Error(await leerError(res));
      }
    }

    if (!eventId) {
      const res = await calendarFetch(
        "",
        { method: "POST", body: JSON.stringify(evento) },
        token,
      );
      if (!res.ok) throw new Error(await leerError(res));
      const created = await res.json();
      if (!created?.id) throw new Error("Google Calendar no devolvió el ID del evento");
      eventId = String(created.id);
      creado = true;
    }

    // Guardar solo si la cita sigue confirmada. Si se canceló mientras
    // se sincronizaba, el PATCH no actualiza nada y retiramos el evento.
    const guardado = await patchCita(
      cita.id,
      {
        google_event_id: eventId,
        google_sync_estado: "SINCRONIZADA",
        google_sync_error: null,
        google_sync_at: ahora,
      },
      "&estado=eq.CONFIRMADA",
    );

    if (!guardado.length) {
      const del = await calendarFetch(
        `/${encodeURIComponent(eventId)}`,
        { method: "DELETE" },
        token,
      );
      if (!del.ok && del.status !== 404 && del.status !== 410) {
        throw new Error(await leerError(del));
      }
      await patchCita(
        cita.id,
        {
          google_event_id: null,
          google_sync_estado: "NO_APLICA",
          google_sync_error: null,
          google_sync_at: new Date().toISOString(),
        },
        "&estado=neq.CONFIRMADA",
      );
      return { accion: "cancelada-durante-sincronizacion" };
    }

    return { accion: creado ? "creado" : "actualizado", eventId };
  }

  if (cita.estado === "CANCELADA") {
    const teniaEvento = Boolean(cita.google_event_id);
    if (teniaEvento) {
      const res = await calendarFetch(
        `/${encodeURIComponent(String(cita.google_event_id))}`,
        { method: "DELETE" },
        token,
      );
      if (!res.ok && res.status !== 404 && res.status !== 410) {
        throw new Error(await leerError(res));
      }
    }

    await patchCita(cita.id, {
      google_event_id: null,
      google_sync_estado: teniaEvento ? "SINCRONIZADA" : "NO_APLICA",
      google_sync_error: null,
      google_sync_at: ahora,
    });

    return { accion: teniaEvento ? "cancelado" : "sin-evento" };
  }

  // Estado no sincronizable (por ejemplo, PENDIENTE): no dejar la fila bloqueada.
  await patchCita(cita.id, {
    google_sync_estado: "NO_APLICA",
    google_sync_error: null,
  });
  return { accion: "omitido" };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Método no permitido" }, 405);
  }

  // 1. Verificar el secreto compartido con el webhook.
  const expectedSecret = Deno.env.get("CALENDAR_WEBHOOK_SECRET");
  if (!expectedSecret) {
    console.error("CALENDAR_WEBHOOK_SECRET no está configurado");
    return jsonResponse({ error: "Función sin configurar" }, 500);
  }
  const providedSecret = req.headers.get("x-calendar-secret") || "";
  if (providedSecret !== expectedSecret) {
    console.warn(
      "Petición rechazada: cabecera x-calendar-secret ausente o incorrecta",
    );
    return jsonResponse({ error: "No autorizado" }, 401);
  }

  // 2. Leer el payload del Database Webhook.
  let payload: JsonRecord;
  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ error: "JSON no válido" }, 400);
  }

  if (
    (payload?.schema && payload.schema !== "public") ||
    (payload?.table && payload.table !== "solicitudes_revision")
  ) {
    return jsonResponse({ ok: true, ignored: "tabla" });
  }

  const id = payload?.record?.id || payload?.old_record?.id;
  if (!id) return jsonResponse({ ok: true, ignored: "sin-id" });

  // 3. Reclamar la fila (solo si sigue pendiente de sincronizar).
  let cita: JsonRecord | null;
  try {
    cita = await claimCita(String(id));
  } catch (err) {
    const message = String((err as Error)?.message || err).slice(0, 400);
    console.error("Error reclamando cita:", message);
    // Dejar constancia del fallo para que el administrador pueda reintentar.
    try {
      await patchCita(
        String(id),
        {
          google_sync_estado: "ERROR",
          google_sync_error: message,
          google_sync_at: new Date().toISOString(),
        },
        "&google_sync_estado=eq.PENDIENTE",
      );
    } catch (patchErr) {
      console.error("No se pudo guardar el error de reclamación:", patchErr);
    }
    return jsonResponse({ ok: false, error: message }, 500);
  }

  if (!cita) return jsonResponse({ ok: true, ignored: "sin-cambios-pendientes" });

  if (cita.tipo !== "visita") {
    try {
      await patchCita(cita.id, { google_sync_estado: "NO_APLICA" });
    } catch { /* no crítico */ }
    return jsonResponse({ ok: true, ignored: "tipo" });
  }

  // 4. Crear, actualizar o borrar el evento.
  try {
    const result = await sincronizarCita(cita);
    return jsonResponse({ ok: true, ...result });
  } catch (err) {
    const message = String((err as Error)?.message || err).slice(0, 800);
    console.error("Error sincronizando con Google Calendar:", message);
    try {
      await patchCita(cita.id, {
        google_sync_estado: "ERROR",
        google_sync_error: message,
        google_sync_at: new Date().toISOString(),
      });
    } catch (patchErr) {
      console.error("No se pudo guardar el error de sincronización:", patchErr);
    }
    // 200 para que el webhook no se quede reintentando; el admin reintenta.
    return jsonResponse({ ok: false, error: message }, 200);
  }
});

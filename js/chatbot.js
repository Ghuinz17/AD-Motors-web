// ============================================================
// AD Motor´s — Chatbot de reserva de visitas
//
// Widget flotante guiado por botones. No usa IA externa:
// consulta la configuración y la disponibilidad real en Supabase
// y crea la cita confirmada mediante la RPC crear_cita_chatbot.
// Se incluye en index.html y pages/detalle.html.
// ============================================================

(function () {
  "use strict";

  const DIAS_NOMBRE = {
    1: "lunes",
    2: "martes",
    3: "miércoles",
    4: "jueves",
    5: "viernes",
    6: "sábado",
    7: "domingo",
  };

  const state = {
    started: false,
    token: 0,
    user: null,
    perfil: { nombre: "", telefono: "" },
    cfg: null,
    vehiculos: [],
    vehiculo: null,
    fecha: null,
    hora: null,
    nombre: "",
    telefono: "",
    inputMode: null,
    busy: false,
  };

  const els = {};

  /* ---------- Utilidades ---------- */
  const esc = (value) => escapeHtml(value);

  function normalizarTelefono(value) {
    let digits = String(value || "").replace(/\D/g, "");
    if (digits.length === 11 && digits.startsWith("34")) {
      digits = digits.slice(-9);
    }
    return digits.length === 9 ? digits : "";
  }

  function fechaCorta(fecha) {
    if (!fecha) return "";
    try {
      return new Date(`${fecha}T12:00:00`).toLocaleDateString("es-ES", {
        weekday: "short",
        day: "numeric",
        month: "short",
      });
    } catch {
      return fecha;
    }
  }

  function fechaLarga(fecha) {
    if (!fecha) return "";
    try {
      return new Date(`${fecha}T12:00:00`).toLocaleDateString("es-ES", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      });
    } catch {
      return fecha;
    }
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function fechaISO(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  function sumarDias(date, dias) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + dias);
  }

  function hoyLocal() {
    const ahora = new Date();
    return new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
  }

  function minFechaCita() {
    return fechaISO(sumarDias(hoyLocal(), 1));
  }

  function maxFechaCita() {
    const dias = Number(state.cfg?.dias_anticipacion) || 30;
    return fechaISO(sumarDias(hoyLocal(), dias));
  }

  function timeToMinutes(value) {
    const [h, m] = String(value || "").split(":").map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return NaN;
    return h * 60 + m;
  }

  function horaCorta(value) {
    return String(value || "").slice(0, 5);
  }

  function nombreVehiculo(v) {
    if (!v) return "Vehículo";
    return `${v.marca || ""} ${v.modelo || ""}`.trim() || "Vehículo";
  }

  function vehiculoEstaDisponible(v) {
    if (!v) return false;
    if (typeof vehiculoDisponible === "function") {
      return vehiculoDisponible(v);
    }
    const estado = String(v.estado || "").toLowerCase();
    return estado !== "vendido" && estado !== "reservado" &&
      v.reservado !== true;
  }

  function getBase() {
    if (typeof getBasePath === "function") return getBasePath();
    return window.location.pathname.includes("/pages/") ? "../" : "./";
  }

  function urlLogin() {
    const destino = window.location.pathname + window.location.search;
    return `${getBase()}pages/auth.html?redirect=${encodeURIComponent(destino)}`;
  }

  function setSubtitle(text) {
    if (els.subtitle) els.subtitle.textContent = text;
  }

  function setFoot(text) {
    if (els.foot) els.foot.textContent = text;
  }

  function scrollAbajo() {
    requestAnimationFrame(() => {
      els.messages.scrollTop = els.messages.scrollHeight;
    });
  }

  /* ---------- Mensajes y respuestas ---------- */
  function addBot(html, { raw = false, variant = "" } = {}) {
    const div = document.createElement("div");
    div.className = `chatbot-msg bot${variant ? ` chatbot-msg-${variant}` : ""}`;
    div.innerHTML = raw ? html : esc(html);
    els.messages.appendChild(div);
    scrollAbajo();
    return div;
  }

  function addUser(text) {
    const div = document.createElement("div");
    div.className = "chatbot-msg user";
    div.textContent = text;
    els.messages.appendChild(div);
    scrollAbajo();
    return div;
  }

  function clearReplies() {
    els.replies.innerHTML = "";
  }

  function replyButton(label, onClick, { primary = false, className = "" } = {}) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `chatbot-reply${primary ? " chatbot-reply-primary" : ""}${className ? ` ${className}` : ""}`;
    btn.innerHTML = label;
    btn.addEventListener("click", onClick);
    return btn;
  }

  function replyLink(label, href, { primary = false } = {}) {
    const a = document.createElement("a");
    a.className = `chatbot-reply${primary ? " chatbot-reply-primary" : ""}`;
    a.href = href;
    a.innerHTML = label;
    return a;
  }

  function addReply(node) {
    els.replies.appendChild(node);
    return node;
  }

  function showTyping() {
    hideTyping();
    const typing = document.createElement("div");
    typing.id = "chatbotTyping";
    typing.className = "chatbot-msg bot chatbot-typing";
    typing.innerHTML =
      '<span class="chatbot-dot"></span><span class="chatbot-dot"></span><span class="chatbot-dot"></span>';
    els.messages.appendChild(typing);
    scrollAbajo();
  }

  function hideTyping() {
    document.getElementById("chatbotTyping")?.remove();
  }

  function hideInput() {
    state.inputMode = null;
    els.inputForm.hidden = true;
    els.input.value = "";
  }

  function showInput(mode, options = {}) {
    state.inputMode = mode;
    els.inputForm.hidden = false;
    els.input.type = options.type || "text";
    els.input.inputMode = options.inputMode || "text";
    els.input.maxLength = options.maxLength || 80;
    els.input.placeholder = options.placeholder || "";
    els.input.value = options.value || "";
    setTimeout(() => els.input.focus(), 80);
  }

  function resetConversationState() {
    state.token++;
    state.started = false;
    state.vehiculo = null;
    state.fecha = null;
    state.hora = null;
    state.nombre = "";
    state.telefono = "";
    state.busy = false;
    state.vehiculos = [];
    hideTyping();
    hideInput();
    clearReplies();
    els.messages.innerHTML = "";
  }

  /* ---------- Apertura del widget ---------- */
  function openPanel() {
    els.root.classList.add("open");
    els.panel.setAttribute("aria-hidden", "false");
    els.toggle.setAttribute("aria-expanded", "true");
    if (!state.started) startConversation();
    setTimeout(() => {
      const first = els.replies.querySelector("button, a") || els.closeBtn;
      first?.focus();
    }, 120);
  }

  function closePanel() {
    els.root.classList.remove("open");
    els.panel.setAttribute("aria-hidden", "true");
    els.toggle.setAttribute("aria-expanded", "false");
    els.toggle.focus();
  }

  /* ---------- Inicio ---------- */
  async function startConversation() {
    resetConversationState();
    state.started = true;
    state.token++;
    const token = state.token;

    setSubtitle("Reserva de visitas");
    setFoot("Horario de citas: consultando…");
    addBot(
      "<p>¡Hola! Soy el asistente de <strong>AD Motor´s</strong>.</p><p>Te ayudo a reservar una visita para ver uno de nuestros vehículos.</p>",
      { raw: true },
    );

    try {
      const { data: { user } } = await db.auth.getUser();
      if (token !== state.token) return;

      if (!user) {
        setSubtitle("Inicia sesión para reservar");
        setFoot("Es necesario tener una cuenta para reservar.");
        addBot(
          "Para reservar una cita solo necesitas <strong>iniciar sesión</strong>. Así guardamos tu solicitud y puedes consultarla cuando quieras.",
          { raw: true },
        );
        clearReplies();
        addReply(replyLink(
          '<i class="fa-solid fa-right-to-bracket"></i> Iniciar sesión',
          urlLogin(),
          { primary: true },
        ));
        addReply(replyButton(
          '<i class="fa-solid fa-rotate-right"></i> Ya he iniciado sesión',
          () => startConversation(),
        ));
        return;
      }

      state.user = user;
      setSubtitle("Sesión iniciada");

      await loadPerfil();
      if (token !== state.token) return;

      await loadConfig();
      if (token !== state.token) return;

      const esDetalle = /detalle\.html$/i.test(window.location.pathname);
      const vehiculoId = new URLSearchParams(window.location.search).get("id");

      if (esDetalle) {
        if (!vehiculoId) {
          addBot("No encuentro el vehículo desde el que has abierto el chat.");
          return;
        }
        await cargarVehiculoDetalle(vehiculoId, token);
      } else {
        await cargarVehiculosIndex(token);
      }
    } catch (err) {
      if (token !== state.token) return;
      hideTyping();
      setSubtitle("No disponible");
      addBot(
        "No se pudo iniciar el asistente. Inténtalo de nuevo en unos minutos.",
        { variant: "error" },
      );
      console.error("Chatbot citas:", err);
    }
  }

  async function loadPerfil() {
    let nombre = "";
    let telefono = "";
    try {
      const { data } = await db
        .from("usuario")
        .select("nombre,phone")
        .eq("id_usuario", state.user.id)
        .single();
      if (data) {
        nombre = data.nombre || "";
        telefono = data.phone || "";
      }
    } catch { /* usar metadata */ }

    nombre = (nombre || state.user.user_metadata?.nombre || "").trim();
    telefono = telefono || state.user.user_metadata?.phone || "";

    state.perfil = {
      nombre,
      telefono: normalizarTelefono(telefono),
    };
  }

  async function loadConfig() {
    const { data, error } = await db.rpc("obtener_info_citas");
    if (error) throw error;
    if (!data) throw new Error("La agenda de citas no está configurada");
    state.cfg = data;
    const intervalo = Number(data.intervalo_min) || 30;
    setFoot(
      `Citas de ${data.hora_apertura} a ${data.hora_cierre} · cada ${intervalo} min`,
    );
  }

  async function cargarVehiculoDetalle(id, token) {
    const { data, error } = await db
      .from("vehiculo")
      .select("id_vehiculo,marca,modelo,estado,reservado")
      .eq("id_vehiculo", id)
      .single();

    if (token !== state.token) return;

    if (error || !data) {
      addBot("No se pudo cargar este vehículo. Vuelve a intentarlo.", {
        variant: "error",
      });
      return;
    }

    state.vehiculo = data;
    const nombre = nombreVehiculo(data);

    if (!vehiculoEstaDisponible(data)) {
      setSubtitle("Vehículo no disponible");
      addBot(
        `El <strong>${esc(nombre)}</strong> ya no admite solicitudes de visita.`,
        { raw: true, variant: "error" },
      );
      clearReplies();
      addReply(replyLink(
        '<i class="fa-solid fa-car"></i> Ver otros vehículos',
        `${getBase()}index.html`,
      ));
      return;
    }

    addBot(
      `Estás viendo el <strong>${esc(nombre)}</strong>. ¿Quieres reservar una visita para verlo en persona?`,
      { raw: true },
    );
    clearReplies();
    addReply(replyButton(
      '<i class="fa-regular fa-calendar-check"></i> Sí, reservar visita',
      () => {
        addUser("Sí, quiero reservar una visita");
        askFecha();
      },
      { primary: true },
    ));
    addReply(replyButton("No, gracias", () => {
      addUser("No, gracias");
      addBot("Sin problema. Si cambias de idea, pulsa el botón de reiniciar arriba.");
      clearReplies();
    }));
  }

  async function cargarVehiculosIndex(token) {
    const { data, error } = await db
      .from("vehiculo")
      .select("id_vehiculo,marca,modelo,precio,estado,reservado")
      .order("orden", { ascending: true });

    if (token !== state.token) return;

    if (error) {
      hideTyping();
      addBot("No se pudieron cargar los vehículos disponibles.", {
        variant: "error",
      });
      return;
    }

    state.vehiculos = (data || []).filter(vehiculoEstaDisponible);

    if (!state.vehiculos.length) {
      addBot("Ahora mismo no hay vehículos disponibles para visita.");
      return;
    }

    pedirVehiculo();
  }

  function pedirVehiculo() {
    addBot("¿Sobre qué vehículo quieres reservar la visita?");
    clearReplies();

    if (state.vehiculos.length <= 8) {
      const grid = document.createElement("div");
      grid.className = "chatbot-reply-grid";
      state.vehiculos.forEach((v) => {
        const btn = replyButton(
          `<i class="fa-solid fa-car-side"></i> ${esc(nombreVehiculo(v))}`,
          () => elegirVehiculo(v),
        );
        grid.appendChild(btn);
      });
      els.replies.appendChild(grid);
      return;
    }

    const picker = document.createElement("div");
    picker.className = "chatbot-picker";
    const select = document.createElement("select");
    select.className = "chatbot-select";
    select.setAttribute("aria-label", "Elige un vehículo");
    state.vehiculos.forEach((v, idx) => {
      const option = document.createElement("option");
      option.value = String(idx);
      option.textContent = nombreVehiculo(v);
      select.appendChild(option);
    });
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chatbot-reply chatbot-reply-primary";
    btn.innerHTML = '<i class="fa-solid fa-arrow-right"></i> Continuar';
    btn.addEventListener("click", () => {
      const v = state.vehiculos[Number(select.value)];
      if (v) elegirVehiculo(v);
    });
    picker.appendChild(select);
    picker.appendChild(btn);
    els.replies.appendChild(picker);
  }

  function elegirVehiculo(v) {
    state.vehiculo = v;
    state.fecha = null;
    state.hora = null;
    addUser(nombreVehiculo(v));
    clearReplies();
    addBot(
      `Perfecto: <strong>${esc(nombreVehiculo(v))}</strong>. Vamos a buscar un hueco.`,
      { raw: true },
    );
    askFecha();
  }

  /* ---------- Fecha y hora ---------- */
  function askFecha({ fecha = "", hora = "" } = {}) {
    clearReplies();
    hideInput();

    const cfg = state.cfg || {};
    const apertura = horaCorta(cfg.hora_apertura || "09:00");
    const cierre = horaCorta(cfg.hora_cierre || "21:00");
    const duracion = Number(cfg.duracion_min) || 60;
    const intervalo = Math.max(5, Number(cfg.intervalo_min) || 30);
    const aperturaMin = timeToMinutes(apertura);
    const cierreMin = timeToMinutes(cierre);
    const ultimaMin = Number.isFinite(aperturaMin) && Number.isFinite(cierreMin)
      ? Math.max(cierreMin - duracion, aperturaMin)
      : 20 * 60;
    const ultimaHora = `${pad2(Math.floor(ultimaMin / 60))}:${pad2(ultimaMin % 60)}`;

    addBot("Elige la fecha y la hora que te vengan mejor:");

    const form = document.createElement("form");
    form.className = "chatbot-schedule";
    form.noValidate = true;
    form.innerHTML = `
      <div class="chatbot-schedule-fields">
        <label class="chatbot-field">
          <span>Fecha</span>
          <input type="date" name="fecha" class="chatbot-date" aria-label="Fecha de la visita" required>
        </label>
        <label class="chatbot-field">
          <span>Hora</span>
          <input type="time" name="hora" class="chatbot-time" aria-label="Hora de la visita" required>
        </label>
      </div>
      <div class="chatbot-schedule-error" role="alert"></div>
      <div class="chatbot-schedule-actions">
        <button type="submit" class="chatbot-reply chatbot-reply-primary chatbot-schedule-submit">
          <i class="fa-regular fa-calendar-check"></i> Comprobar disponibilidad
        </button>
      </div>`;

    const fechaInput = form.querySelector('input[name="fecha"]');
    const horaInput = form.querySelector('input[name="hora"]');
    const errorEl = form.querySelector(".chatbot-schedule-error");

    fechaInput.min = minFechaCita();
    fechaInput.max = maxFechaCita();
    horaInput.min = apertura;
    horaInput.max = ultimaHora;
    horaInput.step = String(intervalo * 60);

    if (fecha && fecha >= fechaInput.min && fecha <= fechaInput.max) {
      fechaInput.value = fecha;
    }
    if (hora) horaInput.value = hora;

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (state.busy) return;

      const fechaValor = fechaInput.value;
      const horaValor = horaCorta(horaInput.value);
      errorEl.textContent = "";

      if (!fechaValor) {
        errorEl.textContent = "Selecciona una fecha.";
        fechaInput.focus();
        return;
      }
      if (fechaValor < fechaInput.min) {
        errorEl.textContent = "La cita debe ser a partir de mañana.";
        fechaInput.focus();
        return;
      }
      if (fechaValor > fechaInput.max) {
        errorEl.textContent = "La fecha está demasiado lejos. Elige una más cercana.";
        fechaInput.focus();
        return;
      }
      if (!horaValor || !Number.isFinite(timeToMinutes(horaValor))) {
        errorEl.textContent = "Selecciona una hora válida.";
        horaInput.focus();
        return;
      }

      addUser(`${fechaLarga(fechaValor)} a las ${horaValor}`);
      comprobarDisponibilidad(fechaValor, horaValor);
    });

    els.replies.appendChild(form);
    scrollAbajo();
  }

  async function comprobarDisponibilidad(fecha, hora) {
    const token = state.token;
    clearReplies();
    hideInput();
    showTyping();

    try {
      const { data, error } = await db.rpc("obtener_horas_disponibles", {
        p_fecha: fecha,
      });
      if (token !== state.token) return;
      hideTyping();
      if (error) throw error;

      const libres = (Array.isArray(data) ? data : [])
        .map((slot) => horaCorta(slot?.hora))
        .filter(Boolean);

      if (libres.includes(hora)) {
        state.fecha = fecha;
        state.hora = hora;
        addBot(
          `Perfecto, hay hueco el <strong>${esc(fechaLarga(fecha))}</strong> a las <strong>${esc(hora)}</strong>.`,
          { raw: true },
        );
        state.nombre = state.nombre || state.perfil.nombre || "";
        state.telefono = state.telefono || state.perfil.telefono || "";
        pedirDatos();
        return;
      }

      if (!libres.length) {
        addBot(
          `No hay horas libres para el <strong>${esc(fechaLarga(fecha))}</strong>. Puede que ese día esté completo, bloqueado o fuera del horario de citas.`,
          { raw: true, variant: "error" },
        );
        await ofrecerOtroDia(fecha, hora, token);
        return;
      }

      const objetivo = timeToMinutes(hora);
      let minDiff = Infinity;
      let cercanas = [];

      for (const libre of libres) {
        const diff = Math.abs(timeToMinutes(libre) - objetivo);
        if (diff < minDiff) {
          minDiff = diff;
          cercanas = [libre];
        } else if (diff === minDiff) {
          cercanas.push(libre);
        }
      }

      cercanas.sort((a, b) => timeToMinutes(a) - timeToMinutes(b));

      const textoCercanas = cercanas.length === 1
        ? `La hora más cercana libre es las <strong>${esc(cercanas[0])}</strong>.`
        : `Las horas más cercanas libres son las <strong>${cercanas.map((h) => esc(h)).join("</strong> y las <strong>")}</strong>.`;

      addBot(
        `Las <strong>${esc(hora)}</strong> no están disponibles el <strong>${esc(fechaLarga(fecha))}</strong>. ${textoCercanas}`,
        { raw: true },
      );

      clearReplies();
      cercanas.forEach((libre) => {
        addReply(replyButton(
          `<i class="fa-regular fa-clock"></i> Usar las ${esc(libre)}`,
          () => {
            addUser(`Usar las ${libre}`);
            seleccionarHora(fecha, libre);
          },
          { primary: true },
        ));
      });
      addReply(replyButton(
        '<i class="fa-regular fa-pen-to-square"></i> Elegir otra hora',
        () => askFecha({ fecha, hora }),
      ));
    } catch (err) {
      if (token !== state.token) return;
      hideTyping();
      addBot("No se pudo consultar la disponibilidad.", { variant: "error" });
      console.error("Chatbot citas:", err);
      clearReplies();
      addReply(replyButton(
        '<i class="fa-solid fa-rotate-right"></i> Reintentar',
        () => comprobarDisponibilidad(fecha, hora),
        { primary: true },
      ));
      addReply(replyButton(
        '<i class="fa-regular fa-calendar"></i> Elegir otra fecha u hora',
        () => askFecha({ fecha, hora }),
      ));
    }
  }

  async function ofrecerOtroDia(fecha, hora, token) {
    clearReplies();
    let siguiente = "";

    try {
      const { data, error } = await db.rpc("obtener_dias_disponibles", {
        p_dias: 60,
      });
      if (error) throw error;
      const fechas = (Array.isArray(data) ? data : [])
        .map((d) => String(d?.fecha || "").slice(0, 10))
        .filter(Boolean);
      siguiente = fechas.find((f) => f > fecha) || fechas[0] || "";
    } catch (err) {
      console.warn("Chatbot citas: no se pudieron consultar otros días", err);
    }

    if (token !== state.token) return;

    if (siguiente) {
      addReply(replyButton(
        `<i class="fa-regular fa-calendar"></i> Probar el ${esc(fechaCorta(siguiente))}`,
        () => askFecha({ fecha: siguiente }),
        { primary: true },
      ));
    }
    addReply(replyButton(
      '<i class="fa-regular fa-calendar"></i> Elegir otra fecha',
      () => askFecha({ fecha, hora }),
      { primary: !siguiente },
    ));
  }

  function seleccionarHora(fecha, hora) {
    state.fecha = fecha;
    state.hora = hora;
    state.nombre = state.nombre || state.perfil.nombre || "";
    state.telefono = state.telefono || state.perfil.telefono || "";
    clearReplies();
    addBot(
      `Perfecto, reservamos el <strong>${esc(fechaLarga(fecha))}</strong> a las <strong>${esc(hora)}</strong>.`,
      { raw: true },
    );
    pedirDatos();
  }

  /* ---------- Nombre y teléfono ---------- */
  function pedirDatos() {
    if (!state.nombre || state.nombre.trim().length < 2) {
      pedirNombre();
      return;
    }
    if (!/^\d{9}$/.test(state.telefono)) {
      pedirTelefono();
      return;
    }
    mostrarResumen();
  }

  function pedirNombre() {
    clearReplies();
    addBot("¿A nombre de quién hacemos la cita?");
    showInput("nombre", {
      type: "text",
      inputMode: "text",
      maxLength: 80,
      placeholder: "Nombre y apellidos",
      value: state.nombre || "",
    });
  }

  function pedirTelefono() {
    clearReplies();
    addBot("¿Qué número de teléfono de contacto usamos? Escribe los 9 dígitos.");
    showInput("telefono", {
      type: "tel",
      inputMode: "numeric",
      maxLength: 9,
      placeholder: "612345678",
      value: state.telefono || "",
    });
  }

  function onInputSubmit(event) {
    event.preventDefault();
    if (state.busy) return;

    const value = els.input.value.trim();

    if (state.inputMode === "nombre") {
      const nombre = value.replace(/\s+/g, " ");
      if (nombre.length < 2) {
        addBot("Escribe un nombre válido para la persona que asistirá.", {
          variant: "error",
        });
        els.input.focus();
        return;
      }
      state.nombre = nombre;
      hideInput();
      addUser(nombre);
      pedirDatos();
      return;
    }

    if (state.inputMode === "telefono") {
      const telefono = value.replace(/\D/g, "");
      if (telefono.length !== 9) {
        addBot("El teléfono debe tener exactamente 9 dígitos.", {
          variant: "error",
        });
        els.input.focus();
        return;
      }
      state.telefono = telefono;
      hideInput();
      addUser(telefono);
      pedirDatos();
    }
  }

  /* ---------- Resumen y confirmación ---------- */
  function mostrarResumen() {
    const duracion = Number(state.cfg?.duracion_min) || 60;
    addBot(
      `<p class="chatbot-summary-title">Revisa los datos de tu cita:</p>
       <ul class="chatbot-summary">
         <li><i class="fa-solid fa-car-side"></i><span><strong>Vehículo</strong>${esc(nombreVehiculo(state.vehiculo))}</span></li>
         <li><i class="fa-regular fa-calendar"></i><span><strong>Fecha</strong>${esc(fechaLarga(state.fecha))}</span></li>
         <li><i class="fa-regular fa-clock"></i><span><strong>Hora</strong>${esc(state.hora)} (${duracion} min)</span></li>
         <li><i class="fa-regular fa-user"></i><span><strong>Asistente</strong>${esc(state.nombre)}</span></li>
         <li><i class="fa-solid fa-mobile-screen-button"></i><span><strong>Teléfono</strong>${esc(state.telefono)}</span></li>
       </ul>`,
      { raw: true, variant: "summary" },
    );

    clearReplies();
    addReply(replyButton(
      '<i class="fa-solid fa-circle-check"></i> Confirmar cita',
      () => confirmarCita(),
      { primary: true },
    ));
    addReply(replyButton("Cambiar nombre", () => {
      state.nombre = "";
      pedirNombre();
    }));
    addReply(replyButton("Cambiar teléfono", () => {
      state.telefono = "";
      pedirTelefono();
    }));
    addReply(replyButton("Cambiar día u hora", () => askFecha({
      fecha: state.fecha,
      hora: state.hora,
    })));
  }

  function desactivarRespuestas() {
    els.replies.querySelectorAll("button, a").forEach((node) => {
      if (node.tagName === "BUTTON") node.disabled = true;
      node.classList.add("is-disabled");
    });
  }

  async function confirmarCita() {
    if (state.busy) return;
    const token = state.token;
    state.busy = true;
    desactivarRespuestas();
    hideInput();
    addUser(`Confirmar cita: ${fechaLarga(state.fecha)} a las ${state.hora}`);
    clearReplies();
    showTyping();

    try {
      const { data, error } = await db.rpc("crear_cita_chatbot", {
        p_id_vehiculo: state.vehiculo.id_vehiculo,
        p_fecha: state.fecha,
        p_hora: `${state.hora}:00`,
        p_nombre: state.nombre,
        p_telefono: state.telefono,
      });
      if (token !== state.token) return;
      hideTyping();
      if (error) throw error;

      const cita = data || {};
      const fecha = cita.fecha || state.fecha;
      const hora = String(cita.hora || state.hora).slice(0, 5);
      const duracion = Number(cita.duracion_min) || Number(state.cfg?.duracion_min) || 60;

      addBot(
        `<div class="chatbot-success">
           <div class="chatbot-success-icon"><i class="fa-solid fa-circle-check"></i></div>
           <p><strong>¡Cita confirmada!</strong></p>
           <p>${esc(fechaLarga(fecha))} a las ${esc(hora)}</p>
           <p>${esc(cita.marca_modelo || nombreVehiculo(state.vehiculo))} · ${duracion} min</p>
           <p class="chatbot-success-note">La franja queda bloqueada en nuestra agenda y la cita se sincroniza con el calendario de AD Motor´s.</p>
         </div>`,
        { raw: true },
      );

      clearReplies();
      addReply(replyLink(
        '<i class="fa-regular fa-calendar-days"></i> Ver mis solicitudes',
        `${getBase()}pages/perfil.html?tab=solicitudes`,
        { primary: true },
      ));
      addReply(replyButton(
        '<i class="fa-solid fa-plus"></i> Reservar otra visita',
        () => startConversation(),
      ));
      state.busy = false;
    } catch (err) {
      if (token !== state.token) return;
      hideTyping();
      const raw = String(err?.message || err || "");
      const message = /failed to fetch|network/i.test(raw)
        ? "No se pudo conectar con el servidor. Comprueba tu conexión e inténtalo de nuevo."
        : raw || "No se pudo guardar la cita.";

      clearReplies();
      state.busy = false;

      if (/sesión|sesion|jwt|no autorizado/i.test(raw)) {
        addBot(message, { variant: "error" });
        addReply(replyLink(
          '<i class="fa-solid fa-right-to-bracket"></i> Iniciar sesión',
          urlLogin(),
          { primary: true },
        ));
        addReply(replyButton(
          '<i class="fa-solid fa-rotate-right"></i> Reintentar',
          () => startConversation(),
        ));
        return;
      }

      if (/hora|franja|cerrad|no hay citas|fuera del horario|horario|09:00|21:00|demasiado lejos|a partir de mañana/i.test(raw)) {
        await comprobarDisponibilidad(state.fecha, state.hora);
        return;
      }

      addBot(message, { variant: "error" });
      addReply(replyButton(
        '<i class="fa-solid fa-rotate-right"></i> Reintentar',
        () => confirmarCita(),
        { primary: true },
      ));
      addReply(replyButton(
        '<i class="fa-regular fa-calendar"></i> Elegir otra fecha u hora',
        () => askFecha({ fecha: state.fecha, hora: state.hora }),
      ));
    }
  }

  /* ---------- Montaje e inicialización ---------- */
  function mount() {
    if (document.getElementById("adChatbot")) return;

    document.body.insertAdjacentHTML(
      "beforeend",
      `<div id="adChatbot" class="chatbot">
        <section id="chatbotPanel" class="chatbot-panel" role="dialog" aria-labelledby="chatbotTitle" aria-hidden="true">
          <header class="chatbot-head">
            <div class="chatbot-head-info">
              <span class="chatbot-logo"><i class="fa-solid fa-car-side"></i></span>
              <div>
                <strong id="chatbotTitle">Asistente AD Motor´s</strong>
                <small id="chatbotSubtitle">Reserva de visitas</small>
              </div>
            </div>
            <div class="chatbot-head-actions">
              <button type="button" id="chatbotRestart" class="chatbot-icon-btn" title="Reiniciar conversación" aria-label="Reiniciar conversación"><i class="fa-solid fa-rotate-right"></i></button>
              <button type="button" id="chatbotClose" class="chatbot-icon-btn" title="Cerrar" aria-label="Cerrar"><i class="fa-solid fa-xmark"></i></button>
            </div>
          </header>
          <div id="chatbotMessages" class="chatbot-messages" aria-live="polite"></div>
          <form id="chatbotInputForm" class="chatbot-input-form" hidden novalidate>
            <input id="chatbotInput" class="chatbot-input" type="text" autocomplete="off" aria-label="Respuesta">
            <button type="submit" class="chatbot-send" aria-label="Enviar"><i class="fa-solid fa-paper-plane"></i></button>
          </form>
          <div id="chatbotReplies" class="chatbot-replies"></div>
          <div id="chatbotFoot" class="chatbot-foot">Citas: lunes a viernes · 09:00–21:00</div>
        </section>
        <button type="button" id="chatbotToggle" class="chatbot-toggle" aria-controls="chatbotPanel" aria-expanded="false" title="Asistente de AD Motor´s">
          <i class="fa-regular fa-calendar-check"></i>
          <span class="chatbot-toggle-text">Asistente de AD Motor´s</span>
        </button>
      </div>`,
    );

    els.root = document.getElementById("adChatbot");
    els.panel = document.getElementById("chatbotPanel");
    els.messages = document.getElementById("chatbotMessages");
    els.replies = document.getElementById("chatbotReplies");
    els.inputForm = document.getElementById("chatbotInputForm");
    els.input = document.getElementById("chatbotInput");
    els.toggle = document.getElementById("chatbotToggle");
    els.closeBtn = document.getElementById("chatbotClose");
    els.restartBtn = document.getElementById("chatbotRestart");
    els.subtitle = document.getElementById("chatbotSubtitle");
    els.foot = document.getElementById("chatbotFoot");

    els.toggle.addEventListener("click", () => {
      if (els.root.classList.contains("open")) closePanel();
      else openPanel();
    });
    els.closeBtn.addEventListener("click", closePanel);
    els.restartBtn.addEventListener("click", () => startConversation());
    els.inputForm.addEventListener("submit", onInputSubmit);
    els.input.addEventListener("input", () => {
      if (state.inputMode === "telefono") {
        const digits = els.input.value.replace(/\D/g, "").slice(0, 9);
        if (els.input.value !== digits) els.input.value = digits;
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && els.root.classList.contains("open")) {
        closePanel();
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount);
  } else {
    mount();
  }
})();

// Registro, Login, OTP, validación contraseña

const PW_RULES = [
  { id: "req-len", test: (v) => v.length >= 8 },
  { id: "req-upper", test: (v) => /[A-Z]/.test(v) },
  { id: "req-lower", test: (v) => /[a-z]/.test(v) },
  { id: "req-num", test: (v) => /\d/.test(v) },
  { id: "req-spec", test: (v) => /[!@#$%^&*(),.?":{}|<>_\-]/.test(v) },
];

function checkPassword(val) {
  const met = PW_RULES.filter((r) => r.test(val)).length;
  return { score: met, allMet: met === PW_RULES.length };
}

function renderPwStrength(val) {
  const { score } = checkPassword(val);
  const bar = document.getElementById("pwBar");
  const lbl = document.getElementById("pwLabel");
  if (!bar) return;
  const levels = ["", "weak", "fair", "good", "strong", "strong"];
  const names = ["", "Muy débil", "Débil", "Media", "Fuerte", "Muy fuerte"];
  bar.className = `pw-bar-fill ${levels[score] || ""}`;
  lbl.className = `pw-label ${levels[score] || ""}`;
  lbl.textContent = score > 0 ? names[score] : "";
  PW_RULES.forEach((rule) => {
    document.getElementById(rule.id)?.classList.toggle("met", rule.test(val));
  });
}

function applyErrorStyle(input) {
  if (!input) return;
  input.classList.remove("error");
  void input.offsetWidth;
  input.classList.add("error");
  // Inline styles ganan sobre :focus siempre
  input.style.setProperty("border-color", "#ef4444", "important");
  input.style.setProperty(
    "box-shadow",
    "0 0 0 3px rgba(239,68,68,.18)",
    "important",
  );
  input.style.setProperty("background", "rgba(239,68,68,.04)", "important");
}

function removeErrorStyle(input) {
  if (!input) return;
  input.classList.remove("error");
  input.style.removeProperty("border-color");
  input.style.removeProperty("box-shadow");
  input.style.removeProperty("background");
}

function showError(id, msg) {
  const input = document.getElementById(id);
  const err = document.getElementById(id + "Error");
  const icon = input?.closest(".input-wrap")?.querySelector(".input-icon");
  applyErrorStyle(input);
  if (icon) icon.style.color = "#ef4444";
  if (err) {
    err.textContent = msg;
    err.classList.add("show");
  }
}

function clearError(id) {
  const input = document.getElementById(id);
  const err = document.getElementById(id + "Error");
  const icon = input?.closest(".input-wrap")?.querySelector(".input-icon");
  removeErrorStyle(input);
  if (icon) icon.style.color = "";
  err?.classList.remove("show");
}

function clearAllErrors() {
  document.querySelectorAll(".form-input").forEach((input) => {
    removeErrorStyle(input);
    const icon = input.closest?.(".input-wrap")?.querySelector(".input-icon");
    if (icon) icon.style.color = "";
  });
  document
    .querySelectorAll(".form-error")
    .forEach((e) => e.classList.remove("show"));
}

let currentMode = "login";
let pendingEmail = "";

function setMode(mode) {
  currentMode = mode;
  clearAllErrors();
  document
    .getElementById("tabLogin")
    ?.classList.toggle("active", mode === "login");
  document
    .getElementById("tabRegister")
    ?.classList.toggle("active", mode === "register");
  document
    .getElementById("formLogin")
    ?.classList.toggle("hidden", mode !== "login");
  document
    .getElementById("formRegister")
    ?.classList.toggle("hidden", mode !== "register");
  document.getElementById("stepOtp")?.classList.add("hidden");
}

function validateRegister() {
  let ok = true;
  clearAllErrors();
  const nombre = document.getElementById("regNombre")?.value.trim();
  const email = document.getElementById("regEmail")?.value.trim();
  const prefijo = document.getElementById("regPrefijo")?.value.trim();
  const telefono = document.getElementById("regTelefono")?.value.trim();
  const pw = document.getElementById("regPassword")?.value;
  const pw2 = document.getElementById("regPassword2")?.value;
  const terms = document.getElementById("regTerms")?.checked;
  if (!nombre || nombre.length < 2) {
    showError("regNombre", "Introduce tu nombre completo");
    ok = false;
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    showError("regEmail", "Email no válido");
    ok = false;
  } else {
    const suggestion = checkEmailTypo(email);
    if (suggestion) {
      const user = email.split("@")[0];
      showError("regEmail", `¿Quisiste decir ${user}@${suggestion}?`);
      ok = false;
    }
  }
  if (!prefijo || !/^\d{1,3}$/.test(prefijo)) {
    showError("regPrefijo", "Prefijo de 1 a 3 dígitos");
    ok = false;
  }
  const minDigitos = prefijo === "34" ? 9 : 6;
  if (!telefono || !/^\d+$/.test(telefono) || telefono.length < minDigitos || telefono.length > 9) {
    showError(
      "regTelefono",
      prefijo === "34"
        ? "Introduce un teléfono de 9 dígitos (sin +34)"
        : "Introduce un teléfono válido (6-9 dígitos)",
    );
    ok = false;
  }
  if (!pw) {
    showError("regPassword", "Introduce una contraseña");
    ok = false;
  } else if (!checkPassword(pw).allMet) {
    showError("regPassword", "La contraseña no cumple todos los requisitos");
    ok = false;
  }
  if (pw !== pw2) {
    showError("regPassword2", "Las contraseñas no coinciden");
    ok = false;
  }
  if (!terms) {
    showToast("Debes aceptar los términos y condiciones", "error");
    ok = false;
  }
  return ok;
}

function validateLogin() {
  let ok = true;
  clearAllErrors();
  const email = document.getElementById("loginEmail")?.value.trim();
  const pw = document.getElementById("loginPassword")?.value;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    showError("loginEmail", "Email no válido");
    ok = false;
  } else {
    const suggestion = checkEmailTypo(email);
    if (suggestion) {
      const user = email.split("@")[0];
      showError("loginEmail", `¿Quisiste decir ${user}@${suggestion}?`);
      ok = false;
    }
  }
  if (!pw) {
    showError("loginPassword", "Introduce tu contraseña");
    ok = false;
  }
  return ok;
}

let pendingNombre = "";
let pendingTel = "";

// Crea la ficha del usuario en public.usuario. No bloquea el registro si falla:
// la sesión ya es válida y el perfil se puede completar después.
async function guardarPerfilInicial(user, nombre, tel) {
  if (!user) return;
  const { error } = await db.from("usuario").upsert({
    id_usuario: user.id,
    nombre: nombre || user.user_metadata?.nombre || "",
    email: user.email,
    phone: normalizarTelefono(tel || user.user_metadata?.phone || ""),
  });
  if (error) console.warn("No se pudo guardar el perfil inicial:", error);
}

async function handleRegister(e) {
  e.preventDefault();
  if (!validateRegister()) return;

  const btn = document.getElementById("btnRegister");
  const nombre = document.getElementById("regNombre").value.trim();
  const email = document.getElementById("regEmail").value.trim();
  const prefijo = document.getElementById("regPrefijo").value.trim();
  const tel = telefonoConPrefijo(
    prefijo,
    document.getElementById("regTelefono").value.trim(),
  );
  const pw = document.getElementById("regPassword").value;

  // Guardar para usar tras el OTP
  pendingNombre = nombre;
  pendingTel = tel;
  pendingEmail = email;

  setLoading(btn, true);
  try {
    const { data, error } = await db.auth.signUp({
      email,
      password: pw,
      options: {
        data: { nombre, phone: tel },
      },
    });

    if (error) {
      // Email ya registrado y confirmado
      if (error.message?.includes("already registered")) {
        showError("regEmail", "Este email ya está registrado");
        return;
      }
      throw error;
    }

    // Si "Confirm email" está desactivado en Supabase, signUp ya devuelve
    // sesión: no hay código que pedir y el usuario puede entrar directamente.
    if (data?.session) {
      await guardarPerfilInicial(data.user, nombre, tel);
      showToast("¡Cuenta creada! Bienvenido", "success");
      setTimeout(() => {
        const r = new URLSearchParams(window.location.search).get("redirect");
        window.location.href = r || "../index.html";
      }, 1200);
      return;
    }

    // Si el usuario ya existía sin confirmar, Supabase devuelve identities vacío.
    // Reenviamos el código y comprobamos el error (por ejemplo, SMTP caído).
    if (data?.user && data.user.identities?.length === 0) {
      const { error: resendError } = await db.auth.resend({ type: "signup", email });
      if (resendError) throw resendError;
    }

    showOtpStep();
    showToast("Código enviado a tu correo", "success");
  } catch (err) {
    const status = Number(err?.status || err?.statusCode || 0);
    const msg    = String(err?.message || '');
    if (/email[_ ]address[_ ]not[_ ]authorized/i.test(msg)) {
      showToast('El SMTP integrado de Supabase solo envía a miembros del equipo. Configura un SMTP propio en Authentication → Emails → SMTP Settings.', 'error');
    } else if (/rate limit|too many|over_email_send_rate_limit/i.test(msg) || status === 429) {
      showToast('Has solicitado demasiados correos. Espera unos minutos e inténtalo de nuevo.', 'error');
    } else if (status === 500 || status === 504 || /sending (confirmation|magic link|recovery) email|timed out|timeout/i.test(msg)) {
      showToast('No se pudo enviar el correo de confirmación. Revisa el SMTP de Supabase (Authentication → Emails → SMTP Settings).', 'error');
    } else {
      showToast('Error: ' + msg, 'error');
    }
  } finally {
    setLoading(btn, false);
  }
}

async function handleLogin(e) {
  e.preventDefault();
  if (!validateLogin()) return;
  const btn = document.getElementById("btnLogin");
  const email = document.getElementById("loginEmail").value.trim();
  const pw = document.getElementById("loginPassword").value;
  setLoading(btn, true);
  try {
    const { error } = await db.auth.signInWithPassword({ email, password: pw });
    if (error) throw error;
    showToast("¡Bienvenido de vuelta!", "success");
    setTimeout(() => {
      const r = new URLSearchParams(window.location.search).get("redirect");
      window.location.href = r || "../index.html";
    }, 1200);
  } catch (err) {
    if (err.message?.includes("Invalid") || err.message?.includes("invalid"))
      showError("loginPassword", "Email o contraseña incorrectos");
    else if (err.message?.includes("Email not confirmed")) {
      pendingEmail = email;
      showOtpStep();
      showToast("Confirma tu email. Si el código caducó, pulsa Reenviar código.", "info");
    } else showToast("Error: " + err.message, "error");
  } finally {
    setLoading(btn, false);
  }
}

function showOtpStep() {
  document.getElementById("formLogin")?.classList.add("hidden");
  document.getElementById("formRegister")?.classList.add("hidden");
  const step = document.getElementById("stepOtp");
  step?.classList.remove("hidden");
  const span = document.getElementById("otpEmailDisplay");
  if (span) span.textContent = pendingEmail;

  // Limpiar inputs y resetear botón al mostrar el paso OTP
  const inputs = document.querySelectorAll(".otp-input");
  inputs.forEach((i) => {
    i.value = "";
    i.classList.remove("filled");
  });
  const btn = document.getElementById("btnVerifyOtp");
  if (btn) btn.disabled = true;

  // Focus en el primer input con pequeño delay para asegurar visibilidad
  setTimeout(() => inputs[0]?.focus(), 50);
}

function initOtpInputs() {
  const inputs = document.querySelectorAll(".otp-input");
  const btn = document.getElementById("btnVerifyOtp");

  inputs.forEach((inp, i) => {
    inp.addEventListener("input", (e) => {
      const val = e.target.value.replace(/\D/g, "");
      e.target.value = val.slice(-1);

      if (val && i < inputs.length - 1) inputs[i + 1].focus();
      e.target.classList.toggle("filled", !!val);

      // Verificación de longitud para habilitar botón
      const fullCode = [...inputs].map((x) => x.value).join("");
      if (btn) btn.disabled = fullCode.length !== 8; // Habilitar solo con 8 dígitos
    });

    inp.addEventListener("keydown", (e) => {
      if (e.key === "Backspace" && !inp.value && i > 0) {
        inputs[i - 1].focus();
      }
    });

    inp.addEventListener("paste", (e) => {
      e.preventDefault();
      const paste = (e.clipboardData || window.clipboardData)
        .getData("text")
        .replace(/\D/g, "")
        .slice(0, 8);

      paste.split("").forEach((c, j) => {
        if (inputs[j]) {
          inputs[j].value = c;
          inputs[j].classList.add("filled");
        }
      });

      const nextIdx = Math.min(paste.length, inputs.length - 1);
      if (inputs[nextIdx]) inputs[nextIdx].focus();

      const fullCode = [...inputs].map((x) => x.value).join("");
      if (btn) btn.disabled = fullCode.length !== 8;
    });
  });
}

async function handleVerifyOtp(e) {
  e.preventDefault();
  const code = [...document.querySelectorAll(".otp-input")]
    .map((i) => i.value)
    .join("");

  if (code.length < 8) return;
  const btn = document.getElementById("btnVerifyOtp");
  setLoading(btn, true);

  try {
    const { data, error } = await db.auth.verifyOtp({
      email: pendingEmail,
      token: code,
      type: "email",
    });

    if (error) throw error;

    const user = data?.user;
    if (user) {
      const nombreFinal = pendingNombre || user.user_metadata?.nombre || "";
      const telFinal = pendingTel || user.user_metadata?.phone || "";
      await guardarPerfilInicial(user, nombreFinal, telFinal);
    }

    showToast("¡Cuenta verificada! Bienvenido", "success");
    setTimeout(() => {
      const r = new URLSearchParams(window.location.search).get("redirect");
      window.location.href = r || "../index.html";
    }, 1200);
  } catch (err) {
    showToast("Código incorrecto o expirado", "error");
    document.querySelectorAll(".otp-input").forEach((i) => {
      i.value = "";
      i.classList.remove("filled");
    });
    document.querySelector(".otp-input")?.focus();
    if (btn) btn.disabled = true;
  } finally {
    setLoading(btn, false);
  }
}

async function handleResendOtp() {
  const btn = document.getElementById("btnResendOtp");
  btn.disabled = true;
  try {
    const { error } = await db.auth.resend({ type: "signup", email: pendingEmail });
    if (error) throw error;
    showToast("Código reenviado", "success");
    let s = 60;
    btn.textContent = `Reenviar (${s}s)`;
    const iv = setInterval(() => {
      s--;
      btn.textContent = `Reenviar (${s}s)`;
      if (s <= 0) {
        clearInterval(iv);
        btn.textContent = "Reenviar código";
        btn.disabled = false;
      }
    }, 1000);
  } catch (err) {
    const msg = String(err?.message || "");
    if (/rate limit|too many|demasiad/i.test(msg)) {
      showToast("Has pedido demasiados códigos. Espera unos minutos.", "error");
    } else if (/smtp|sending|confirmation email|timeout/i.test(msg) || Number(err?.status) === 500) {
      showToast("No se pudo enviar el correo. Revisa el SMTP de Supabase.", "error");
    } else {
      showToast("Error al reenviar: " + (msg || "inténtalo de nuevo"), "error");
    }
    btn.disabled = false;
  }
}

document.addEventListener("DOMContentLoaded", () => {
  // Inicializar inputs OTP de forma síncrona, sin esperar auth
  initOtpInputs();

  db.auth.getUser().then(({ data: { user } }) => {
    if (user) {
      const r = new URLSearchParams(window.location.search).get("redirect");
      window.location.href = r || "../index.html";
    }
  });

  document
    .getElementById("tabLogin")
    ?.addEventListener("click", () => setMode("login"));
  document
    .getElementById("tabRegister")
    ?.addEventListener("click", () => setMode("register"));
  setMode("login");

  document.getElementById("formLogin")?.addEventListener("submit", handleLogin);
  document
    .getElementById("formRegister")
    ?.addEventListener("submit", handleRegister);
  document
    .getElementById("formOtp")
    ?.addEventListener("submit", handleVerifyOtp);
  document
    .getElementById("btnResendOtp")
    ?.addEventListener("click", handleResendOtp);
  document.getElementById("btnBackFromOtp")?.addEventListener("click", () => {
    document.getElementById("stepOtp")?.classList.add("hidden");
    setMode(currentMode);
  });

  document.getElementById("regPassword")?.addEventListener("input", (e) => {
    renderPwStrength(e.target.value);
    clearError("regPassword");
  });

  document
    .querySelectorAll(".form-input")
    .forEach((inp) => inp.addEventListener("input", () => clearError(inp.id)));

  // Toggles de contraseña
  document.querySelectorAll("[data-toggle-pw]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const t = document.getElementById(btn.dataset.togglePw);
      if (!t) return;
      t.type = t.type === "text" ? "password" : "text";
      btn.innerHTML =
        t.type === "text"
          ? '<i class="fa-regular fa-eye-slash"></i>'
          : '<i class="fa-regular fa-eye"></i>';
    });
  });

  // Filtrar teléfono — solo dígitos, +, espacios
  document.querySelectorAll('input[type="tel"]').forEach((input) => {
    input.addEventListener("input", (e) => {
      const cursor = e.target.selectionStart;
      const soloDigitos = e.target.id === "regTelefono";
      let clean = e.target.value.replace(
        soloDigitos ? /[^0-9]/g : /[^0-9+\s]/g,
        "",
      );
      if (soloDigitos) clean = clean.slice(0, 9);
      if (e.target.value !== clean) {
        e.target.value = clean;
        // Restaurar posición del cursor
        try {
          e.target.setSelectionRange(cursor - 1, cursor - 1);
        } catch {}
      }
    });
    input.addEventListener("keydown", (e) => {
      // Permitir: backspace, delete, tab, escape, enter, flechas, home, end
      const allowed = [
        "Backspace",
        "Delete",
        "Tab",
        "Escape",
        "Enter",
        "ArrowLeft",
        "ArrowRight",
        "Home",
        "End",
      ];
      if (allowed.includes(e.key)) return;
      // Permitir ctrl+a, ctrl+c, ctrl+v, ctrl+x
      if (
        (e.ctrlKey || e.metaKey) &&
        ["a", "c", "v", "x"].includes(e.key.toLowerCase())
      )
        return;
      // Permitir dígitos (teclado normal y numérico)
      if (/^[0-9]$/.test(e.key)) return;
      const soloDigitos = e.target.id === "regTelefono";
      // Permitir + solo al principio (excepto en el registro, que usa la casilla del prefijo)
      if (!soloDigitos && e.key === "+" && e.target.selectionStart === 0) return;
      // Permitir espacio (excepto en el registro)
      if (!soloDigitos && e.key === " ") return;
      // Bloquear todo lo demás
      e.preventDefault();
    });
    input.setAttribute("inputmode", "tel");
    input.setAttribute(
      "pattern",
      input.id === "regTelefono" ? "[0-9]*" : "[0-9+\\s]*",
    );
  });
});

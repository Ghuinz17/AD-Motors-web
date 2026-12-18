// Recuperación de contraseña: solicita el enlace por correo a Supabase Auth.

(function () {
  const form = document.getElementById("formForgot");
  const input = document.getElementById("forgotEmail");
  const errorEl = document.getElementById("forgotEmailError");
  const btn = document.getElementById("btnForgot");
  const sentEmail = document.getElementById("sentEmail");
  const errorMsg = document.getElementById("errorMsg");
  let sending = false;

  // El enlace del correo debe volver a la página de nueva contraseña.
  const redirectTo = new URL("resetPassword.html", window.location.href).href;

  function showState(id) {
    ["stateForm", "stateSuccess", "stateError"].forEach((state) => {
      document
        .getElementById(state)
        ?.classList.toggle("hidden", state !== id);
    });
  }

  function clearError() {
    input?.classList.remove("error");
    errorEl?.classList.remove("show");
    if (errorEl) errorEl.textContent = "";
  }

  function showError(message) {
    input?.classList.add("error");
    if (errorEl) {
      errorEl.textContent = message;
      errorEl.classList.add("show");
    }
    input?.focus();
  }

  function showErrorState(message) {
    if (errorMsg) errorMsg.textContent = message;
    showState("stateError");
  }

  function volverAlFormulario() {
    clearError();
    showState("stateForm");
    input?.focus();
    input?.select();
  }

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (sending) return;
    clearError();

    const email = input?.value.trim() || "";
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showError("Introduce un correo electrónico válido");
      return;
    }

    const suggestion = checkEmailTypo(email);
    if (suggestion) {
      const user = email.split("@")[0];
      showError(`¿Quisiste decir ${user}@${suggestion}?`);
      return;
    }

    sending = true;
    setLoading(btn, true);
    try {
      const { error } = await db.auth.resetPasswordForEmail(email, {
        redirectTo,
      });
      if (error) throw error;

      if (sentEmail) sentEmail.textContent = email;
      showState("stateSuccess");
    } catch (err) {
      const status = Number(err?.status || err?.statusCode || 0);
      const msg = String(err?.message || "");

      if (
        /rate limit|too many|over_email_send_rate_limit/i.test(msg) ||
        status === 429
      ) {
        showErrorState(
          "Has solicitado demasiados correos. Espera unos minutos e inténtalo de nuevo.",
        );
      } else if (/email[_ ]address[_ ]not[_ ]authorized/i.test(msg)) {
        showErrorState(
          "El envío de correos no está configurado. Contacta con el administrador del sitio.",
        );
      } else if (
        status >= 500 ||
        /smtp|sending recovery email|timed out|timeout/i.test(msg)
      ) {
        showErrorState(
          "No se pudo enviar el correo. Revisa la configuración SMTP de Supabase e inténtalo de nuevo.",
        );
      } else {
        showErrorState(
          "No se pudo enviar el enlace. Inténtalo de nuevo en unos minutos.",
        );
      }
    } finally {
      sending = false;
      setLoading(btn, false);
    }
  });

  input?.addEventListener("input", clearError);
  document
    .getElementById("btnAnother")
    ?.addEventListener("click", volverAlFormulario);
  document
    .getElementById("btnRetry")
    ?.addEventListener("click", volverAlFormulario);
})();

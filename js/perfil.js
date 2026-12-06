// Solicitudes y ajustes de cuenta

let telefonoActual = ''; // último teléfono guardado, para detectar cambios

async function initPerfil() {
  const { data: { user } } = await db.auth.getUser();
  if (!user) { window.location.href = 'auth.html?redirect=perfil.html'; return; }

  // Nombre desde user_metadata como fallback inmediato (no depende de la BD)
  const metaNombre = user.user_metadata?.nombre || user.email?.split('@')[0] || 'Usuario';

  // Mostrar datos inmediatamente con metadata mientras carga la BD
  setValue('profileName',    metaNombre);
  setValue('profileEmail',   user.email);
  setValue('profileInitial', metaNombre.charAt(0).toUpperCase());

  // Intentar cargar datos de la tabla usuario (puede fallar por RLS)
  let userData = null;
  try {
    const { data } = await db.from('usuario').select('*').eq('id_usuario', user.id).single();
    userData = data;
  } catch { /* RLS o tabla vacía — usar metadata */ }

  // Si no existe fila, intentar crearla (sin bloquear si falla por RLS)
  if (!userData) {
    try {
      await db.from('usuario').upsert({
        id_usuario: user.id,
        nombre:     metaNombre,
        email:      user.email,
        phone:      normalizarTelefono(user.user_metadata?.phone || ''),
      });
      const { data } = await db.from('usuario').select('*').eq('id_usuario', user.id).single();
      userData = data;
    } catch { /* continuar con metadata */ }
  }

  // Actualizar UI con datos reales si los tenemos.
  // Damos prioridad a user_metadata porque es lo último que se guardó
  // correctamente desde el perfil, incluso si la tabla no se pudo actualizar.
  const nombre = user.user_metadata?.nombre || userData?.nombre || metaNombre;
  setValue('profileName',    nombre);
  setValue('profileInitial', nombre.charAt(0).toUpperCase());

  // Rellenar campos de edición
  telefonoActual = normalizarTelefono(user.user_metadata?.phone || userData?.phone || '');
  setVal('settingNombre',   user.user_metadata?.nombre || userData?.nombre || metaNombre);
  setVal('settingTelefono', telefonoActual);
  setVal('settingEmail',    user.email);

  // Activar tab según query param
  const tab = new URLSearchParams(window.location.search).get('tab') || 'solicitudes';
  switchTab(tab);

  // Cargar contenido (siempre, aunque falle la BD)
  await loadSolicitudes(user.id);
}

function setValue(id, val) { const el=document.getElementById(id); if(el) el.textContent=val; }
function setVal(id, val)   { const el=document.getElementById(id); if(el) el.value=val; }

/* Muestra una confirmación de éxito, similar a la del registro. */
function mostrarConfirmacion(titulo, mensaje) {
  const title = document.getElementById('cambioOkTitle');
  const msg   = document.getElementById('cambioOkMsg');
  if (title) title.textContent = titulo;
  if (msg)   msg.textContent   = mensaje;
  openModal('modalCambioOk');
}

/* Envía un correo de Supabase (plantilla Magic Link) con un botón para
   confirmar el cambio de teléfono. Supabase no tiene una notificación nativa
   para el teléfono guardado en la tabla usuario, así que usamos esta vía.
   El enlace vuelve a confirm.html, que muestra el proceso completado. */
async function enviarCorreoConfirmacionTelefono() {
  const { data: { user } } = await db.auth.getUser();
  if (!user?.email) {
    return { error: new Error('La cuenta no tiene un correo asociado.') };
  }

  // Evita que la plantilla muestre un cambio de correo pendiente antiguo.
  try {
    await db.auth.updateUser({
      data: { ...(user.user_metadata || {}), cambio_correo_pendiente: null },
    });
  } catch { /* no bloqueante */ }

  const redirectTo = new URL('confirm.html?ok=telefono', window.location.href).href;
  const { error } = await db.auth.signInWithOtp({
    email: user.email,
    options: {
      shouldCreateUser: false,
      emailRedirectTo: redirectTo,
    },
  });
  return { error };
}

function switchTab(tab) {
  document.querySelectorAll('.profile-tab').forEach(t => t.classList.toggle('active', t.dataset.tab===tab));
  document.querySelectorAll('.tab-content').forEach(c => c.classList.toggle('active', c.id===`tab-${tab}`));
}

// ---- SOLICITUDES ----
async function loadSolicitudes(userId) {
  const cont = document.getElementById('solicitudesList');
  if (!cont) return;
  cont.innerHTML = `<div class="skeleton" style="height:80px;border-radius:12px;margin-bottom:.75rem"></div>`.repeat(2);

  const { data, error } = await db
    .from('solicitudes_revision')
    .select('*')
    .eq('id_usuario', userId)
    .gte('fecha_visita', new Date().toISOString().split('T')[0])
    .order('fecha_creacion', { ascending: false });

  if (error || !data?.length) {
    cont.innerHTML = emptyState('<i class="fa-regular fa-calendar-days"></i>', 'No se ha realizado ninguna solicitud', 'Cuando solicites ver un vehículo en persona aparecerá aquí'); return;
  }

  cont.innerHTML = data.map(s => {
    const estadoBadge = getEstadoBadge(s.estado);
    return `
      <div class="pedido-card">
        <div class="pedido-icon"><i class="fa-solid fa-calendar-days"></i></div>
        <div style="flex:1">
          <div class="pedido-title">${
            s.marca && s.modelo ? `${s.marca} ${s.modelo}` :
            s.marca_modelo || 'Vehículo'
          }</div>
          <div class="pedido-sub"><i class="fa-regular fa-user"></i> ${s.nombre_asistente} &nbsp;·&nbsp; <i class="fa-solid fa-mobile-screen-button"></i> ${s.telefono}</div>
          <div class="pedido-date"><i class="fa-regular fa-calendar"></i> ${formatFecha(s.fecha_visita)} a las ${s.hora_visita?.slice(0,5) || '—'}</div>
        </div>
        <div>
          <span class="badge ${estadoBadge.cls}">${estadoBadge.label}</span>
        </div>
      </div>`;
  }).join('');
}

function formatFecha(fecha) {
  if (!fecha) return '—';
  return new Date(fecha + 'T00:00:00').toLocaleDateString('es-ES', { weekday:'short', day:'numeric', month:'long' });
}

function getEstadoBadge(estado) {
  const map = {
    PENDIENTE:       { cls:'badge-warning', label:'Pendiente' },
    CONFIRMADA:      { cls:'badge-success', label:'Confirmada' },
    COMPLETADA:      { cls:'badge-success', label:'Completada' },
    CANCELADA:       { cls:'badge-danger',  label:'Cancelada' },
  };
  return map[estado] || { cls:'badge-neutral', label: estado };
}

function emptyState(icon, title, sub) {
  return `<div class="no-results" style="padding:2.5rem 1rem">
    <div class="no-results-icon" style="font-size:2.5rem;color:var(--primary)">${icon}</div>
    <div class="no-results-title">${title}</div>
    <div class="no-results-sub">${sub}</div>
  </div>`;
}

// ---- ACTUALIZAR PERFIL ----
async function handleUpdatePerfil(e) {
  e.preventDefault();
  const btn    = document.getElementById('btnUpdatePerfil');
  const nombre = document.getElementById('settingNombre')?.value.trim();
  const tel    = normalizarTelefono(document.getElementById('settingTelefono')?.value.trim());

  if (!nombre || nombre.length < 2) {
    showToast('Introduce tu nombre completo', 'error');
    return;
  }
  if (tel && !/^\d{9}$/.test(tel)) {
    showToast('Introduce un teléfono de 9 dígitos (sin +34)', 'error');
    return;
  }

  setLoading(btn, true);
  try {
    const { data: { user } } = await db.auth.getUser();
    if (!user) throw new Error('Sesión caducada. Vuelve a iniciar sesión.');

    const telefonoCambiado = tel !== telefonoActual;

    let guardado = false;
    let ultimoError = null;

    // 1) RPC con SECURITY DEFINER: no depende de las políticas RLS.
    const { error: rpcError } = await db.rpc('actualizar_mi_perfil', {
      p_nombre:   nombre,
      p_telefono: tel,
    });

    if (!rpcError) {
      guardado = true;
    } else {
      ultimoError = rpcError;

      // 2) Respaldo: actualizar la fila si ya existe.
      const { data: actualizados, error: updateError } = await db
        .from('usuario')
        .update({ nombre, phone: tel || '', email: user.email })
        .eq('id_usuario', user.id)
        .select('id_usuario');

      if (!updateError && actualizados?.length) {
        guardado = true;
      } else {
        if (updateError) ultimoError = updateError;

        // 3) Respaldo: crear la fila si no existía.
        const { error: insertError } = await db.from('usuario').insert({
          id_usuario: user.id,
          nombre,
          email:      user.email,
          phone:      tel || '',
        });
        if (!insertError) guardado = true;
        else ultimoError = insertError || ultimoError;
      }
    }

    // Mantener la sesión y el drawer sincronizados aunque falle la tabla.
    const { error: metaError } = await db.auth.updateUser({ data: { nombre, phone: tel } });
    if (metaError) {
      if (!guardado) throw metaError;
      showToast('Datos guardados, pero no se pudo refrescar la sesión: ' + metaError.message, 'info');
    }

    setValue('profileName', nombre);
    const initial = document.getElementById('profileInitial');
    if (initial) initial.textContent = nombre.charAt(0).toUpperCase();
    setVal('settingNombre', nombre);
    setVal('settingTelefono', tel);

    if (guardado) {
      showToast('Perfil actualizado', 'success');
    } else {
      console.warn('No se pudo guardar el perfil en la tabla usuario:', ultimoError);
      showToast('Tus datos se han guardado en la sesión, pero no en la ficha. Revisa la configuración de la base de datos.', 'info');
    }

    telefonoActual = tel;
    if (telefonoCambiado && (guardado || !metaError)) {
      const { error: mailError } = await enviarCorreoConfirmacionTelefono();
      if (mailError) console.warn('No se pudo enviar el correo de confirmación del teléfono:', mailError);
      mostrarConfirmacion(
        'Teléfono actualizado',
        mailError
          ? 'Tu número de teléfono se ha guardado correctamente, pero no se pudo enviar el correo de confirmación.'
          : 'Tu número de teléfono se ha guardado correctamente. Te hemos enviado un correo con un botón para confirmar el cambio.'
      );
    }
  } catch(err) {
    showToast('Error al actualizar: ' + (err?.message || 'No se pudo guardar'), 'error');
  } finally {
    setLoading(btn, false);
  }
}

// ---- CAMBIAR EMAIL ----
// Supabase no permite enviar la confirmación solo al correo antiguo con su
// flujo nativo (el nativo envía al nuevo o a ambos). Por eso usamos un flujo
// propio:
//   1. La RPC solicitar_cambio_correo() guarda la solicitud en la base de datos.
//   2. Enviamos un enlace (plantilla Magic Link) al correo ACTUAL del usuario.
//   3. Al pulsarlo, confirm.html llama a confirmar_cambio_correo(), que aplica
//      el cambio en auth.users y en usuario.
// El correo nuevo nunca recibe nada y no hace falta confirmarlo.
async function handleUpdateEmail(e) {
  e.preventDefault();
  const btn      = document.getElementById('btnUpdateEmail');
  const newEmail = document.getElementById('settingEmail')?.value.trim().toLowerCase();
  document.getElementById('emailEnviadoAviso')?.classList.add('hidden');

  if (!newEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
    showToast('Introduce un email válido', 'error'); return;
  }

  const sugerencia = checkEmailTypo(newEmail);
  if (sugerencia) {
    const usuario = newEmail.split('@')[0];
    showToast(`¿Quisiste decir ${usuario}@${sugerencia}?`, 'error');
    return;
  }

  const { data: { user } } = await db.auth.getUser();
  if (!user) { showToast('Sesión caducada. Vuelve a iniciar sesión.', 'error'); return; }
  if (newEmail === String(user.email || '').toLowerCase()) {
    showToast('El email es el mismo que el actual', 'error'); return;
  }
  if (!user.email) {
    showToast('Tu cuenta no tiene un correo actual al que enviar la confirmación.', 'error'); return;
  }

  setLoading(btn, true);
  try {
    // 1) Guardar la solicitud en la base de datos.
    const { data: solicitudId, error: rpcError } = await db.rpc('solicitar_cambio_correo', {
      p_correo_nuevo: newEmail,
    });

    if (rpcError) {
      const msg = String(rpcError.message || '');
      if (/function .*solicitar_cambio_correo|does not exist|schema cache/i.test(msg)) {
        throw new Error('Falta configurar la base de datos. Ejecuta supabase/cambio-correo-seguro.sql en Supabase (ver manual de instalación).');
      }
      if (/ya está registrado|duplicate|unique/i.test(msg)) {
        throw new Error('Ese correo ya está registrado en otra cuenta. Elige otro.');
      }
      if (/formato válido/i.test(msg)) {
        throw new Error('El correo no tiene un formato válido.');
      }
      if (/iniciar sesión|JWT|session/i.test(msg)) {
        throw new Error('Sesión caducada. Vuelve a iniciar sesión y solicita el cambio de nuevo.');
      }
      throw rpcError;
    }
    if (!solicitudId) {
      throw new Error('No se pudo crear la solicitud de cambio. Inténtalo de nuevo.');
    }

    // 2) Guardar el correo nuevo en metadata para que la plantilla del correo
    //    pueda mostrarlo ({{ .Data.cambio_correo_pendiente }}).
    try {
      await db.auth.updateUser({
        data: { ...(user.user_metadata || {}), cambio_correo_pendiente: newEmail },
      });
    } catch { /* No es imprescindible para completar el cambio. */ }

    // 3) Enviar el enlace al correo ACTUAL (no al nuevo).
    const redirectTo = new URL(
      `confirm.html?ok=correo&solicitud=${encodeURIComponent(solicitudId)}`,
      window.location.href,
    ).href;

    const { error: mailError } = await db.auth.signInWithOtp({
      email: user.email,
      options: {
        shouldCreateUser: false,
        emailRedirectTo: redirectTo,
      },
    });

    if (mailError) {
      const msg = String(mailError.message || '');
      if (/rate limit|too many|demasiad|only request this after|security purposes/i.test(msg)) {
        throw new Error('Has solicitado demasiados cambios seguidos. Espera unos minutos e inténtalo de nuevo.');
      }
      if (/sending email|smtp|send/i.test(msg)) {
        throw new Error('No se pudo enviar el correo de confirmación. Revisa la configuración SMTP de Supabase e inténtalo de nuevo.');
      }
      throw mailError;
    }

    // 4) Avisar en pantalla. El cambio NO se aplica hasta abrir el enlace.
    const aviso = document.getElementById('emailEnviadoAviso');
    const texto = document.getElementById('emailEnviadoTexto');
    if (texto) {
      texto.innerHTML =
        `Hemos enviado un enlace de confirmación a <strong>${escapeHtml(user.email)}</strong> ` +
        `(tu correo actual). Ábrelo y pulsa el botón para cambiar tu correo a ` +
        `<strong>${escapeHtml(newEmail)}</strong>. El cambio se aplicará al confirmar el enlace.`;
    }
    aviso?.classList.remove('hidden');
    showToast('Revisa tu correo actual: te hemos enviado el enlace de confirmación', 'success');
  } catch(err) {
    showToast('Error: ' + (err?.message || 'No se pudo solicitar el cambio'), 'error');
  } finally { setLoading(btn, false); }
}

// ---- CAMBIAR CONTRASEÑA ----
async function handleUpdatePassword(e) {
  e.preventDefault();
  const btn  = document.getElementById('btnUpdatePassword');
  const pw   = document.getElementById('settingPassword')?.value;
  const pw2  = document.getElementById('settingPassword2')?.value;

  if (!pw || pw.length < 8)                   { showToast('La contraseña debe tener al menos 8 caracteres', 'error'); return; }
  if (!/[A-Z]/.test(pw) || !/[a-z]/.test(pw) || !/\d/.test(pw)) {
    showToast('La contraseña debe tener mayúsculas, minúsculas y números', 'error'); return;
  }
  if (!/[!@#$%^&*(),.?":{}|<>_\-]/.test(pw)) {
    showToast('La contraseña debe incluir un carácter especial', 'error'); return;
  }
  if (pw !== pw2)                             { showToast('Las contraseñas no coinciden', 'error'); return; }

  setLoading(btn, true);
  try {
    const { error } = await db.auth.updateUser({ password: pw });
    if (error) {
      const msg = String(error.message || '');
      if (/reauthenticat|aal2|nonce|mfa|factor/i.test(msg)) {
        throw new Error('Por seguridad, vuelve a iniciar sesión y cambia la contraseña de nuevo.');
      }
      if (/different from the old|same as the old|should be different/i.test(msg)) {
        throw new Error('La nueva contraseña debe ser distinta de la actual.');
      }
      if (/auth session missing|jwt expired|session/i.test(msg)) {
        throw new Error('Sesión caducada. Vuelve a iniciar sesión y cambia la contraseña de nuevo.');
      }
      throw error;
    }
    document.getElementById('settingPassword').value  = '';
    document.getElementById('settingPassword2').value = '';
    showToast('Contraseña actualizada. Revisa tu correo para confirmar el cambio.', 'success');
    mostrarConfirmacion(
      'Contraseña actualizada',
      'Tu contraseña se ha cambiado correctamente. Revisa tu correo: Supabase envía un aviso con un botón para confirmar el cambio. Si no has sido tú, restablece la contraseña y contacta con soporte.'
    );
  } catch(err) { showToast('Error: ' + err.message, 'error'); }
  finally      { setLoading(btn, false); }
}

// ---- ELIMINAR CUENTA ----
async function handleDeleteAccount() {
  const confirmText = document.getElementById('deleteConfirmInput')?.value.trim().toUpperCase();
  if (confirmText !== 'ELIMINAR') {
    showToast('Escribe ELIMINAR para confirmar (no importan las mayúsculas)', 'error');
    return;
  }

  const btn = document.getElementById('btnDeleteConfirm');
  setLoading(btn, true);
  try {
    const { data: { user } } = await db.auth.getUser();
    if (!user) throw new Error('Sesión caducada. Vuelve a iniciar sesión.');

    // 1. La RPC borra auth.users y, por CASCADE, la fila de usuario.
    //    Si todavía no se ha aplicado la migración, se intenta la vía antigua:
    //    borrar de usuario y dejar que el trigger elimine el usuario de Auth.
    const { error: rpcError } = await db.rpc('eliminar_mi_cuenta');
    if (rpcError) {
      const { error } = await db.from('usuario').delete().eq('id_usuario', user.id);
      if (error) throw error;
    }

    // 2. Cerrar sesión localmente
    await db.auth.signOut();
    showToast('Cuenta eliminada correctamente', 'info');
    setTimeout(() => window.location.href = '../index.html', 1500);
  } catch(err) {
    showToast('Error al eliminar: ' + (err.message || 'sin permisos para borrar la cuenta'), 'error');
  } finally {
    setLoading(btn, false);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initPerfil();

  document.querySelectorAll('.profile-tab').forEach(tab => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  });

  document.getElementById('formUpdatePerfil')?.addEventListener('submit', handleUpdatePerfil);
  document.getElementById('formUpdateEmail')?.addEventListener('submit', handleUpdateEmail);
  document.getElementById('formUpdatePassword')?.addEventListener('submit', handleUpdatePassword);
  document.getElementById('btnDeleteAccount')?.addEventListener('click', () => openModal('modalDeleteAccount'));
  document.getElementById('btnDeleteConfirm')?.addEventListener('click', handleDeleteAccount);
  document.getElementById('btnCancelDelete')?.addEventListener('click', () => closeModal('modalDeleteAccount'));
});
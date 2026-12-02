// Solicitudes y ajustes de cuenta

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
  setVal('settingNombre',   user.user_metadata?.nombre || userData?.nombre || metaNombre);
  setVal('settingTelefono', normalizarTelefono(user.user_metadata?.phone || userData?.phone || ''));
  setVal('settingEmail',    user.email);

  // Si hay un cambio de correo pendiente de confirmar, avisar al cargar.
  if (user.new_email) {
    const aviso = document.getElementById('emailEnviadoAviso');
    if (aviso) {
      aviso.innerHTML = `<i class="fa-solid fa-circle-info" style="color:var(--primary);margin-right:.35rem"></i> Cambio pendiente a <strong>${escapeHtml(user.new_email)}</strong>. Revisa ese correo y el actual para confirmarlo.`;
      aviso.classList.remove('hidden');
    }
  }

  // Activar tab según query param
  const tab = new URLSearchParams(window.location.search).get('tab') || 'solicitudes';
  switchTab(tab);

  // Cargar contenido (siempre, aunque falle la BD)
  await loadSolicitudes(user.id);
}

function setValue(id, val) { const el=document.getElementById(id); if(el) el.textContent=val; }
function setVal(id, val)   { const el=document.getElementById(id); if(el) el.value=val; }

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
  if (tel && !/^\+?\d{6,15}$/.test(tel)) {
    showToast('Introduce un teléfono válido', 'error');
    return;
  }

  setLoading(btn, true);
  try {
    const { data: { user } } = await db.auth.getUser();
    if (!user) throw new Error('Sesión caducada. Vuelve a iniciar sesión.');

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
  } catch(err) {
    showToast('Error al actualizar: ' + (err?.message || 'No se pudo guardar'), 'error');
  } finally {
    setLoading(btn, false);
  }
}

// ---- CAMBIAR EMAIL ----
// Vía principal: flujo nativo de Supabase, que envía el enlace desde su SMTP.
// Respaldo: RPC propia + EmailJS, por si el envío nativo falla.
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

  setLoading(btn, true);
  try {
    // Marca local para que confirm.html identifique el cambio de correo
    // incluso cuando Supabase usa el flujo PKCE (?code=... sin type).
    try {
      localStorage.setItem('ad_email_change_pending', JSON.stringify({
        email: newEmail,
        ts:    Date.now(),
      }));
    } catch { /* almacenamiento no disponible */ }

    // 1) Flujo nativo de Supabase. El enlace vuelve a confirm.html.
    const redirectTo = new URL('confirm.html', window.location.href).href;
    const { data, error: nativeError } = await db.auth.updateUser(
      { email: newEmail },
      { emailRedirectTo: redirectTo },
    );

    if (!nativeError) {
      // Si la confirmación por correo está desactivada, el cambio es inmediato.
      if (String(data?.user?.email || '').toLowerCase() === newEmail) {
        try {
          await db.from('usuario').update({ email: newEmail }).eq('id_usuario', user.id);
        } catch { /* el trigger de la BD también sincroniza el correo */ }
        setVal('settingEmail', newEmail);
        setValue('profileEmail', newEmail);
        try { localStorage.removeItem('ad_email_change_pending'); } catch { /* noop */ }
        showToast('Correo actualizado correctamente', 'success');
      } else {
        document.getElementById('emailEnviadoAviso')?.classList.remove('hidden');
        showToast('Revisa la bandeja del nuevo correo — te hemos enviado un enlace de confirmación', 'success');
      }
      return;
    }

    const nativeMsg = String(nativeError.message || '');
    if (/already|registrad|exists|duplicate|unique/i.test(nativeMsg)) {
      throw new Error('Ese correo ya está registrado en otra cuenta. Elige otro.');
    }
    if (/rate limit|too many|demasiad/i.test(nativeMsg)) {
      throw new Error('Has solicitado demasiados cambios seguidos. Espera unos minutos e inténtalo de nuevo.');
    }
    if (/reauthenticat|aal2|mfa|factor/i.test(nativeMsg)) {
      throw new Error('Por seguridad, vuelve a iniciar sesión y solicita el cambio de nuevo.');
    }

    // 2) Respaldo: RPC propia + EmailJS.
    console.warn('El envío nativo de Supabase falló; se prueba EmailJS:', nativeError);

    // Token aleatorio de 64 hexadecimales y su hash SHA-256.
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const token = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    const hash  = await sha256Hex(token);

    // RPC con SECURITY DEFINER: evita que las políticas RLS de usuario
    // evalúen es_admin() y den "permission denied for administradores".
    const { error } = await db.rpc('solicitar_cambio_email', {
      p_nuevo_email: newEmail,
      p_hash:        hash,
    });
    if (error) throw error;

    const enlace = new URL('confirm.html?emailjs_token=' + encodeURIComponent(token), window.location.href).href;
    const nombre = user.user_metadata?.nombre || user.email?.split('@')[0] || 'Usuario';

    try {
      await emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_CAMBIO_EMAIL, {
        to_email:        newEmail,
        admin_email:     ADMIN_EMAIL,
        nombre,
        vehiculo:        'AD Motor\'s',
        icono:           '✉',
        titulo:          'Confirma tu nuevo correo',
        subtitulo:       'Verificación de cambio',
        mensaje:         'Hemos recibido una solicitud para cambiar el correo de tu cuenta en AD Motor\'s. Confirma el enlace siguiente para completar el cambio.',
        campo1_label:    'Nuevo correo',
        campo1_valor:    newEmail,
        campo2_label:    'Enlace de confirmación',
        campo2_valor:    enlace,
        nota_final:      'Confirma pulsando este enlace: ' + enlace + '. Si no fuiste tú, ignora este correo.',
        fecha_solicitud: new Date().toLocaleString('es-ES'),
      });
    } catch (emailErr) {
      throw new Error('No se pudo enviar el correo de confirmación. Inténtalo de nuevo en unos minutos.');
    }

    document.getElementById('emailEnviadoAviso')?.classList.remove('hidden');
    showToast('Revisa tu bandeja de entrada — se ha enviado un enlace de confirmación al nuevo correo', 'success');
  } catch(err) {
    try { localStorage.removeItem('ad_email_change_pending'); } catch { /* noop */ }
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
  if (pw !== pw2)                             { showToast('Las contraseñas no coinciden', 'error'); return; }

  setLoading(btn, true);
  try {
    const { error } = await db.auth.updateUser({ password: pw });
    if (error) throw error;
    document.getElementById('settingPassword').value  = '';
    document.getElementById('settingPassword2').value = '';
    showToast('Contraseña actualizada', 'success');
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
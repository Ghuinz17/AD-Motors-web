// ============================================================
// js/admin.js — Modo administrador
// Crear, editar y eliminar vehículos, cambiar su estado y gestionar imágenes.
//
// IMPORTANTE: la comprobación de este archivo solo decide qué se MUESTRA.
// La seguridad real la imponen las políticas RLS de Supabase (función es_admin()):
// aunque alguien manipule este código, la base de datos rechaza sus escrituras.
// ============================================================

const BUCKET = 'ad-motors-images';
const MAX_IMG_BYTES = 5 * 1024 * 1024;
const TIPOS_IMG = ['image/jpeg', 'image/png', 'image/webp'];
const COMBUSTIBLES = ['GASOLINA', 'DIESEL', 'HIBRIDO', 'ELECTRICO'];
const TRANSMISIONES = ['MANUAL', 'AUTOMATICA'];

// Alias local del helper global definido en ui.js
const esc = (value) => escapeHtml(value);

function statusRibbonHTML(estado) {
  const labels = { reservado: 'Reservado', vendido: 'Vendido' };
  const label = labels[estado];
  if (!label) return '';
  return `<div class="status-ribbon-wrap"><span class="status-ribbon status-${safeId(estado)}">${esc(label)}</span></div>`;
}

let vehiculos     = [];   // lista cargada desde la BD
let editandoId    = null; // id del vehículo en edición (null = nuevo)
let imgItems      = [];   // imágenes existentes + nuevas en el orden elegido
let imgABorrar    = [];   // [{ id, imagen }] existentes que se borrarán al guardar
let imgDragIndex  = null; // índice de la miniatura que se está arrastrando
let eliminarId    = null; // id pendiente de confirmar eliminación
let visitas       = [];   // solicitudes de visita cargadas desde la BD
let bloqueosCitas = [];    // días y franjas bloqueadas del mes visible
let diasCitasSemana = [1, 2, 3, 4, 5]; // días laborables según la configuración
let calMes = null;         // primer día del mes visible en el calendario
let calDiaSeleccionado = null; // fecha ISO seleccionada en el calendario
let citasPollTimer = null;
let citasPollCount = 0;
let arrastrandoId = null; // fila que se está arrastrando

// ─── Acceso: solo usuarios presentes en la tabla administradores ────────────
async function comprobarAdmin() {
  const check = document.getElementById('adminCheck');
  try {
    const { data: { user } } = await db.auth.getUser();
    if (!user) return denegar('Inicia sesión para continuar');

    // La comprobación se hace en el servidor (función es_admin()).
    // La tabla administradores no es legible libremente desde el cliente.
    const { data: esAdmin, error } = await db.rpc('es_admin');
    if (error || !esAdmin) return denegar('No tienes permisos de administrador');

    check.classList.add('hidden');
    document.getElementById('adminContent').classList.remove('hidden');
    await cargarVehiculos();
    await cargarVisitas();
    await cargarConfiguracionCitas();
  } catch (_) {
    denegar('No se pudo comprobar el acceso');
  }
}

function denegar(msg) {
  showToast(msg, 'error');
  setTimeout(() => { window.location.href = '../index.html'; }, 1600);
}

// ─── Lista de vehículos ─────────────────────────────────────────────────────
async function cargarVehiculos() {
  const camposBase = 'id_vehiculo,marca,modelo,descripcion,precio,ano_fabricacion,tipo_combustible,transmision,potencia,orden,kilometraje,color,estado,reservado,fecha_creacion,fecha_actualizacion';
  const consultar = (imagenes) => db
    .from('vehiculo')
    .select(`${camposBase},vehiculo_imagenes(${imagenes})`)
    .order('orden', { ascending: true })
    .order('fecha_creacion', { ascending: false });

  let { data, error } = await consultar('id,imagen,orden,created_at');

  // Compatibilidad mientras no se haya ejecutado la migración SQL.
  if (error && /orden/i.test(String(error.message || ''))) {
    ({ data, error } = await consultar('id,imagen,created_at'));
  }

  if (error) { showToast('No se pudieron cargar los vehículos', 'error'); return; }
  vehiculos = (data || []).map(v => ({
    ...v,
    vehiculo_imagenes: ordenarImagenes(v.vehiculo_imagenes),
  }));
  renderLista();
}

function urlImagen(path) {
  return db.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

function renderLista() {
  const cont = document.getElementById('adminList');
  document.getElementById('adminCount').textContent =
    `${vehiculos.length} vehículo${vehiculos.length !== 1 ? 's' : ''} en el catálogo`;

  if (!vehiculos.length) {
    cont.innerHTML = '<div class="admin-check">Todavía no hay vehículos. Pulsa «Nuevo vehículo».</div>';
    return;
  }

  cont.innerHTML = vehiculos.map(v => {
    const img = v.vehiculo_imagenes?.[0] ? urlImagen(v.vehiculo_imagenes[0].imagen) : '';
    const nombre = esc(`${v.marca || ''} ${v.modelo || ''}`.trim() || 'Vehículo');
    const id = safeId(v.id_vehiculo);
    return `
      <div class="admin-row" draggable="true" data-id="${esc(v.id_vehiculo)}">
        <div class="admin-drag" title="Arrastrar para ordenar"><i class="fa-solid fa-grip-vertical"></i></div>
        <div class="admin-thumb">
          ${statusRibbonHTML(v.estado)}
          ${img ? `<img src="${esc(img)}" alt="${nombre}" loading="lazy">` : ''}
        </div>
        <div class="admin-info">
          <div class="admin-name">${nombre}</div>
          <div class="admin-meta">
            ${esc(v.ano_fabricacion)} · ${Number(v.kilometraje || 0).toLocaleString('es-ES')} km · ${esc(v.tipo_combustible)} · ${esc(formatoTransmision(v.transmision))} · ${esc(formatoPotencia(v.potencia))}${v.color ? ' · ' + esc(v.color) : ''}
          </div>
          <div class="admin-price">${Number(v.precio || 0).toLocaleString('es-ES')} €</div>
        </div>
        <div class="admin-actions">
          <button class="btn btn-outline btn-orden" onclick="moverVehiculo('${id}',-1)" title="Subir en el orden"><i class="fa-solid fa-arrow-up"></i></button>
          <button class="btn btn-outline btn-orden" onclick="moverVehiculo('${id}',1)" title="Bajar en el orden"><i class="fa-solid fa-arrow-down"></i></button>
          <button class="btn btn-secondary btn-estado ${v.estado === 'reservado' ? 'on-reservado' : ''}" onclick="alternarEstado('${id}','reservado')">
            <i class="fa-solid fa-bookmark"></i> Reservado
          </button>
          <button class="btn btn-secondary btn-estado ${v.estado === 'vendido' ? 'on-vendido' : ''}" onclick="alternarEstado('${id}','vendido')">
            <i class="fa-solid fa-circle-check"></i> Vendido
          </button>
          <button class="btn btn-outline" onclick="abrirFormulario('${id}')"><i class="fa-solid fa-pen"></i> Editar</button>
          <button class="btn btn-danger" onclick="pedirEliminar('${id}')"><i class="fa-solid fa-trash"></i></button>
        </div>
      </div>`;
  }).join('');

  conectarArrastre();
}

// ─── Orden personalizado: arrastrar o subir/bajar ────────────────────────────
function conectarArrastre() {
  const cont = document.getElementById('adminList');
  if (!cont) return;

  cont.querySelectorAll('.admin-row').forEach(row => {
    row.addEventListener('dragstart', e => {
      arrastrandoId = row.dataset.id;
      row.classList.add('arrastrando');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', arrastrandoId);
    });
    row.addEventListener('dragover', e => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (row.dataset.id !== arrastrandoId) row.classList.add('drop-target');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
    row.addEventListener('drop', e => {
      e.preventDefault();
      row.classList.remove('drop-target');
      const desde = arrastrandoId || e.dataTransfer.getData('text/plain');
      const hasta = row.dataset.id;
      if (!desde || desde === hasta) return;
      reordenarFila(desde, hasta);
    });
    row.addEventListener('dragend', () => {
      arrastrandoId = null;
      cont.querySelectorAll('.admin-row').forEach(r => r.classList.remove('arrastrando', 'drop-target'));
    });
  });
}

function reordenarFila(desdeId, hastaId) {
  const desde = vehiculos.findIndex(v => v.id_vehiculo === desdeId);
  const hasta = vehiculos.findIndex(v => v.id_vehiculo === hastaId);
  if (desde < 0 || hasta < 0) return;
  const [movido] = vehiculos.splice(desde, 1);
  vehiculos.splice(hasta, 0, movido);
  arrastrandoId = null;
  renderLista();
  guardarOrden();
}

function moverVehiculo(id, delta) {
  const desde = vehiculos.findIndex(v => v.id_vehiculo === id);
  const hasta = desde + delta;
  if (desde < 0 || hasta < 0 || hasta >= vehiculos.length) return;
  [vehiculos[desde], vehiculos[hasta]] = [vehiculos[hasta], vehiculos[desde]];
  renderLista();
  guardarOrden();
}

async function guardarOrden() {
  const ids = vehiculos.map(v => v.id_vehiculo);

  // Vía rápida: una sola transacción en la base de datos.
  const { error } = await db.rpc('reordenar_vehiculos', { p_ids: ids });
  if (!error) { showToast('Orden guardado', 'success'); return; }

  // Compatibilidad si todavía no se aplicó la migración SQL.
  for (let i = 0; i < ids.length; i++) {
    const { error: e } = await db.from('vehiculo')
      .update({ orden: i + 1 })
      .eq('id_vehiculo', ids[i]);
    if (e) {
      showToast('No se pudo guardar el orden: ' + e.message, 'error');
      await cargarVehiculos();
      return;
    }
  }
  showToast('Orden guardado', 'success');
}

// ─── Estado rápido: pulsar de nuevo el estado activo lo quita ──────────────
async function alternarEstado(id, estado) {
  const v = vehiculos.find(x => x.id_vehiculo === id);
  if (!v) return;
  const nuevo = v.estado === estado ? null : estado;
  const { error } = await db.from('vehiculo')
    .update({ estado: nuevo, fecha_actualizacion: new Date().toISOString() })
    .eq('id_vehiculo', id);
  if (error) { showToast('No se pudo cambiar el estado', 'error'); return; }
  v.estado = nuevo;
  renderLista();
  showToast(nuevo ? `Marcado como ${nuevo}` : 'Estado eliminado', 'success');
}

// ─── Formulario crear / editar ──────────────────────────────────────────────
function abrirFormulario(id) {
  limpiarErrores();
  liberarUrlsNuevas();
  editandoId = id || null;
  imgABorrar = [];
  imgItems = [];
  imgDragIndex = null;

  const v = id ? vehiculos.find(x => x.id_vehiculo === id) : null;
  document.getElementById('modalVehiculoTitulo').textContent = v ? 'Editar vehículo' : 'Nuevo vehículo';

  setVal('vMarca',        v?.marca || '');
  setVal('vModelo',       v?.modelo || '');
  setVal('vDescripcion',  v?.descripcion || '');
  setVal('vAno',          v?.ano_fabricacion ?? new Date().getFullYear());
  setVal('vPrecio',       v?.precio ?? '');
  setVal('vKm',           v?.kilometraje ?? '');
  setVal('vColor',        v?.color || '');
  setVal('vTransmision',  v?.transmision || 'MANUAL');
  setVal('vPotencia',     v?.potencia ?? '');
  setVal('vCombustible',  v?.tipo_combustible || 'GASOLINA');
  setVal('vEstado',       v?.estado || '');

  imgItems = ordenarImagenes(v?.vehiculo_imagenes || []).map(i => ({
    key: `e-${i.id}`,
    tipo: 'existente',
    id: i.id,
    imagen: i.imagen,
    url: urlImagen(i.imagen),
  }));
  renderMiniaturas();
  openModal('modalVehiculo');
}

function setVal(id, val) { const el = document.getElementById(id); if (el) el.value = val; }
function getVal(id)      { return (document.getElementById(id)?.value || '').trim(); }

function liberarUrlsNuevas() {
  imgItems.forEach(i => { if (i.tipo === 'nueva') URL.revokeObjectURL(i.url); });
}

function renderMiniaturas() {
  const cont = document.getElementById('imgGaleriaAdmin');
  if (!cont) return;

  cont.innerHTML = imgItems.map((item, idx) => `
      <div class="thumb-item ${item.tipo === 'nueva' ? 'nueva' : ''}" draggable="true" data-index="${idx}">
        <img src="${esc(item.url)}" alt="">
        <span class="thumb-order">${idx + 1}</span>
        ${idx === 0 ? '<span class="thumb-cover">Portada</span>' : ''}
        <button type="button" class="thumb-del" onclick="quitarImagen(${idx})" title="Quitar"><i class="fa-solid fa-xmark"></i></button>
        <div class="thumb-controls">
          <button type="button" onclick="moverImagen(${idx},-1)" title="Subir" ${idx === 0 ? 'disabled' : ''}><i class="fa-solid fa-arrow-up"></i></button>
          <button type="button" onclick="moverImagen(${idx},1)" title="Bajar" ${idx === imgItems.length - 1 ? 'disabled' : ''}><i class="fa-solid fa-arrow-down"></i></button>
        </div>
      </div>`).join('');

  conectarArrastreImagenes();
}

function conectarArrastreImagenes() {
  const cont = document.getElementById('imgGaleriaAdmin');
  if (!cont) return;

  cont.querySelectorAll('.thumb-item').forEach(el => {
    el.addEventListener('dragstart', e => {
      imgDragIndex = Number(el.dataset.index);
      el.classList.add('arrastrando');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(imgDragIndex));
    });
    el.addEventListener('dragover', e => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (Number(el.dataset.index) !== imgDragIndex) el.classList.add('drop-target');
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-target'));
    el.addEventListener('drop', e => {
      e.preventDefault();
      el.classList.remove('drop-target');
      const desde = imgDragIndex ?? Number(e.dataTransfer.getData('text/plain'));
      const hasta = Number(el.dataset.index);
      if (!Number.isInteger(desde) || desde === hasta) return;
      moverImagenA(desde, hasta);
    });
    el.addEventListener('dragend', () => {
      imgDragIndex = null;
      cont.querySelectorAll('.thumb-item')
        .forEach(t => t.classList.remove('arrastrando', 'drop-target'));
    });
  });
}

function moverImagenA(desde, hasta) {
  if (desde < 0 || hasta < 0 || desde >= imgItems.length || hasta >= imgItems.length) return;
  const [movida] = imgItems.splice(desde, 1);
  imgItems.splice(hasta, 0, movida);
  imgDragIndex = null;
  renderMiniaturas();
}

function moverImagen(idx, delta) { moverImagenA(idx, idx + delta); }

function quitarImagen(idx) {
  const item = imgItems[idx];
  if (!item) return;
  if (item.tipo === 'existente') {
    imgABorrar.push({ id: item.id, imagen: item.imagen });
  } else {
    URL.revokeObjectURL(item.url);
  }
  imgItems.splice(idx, 1);
  renderMiniaturas();
}

function onSeleccionImagenes(e) {
  for (const file of e.target.files) {
    if (!TIPOS_IMG.includes(file.type)) { showToast(`«${file.name}»: formato no permitido`, 'error'); continue; }
    if (file.size > MAX_IMG_BYTES)      { showToast(`«${file.name}» supera los 5 MB`, 'error'); continue; }
    imgItems.push({
      key: `n-${Date.now()}-${imgItems.length}`,
      tipo: 'nueva',
      file,
      url: URL.createObjectURL(file),
    });
  }
  e.target.value = '';
  renderMiniaturas();
}

// ─── Validación ─────────────────────────────────────────────────────────────
function marcarError(id, msg) {
  document.getElementById(id)?.classList.add('error');
  const err = document.getElementById(id + 'Error');
  if (err) { err.textContent = msg; err.classList.add('show'); }
}
function limpiarErrores() {
  document.querySelectorAll('#formVehiculo .form-input').forEach(el => el.classList.remove('error'));
  document.querySelectorAll('#formVehiculo .form-error').forEach(el => el.classList.remove('show'));
}

function validar() {
  limpiarErrores();
  let ok = true;
  const anoMax = new Date().getFullYear() + 1;

  if (!getVal('vMarca'))  { marcarError('vMarca',  'Introduce la marca');  ok = false; }
  if (!getVal('vModelo')) { marcarError('vModelo', 'Introduce el modelo'); ok = false; }

  const ano = parseInt(getVal('vAno'), 10);
  if (!/^\d{4}$/.test(getVal('vAno')) || ano < 1900 || ano > anoMax) { marcarError('vAno', `Año entre 1900 y ${anoMax}`); ok = false; }

  const precio = parseFloat(getVal('vPrecio').replace(',', '.'));
  if (!(precio > 0) || precio > 99999999) { marcarError('vPrecio', 'Precio mayor que 0'); ok = false; }

  const km = parseInt(getVal('vKm'), 10);
  if (!/^\d+$/.test(getVal('vKm')) || km < 0) { marcarError('vKm', 'Kilometraje válido (solo números)'); ok = false; }

  const potencia = parseInt(getVal('vPotencia'), 10);
  if (!/^\d+$/.test(getVal('vPotencia')) || potencia < 1 || potencia > 2000) {
    marcarError('vPotencia', 'Potencia en CV (1–2000)'); ok = false;
  }

  if (!TRANSMISIONES.includes(getVal('vTransmision'))) {
    marcarError('vTransmision', 'Elige una transmisión'); ok = false;
  }
  if (!COMBUSTIBLES.includes(getVal('vCombustible'))) ok = false;
  return ok;
}

// ─── Guardar ────────────────────────────────────────────────────────────────
async function guardarVehiculo(e) {
  e.preventDefault();
  if (!validar()) return;

  const btn = document.getElementById('btnGuardarVehiculo');
  setLoading(btn, true);

  const fila = {
    marca:               getVal('vMarca'),
    modelo:              getVal('vModelo'),
    descripcion:         getVal('vDescripcion') || null,
    ano_fabricacion:     parseInt(getVal('vAno'), 10),
    precio:              parseFloat(getVal('vPrecio').replace(',', '.')),
    kilometraje:         parseInt(getVal('vKm'), 10),
    color:               getVal('vColor') || null,
    transmision:         getVal('vTransmision'),
    potencia:            parseInt(getVal('vPotencia'), 10),
    tipo_combustible:    getVal('vCombustible'),
    estado:              getVal('vEstado') || null,
    fecha_actualizacion: new Date().toISOString(),
  };

  // Los vehículos nuevos entran arriba del todo; después se reordenan a mano.
  if (!editandoId) {
    fila.orden = vehiculos.reduce((min, v) => Math.min(min, Number(v.orden ?? 0)), 0) - 1;
  }

  try {
    let id = editandoId;

    if (id) {
      const { error } = await db.from('vehiculo').update(fila).eq('id_vehiculo', id);
      if (error) throw error;
    } else {
      const { data, error } = await db.from('vehiculo').insert([fila]).select('id_vehiculo').single();
      if (error) throw error;
      id = data.id_vehiculo;
    }

    await borrarImagenesMarcadas();
    const { fallos, idsNuevas } = await subirImagenesNuevas(id);

    // Orden final: existentes conservadas + nuevas que se hayan subido.
    const idsFinales = imgItems
      .map(item => item.tipo === 'existente' ? item.id : idsNuevas.get(item.key))
      .filter(Boolean);

    const ordenGuardado = await guardarOrdenImagenes(idsFinales);

    closeModal('modalVehiculo');
    await cargarVehiculos();

    if (fallos) {
      showToast(`Guardado, pero ${fallos} imagen(es) no se pudieron subir`, 'info');
    } else if (!ordenGuardado) {
      showToast('Vehículo guardado, pero no se pudo guardar el orden de las imágenes', 'error');
    } else {
      showToast('Vehículo guardado', 'success');
    }
  } catch (_) {
    showToast('No se pudo guardar el vehículo', 'error');
  } finally {
    setLoading(btn, false);
  }
}

async function borrarImagenesMarcadas() {
  if (!imgABorrar.length) return;
  const rutas = imgABorrar.map(i => i.imagen).filter(Boolean);
  if (rutas.length) await db.storage.from(BUCKET).remove(rutas);
  await db.from('vehiculo_imagenes').delete().in('id', imgABorrar.map(i => i.id));
}

// Sube las imágenes nuevas y devuelve sus ids para poder ordenarlas.
async function subirImagenesNuevas(vehiculoId) {
  let fallos = 0;
  const idsNuevas = new Map();
  const nuevas = imgItems.filter(i => i.tipo === 'nueva');

  for (let i = 0; i < nuevas.length; i++) {
    const item = nuevas[i];
    const file = item.file;
    const ext  = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
    const ruta = `${vehiculoId}-${Date.now()}-${i}.${ext}`;
    const posicion = imgItems.indexOf(item);

    const { error: upErr } = await db.storage.from(BUCKET).upload(ruta, file, { contentType: file.type });
    if (upErr) { fallos++; continue; }

    let { data, error: dbErr } = await db
      .from('vehiculo_imagenes')
      .insert([{ id_vehiculo: vehiculoId, imagen: ruta, orden: posicion }])
      .select('id')
      .single();

    // Compatibilidad mientras no se haya ejecutado la migración SQL.
    if (dbErr && /orden/i.test(String(dbErr.message || ''))) {
      ({ data, error: dbErr } = await db
        .from('vehiculo_imagenes')
        .insert([{ id_vehiculo: vehiculoId, imagen: ruta }])
        .select('id')
        .single());
    }

    if (dbErr) {
      fallos++;
      await db.storage.from(BUCKET).remove([ruta]);
    } else {
      idsNuevas.set(item.key, data.id);
    }
  }
  return { fallos, idsNuevas };
}

async function guardarOrdenImagenes(ids) {
  if (!ids.length) return true;

  const { error } = await db.rpc('reordenar_imagenes', { p_ids: ids });
  if (!error) return true;
  console.warn('No se pudo usar reordenar_imagenes; guardando una a una:', error);

  for (let i = 0; i < ids.length; i++) {
    const { error: updateError } = await db
      .from('vehiculo_imagenes')
      .update({ orden: i })
      .eq('id', ids[i]);
    if (updateError) {
      console.warn('No se pudo guardar el orden de las imágenes:', updateError);
      return false;
    }
  }
  return true;
}

// ─── Eliminar ───────────────────────────────────────────────────────────────
function pedirEliminar(id) {
  const v = vehiculos.find(x => x.id_vehiculo === id);
  if (!v) return;
  eliminarId = id;
  document.getElementById('eliminarNombre').textContent = `${v.marca || ''} ${v.modelo || ''}`.trim();
  openModal('modalEliminar');
}

async function confirmarEliminar() {
  if (!eliminarId) return;
  const btn = document.getElementById('btnConfirmarEliminar');
  setLoading(btn, true);
  try {
    const v = vehiculos.find(x => x.id_vehiculo === eliminarId);
    const rutas = (v?.vehiculo_imagenes || []).map(i => i.imagen);
    if (rutas.length) await db.storage.from(BUCKET).remove(rutas);

    // Las filas de vehiculo_imagenes se borran solas (ON DELETE CASCADE)
    const { error } = await db.from('vehiculo').delete().eq('id_vehiculo', eliminarId);
    if (error) throw error;

    closeModal('modalEliminar');
    eliminarId = null;
    await cargarVehiculos();
    showToast('Vehículo eliminado', 'success');
  } catch (_) {
    showToast('No se pudo eliminar el vehículo', 'error');
  } finally {
    setLoading(btn, false);
  }
}

// ─── Solicitudes de visita: contacto, confirmación y sincronización ─────────
async function cargarVisitas() {
  const camposBase = 'id,marca_modelo,marca,modelo,nombre_asistente,telefono,fecha_visita,hora_visita,estado,fecha_creacion';
  const camposSync = `${camposBase},duracion_min,google_event_id,google_sync_estado,google_sync_error,google_sync_at`;

  // Compatibilidad mientras no se haya ejecutado la migración SQL de citas.
  const intentos = [
    `${camposSync},usuario(email,nombre)`,
    camposSync,
    `${camposBase},usuario(email,nombre)`,
    camposBase,
  ];

  let data = null;
  let error = null;
  for (const campos of intentos) {
    ({ data, error } = await db
      .from('solicitudes_revision')
      .select(campos)
      .eq('tipo', 'visita')
      .order('fecha_creacion', { ascending: false }));
    if (!error) break;
  }

  if (error) { showToast('No se pudieron cargar las solicitudes de visita', 'error'); return; }
  visitas = data || [];
  renderVisitas();
}

function estadoCitaBadge(estado) {
  const map = {
    PENDIENTE:  { cls: 'badge-warning', label: 'Pendiente' },
    CONFIRMADA: { cls: 'badge-success', label: 'Confirmada' },
    COMPLETADA: { cls: 'badge-success', label: 'Completada' },
    CANCELADA:  { cls: 'badge-danger',  label: 'Cancelada' },
  };
  const item = map[estado] || { cls: 'badge-neutral', label: estado || '—' };
  return `<span class="badge ${item.cls}">${esc(item.label)}</span>`;
}

function syncCitaBadge(estado) {
  const map = {
    PENDIENTE:     { cls: 'admin-sync-pendiente', icon: 'fa-clock', label: 'Sync pendiente' },
    SINCRONIZANDO: { cls: 'admin-sync-pendiente', icon: 'fa-arrows-rotate', label: 'Sincronizando…' },
    SINCRONIZADA:  { cls: 'admin-sync-ok',        icon: 'fa-calendar-check', label: 'Google Calendar OK' },
    ERROR:         { cls: 'admin-sync-error',     icon: 'fa-triangle-exclamation', label: 'Error de sync' },
  };
  const item = map[estado];
  if (!item) return '';
  return `<span class="admin-sync ${item.cls}"><i class="fa-solid ${item.icon}"></i> ${item.label}</span>`;
}

function renderVisitas() {
  const cont = document.getElementById('visitasList');
  if (!cont) return;

  const count = document.getElementById('visitasCount');
  if (count) count.textContent = `${visitas.length} solicitud${visitas.length !== 1 ? 'es' : ''}`;

  if (!visitas.length) {
    cont.innerHTML = '<div class="admin-check">Todavía no hay solicitudes de visita.</div>';
    return;
  }

  cont.innerHTML = visitas.map(s => {
    const nombre   = esc(s.nombre_asistente || 'Sin nombre');
    const vehiculo = esc(s.marca_modelo || 'Vehículo no especificado');
    const tel      = (s.telefono || '').replace(/[^\d+]/g, '');
    const digits   = tel.replace(/\D/g, '');
    const fecha    = s.fecha_visita
      ? new Date(s.fecha_visita + 'T12:00:00').toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
      : '—';
    const hora     = (s.hora_visita || '').slice(0, 5) || '—';
    const usr      = Array.isArray(s.usuario) ? s.usuario[0] : s.usuario;
    const email    = usr?.email || '';
    const estado   = String(s.estado || 'PENDIENTE').toUpperCase();
    const duracion = Number(s.duracion_min) ? ` · ${Number(s.duracion_min)} min` : '';
    const sync     = s.google_sync_estado && s.google_sync_estado !== 'NO_APLICA'
      ? syncCitaBadge(s.google_sync_estado)
      : '';
    const syncError = s.google_sync_estado === 'ERROR' && s.google_sync_error
      ? `<div class="admin-sync-error-text"><i class="fa-solid fa-triangle-exclamation"></i> ${esc(s.google_sync_error)}</div>`
      : '';

    const id = safeId(s.id);
    const syncBloqueado = s.google_sync_estado === 'SINCRONIZANDO' &&
      s.google_sync_at &&
      (Date.now() - new Date(s.google_sync_at).getTime()) < 120000;
    let accionesCita = '';
    if (estado === 'PENDIENTE') {
      accionesCita = `
        <button type="button" class="btn btn-success btn-sm" onclick="accionCita('${id}','confirmar',this)"><i class="fa-solid fa-check"></i> Confirmar</button>
        <button type="button" class="btn btn-danger btn-sm" onclick="accionCita('${id}','cancelar',this)"><i class="fa-solid fa-xmark"></i> Cancelar</button>`;
    } else if (estado === 'CONFIRMADA') {
      const reintentar = ['PENDIENTE', 'ERROR'].includes(s.google_sync_estado) ||
        (s.google_sync_estado === 'SINCRONIZANDO' && !syncBloqueado);
      accionesCita = `
        ${reintentar ? `<button type="button" class="btn btn-secondary btn-sm" onclick="accionCita('${id}','reintentar',this)"><i class="fa-solid fa-rotate-right"></i> Reintentar sync</button>` : ''}
        <button type="button" class="btn btn-danger btn-sm" onclick="accionCita('${id}','cancelar',this)"><i class="fa-solid fa-ban"></i> Cancelar cita</button>`;
    } else if (estado === 'CANCELADA' && s.google_sync_estado === 'ERROR') {
      accionesCita = `
        <button type="button" class="btn btn-secondary btn-sm" onclick="accionCita('${id}','reintentar',this)"><i class="fa-solid fa-rotate-right"></i> Reintentar sync</button>`;
    }

    const llamar = tel
      ? `<a class="btn btn-secondary btn-sm" href="tel:${tel}"><i class="fa-solid fa-phone"></i> Llamar</a>`
      : '';
    const whats = digits
      ? `<a class="btn btn-success btn-sm" href="https://wa.me/${digits}" target="_blank" rel="noopener noreferrer"><i class="fa-brands fa-whatsapp"></i> WhatsApp</a>`
      : '';
    let correo = '';
    if (email) {
      const asunto = encodeURIComponent('Confirmación de visita — AD Motors');
      const cuerpo = encodeURIComponent(
        `Hola ${s.nombre_asistente || ''},\n\nTe contactamos desde AD Motors para confirmar tu visita al vehículo ${s.marca_modelo || ''} el ${fecha} a las ${hora}.\n\nGracias.`
      );
      correo = `<a class="btn btn-outline btn-sm" href="mailto:${encodeURIComponent(email)}?subject=${asunto}&body=${cuerpo}"><i class="fa-regular fa-envelope"></i> Email</a>`;
    }

    return `
      <div class="admin-visita">
        <div class="admin-visita-info">
          <div class="admin-visita-name"><i class="fa-regular fa-user"></i> ${nombre}</div>
          <div class="admin-visita-head">${estadoCitaBadge(estado)} ${sync}</div>
          <div class="admin-visita-meta"><i class="fa-solid fa-car"></i> ${vehiculo}</div>
          <div class="admin-visita-meta"><i class="fa-regular fa-calendar"></i> ${fecha} · ${hora}${duracion}</div>
          ${tel ? `<div class="admin-visita-meta"><i class="fa-solid fa-phone"></i> ${esc(tel)}</div>` : ''}
          ${email ? `<div class="admin-visita-meta"><i class="fa-regular fa-envelope"></i> ${esc(email)}</div>` : ''}
          ${syncError}
        </div>
        <div class="admin-visita-actions">${accionesCita}${llamar}${whats}${correo}</div>
      </div>`;
  }).join('');
}

async function accionCita(id, accion, btn) {
  const cita = visitas.find(v => v.id === id);
  const etiqueta = cita?.nombre_asistente || 'esta solicitud';

  if (accion === 'confirmar' && !window.confirm(`¿Confirmar la solicitud de ${etiqueta}? Se añadirá a Google Calendar.`)) return;
  if (accion === 'cancelar' && !window.confirm(`¿Cancelar la cita de ${etiqueta}? Si ya estaba en Google Calendar, se eliminará de allí también.`)) return;

  const rpc = accion === 'confirmar'
    ? 'confirmar_solicitud_visita'
    : accion === 'cancelar'
      ? 'cancelar_cita'
      : 'reintentar_sincronizacion_cita';
  const okMsg = accion === 'confirmar'
    ? 'Solicitud confirmada. Sincronizando con Google Calendar…'
    : accion === 'cancelar'
      ? 'Cita cancelada. Actualizando Google Calendar…'
      : 'Reintento de sincronización programado.';

  if (btn) setLoading(btn, true);
  try {
    const { error } = await db.rpc(rpc, { p_id: id });
    if (error) throw error;
    showToast(okMsg, 'success');
    citasPollCount = 0;
    await cargarVisitas();
    programarRecargaVisitas();
  } catch (err) {
    showToast(err?.message || 'No se pudo completar la acción', 'error');
  } finally {
    if (btn && document.body.contains(btn)) setLoading(btn, false);
  }
}

// Refresca la lista mientras el webhook está sincronizando con Google.
function programarRecargaVisitas() {
  if (citasPollCount >= 6) return;
  clearTimeout(citasPollTimer);
  citasPollTimer = setTimeout(async () => {
    citasPollCount++;
    await cargarVisitas();
    const hayPendientes = visitas.some(v =>
      v.google_sync_estado === 'PENDIENTE' || v.google_sync_estado === 'SINCRONIZANDO');
    if (hayPendientes) programarRecargaVisitas();
  }, 2500);
}

// ─── Horario de citas y calendario de disponibilidad ───────────────────────
function timeToMinutes(value) {
  const [h, m] = String(value || '').split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return NaN;
  return h * 60 + m;
}

async function cargarConfiguracionCitas() {
  const estado = document.getElementById('citasConfigEstado');
  const { data, error } = await db
    .from('configuracion_citas')
    .select('*')
    .eq('id', 1)
    .single();

  if (error || !data) {
    if (estado) estado.textContent = 'Sin configurar';
    console.warn('Configuración de citas no disponible:', error);
    await cargarBloqueosCalendario();
    return;
  }

  const dias = (data.dias_semana || []).map(Number);
  diasCitasSemana = dias.length ? dias : [1, 2, 3, 4, 5];
  document.querySelectorAll('input[name="citasDia"]').forEach(cb => {
    cb.checked = dias.includes(Number(cb.value));
  });

  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val;
  };
  setVal('citasApertura', String(data.hora_apertura || '09:00').slice(0, 5));
  setVal('citasCierre', String(data.hora_cierre || '21:00').slice(0, 5));
  setVal('citasDuracion', data.duracion_min ?? 60);
  setVal('citasCapacidad', data.capacidad ?? 1);
  setVal('citasAnticipacion', data.dias_anticipacion ?? 30);

  if (estado) estado.textContent = 'Guardado';
  await cargarBloqueosCalendario();
}

async function guardarConfiguracionCitas(event) {
  event.preventDefault();
  const errEl = document.getElementById('citasConfigError');
  if (errEl) errEl.textContent = '';

  const dias = [...document.querySelectorAll('input[name="citasDia"]:checked')]
    .map(cb => Number(cb.value));
  const apertura = document.getElementById('citasApertura')?.value || '';
  const cierre = document.getElementById('citasCierre')?.value || '';
  const duracion = Number(document.getElementById('citasDuracion')?.value);
  const capacidad = Number(document.getElementById('citasCapacidad')?.value);
  const anticipacion = Number(document.getElementById('citasAnticipacion')?.value);

  const fallo = (msg) => {
    if (errEl) errEl.textContent = msg;
    return;
  };

  if (!dias.length) return fallo('Selecciona al menos un día de la semana.');
  if (!apertura || !cierre) return fallo('Indica la hora de apertura y de cierre.');
  const minApertura = timeToMinutes(apertura);
  const minCierre = timeToMinutes(cierre);
  if (!Number.isFinite(minApertura) || !Number.isFinite(minCierre)) {
    return fallo('Las horas de apertura y cierre no son válidas.');
  }
  if (minApertura < 9 * 60) return fallo('La apertura no puede ser antes de las 09:00.');
  if (minCierre > 21 * 60) return fallo('El cierre no puede ser después de las 21:00.');
  if (minApertura >= minCierre) return fallo('El cierre debe ser posterior a la apertura.');
  if (!Number.isInteger(duracion) || duracion < 15 || duracion > 240) {
    return fallo('La duración debe estar entre 15 y 240 minutos.');
  }
  if (minCierre - minApertura < duracion) {
    return fallo('La duración de la cita no cabe entre la apertura y el cierre.');
  }
  if (!Number.isInteger(capacidad) || capacidad < 1 || capacidad > 10) {
    return fallo('Las citas por franja deben estar entre 1 y 10.');
  }
  if (!Number.isInteger(anticipacion) || anticipacion < 1 || anticipacion > 365) {
    return fallo('La antelación debe estar entre 1 y 365 días.');
  }

  const btn = document.getElementById('btnGuardarHorario');
  setLoading(btn, true);
  try {
    const { error } = await db.rpc('guardar_configuracion_citas', {
      p_dias_semana: dias,
      p_hora_apertura: apertura,
      p_hora_cierre: cierre,
      p_duracion_min: duracion,
      p_capacidad: capacidad,
      p_dias_anticipacion: anticipacion,
    });
    if (error) throw error;
    showToast('Horario de citas guardado', 'success');
    await cargarConfiguracionCitas();
  } catch (err) {
    const msg = err?.message || 'No se pudo guardar el horario de citas';
    if (errEl) errEl.textContent = msg;
    showToast(msg, 'error');
  } finally {
    if (btn) setLoading(btn, false);
  }
}

// ─── Calendario de disponibilidad: días y franjas bloqueadas ───────────────
function fechaISO(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function hoyISO() {
  return fechaISO(new Date());
}

function fechaLargaCalendario(fecha) {
  try {
    const texto = new Date(`${fecha}T12:00:00`).toLocaleDateString('es-ES', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    });
    return texto.charAt(0).toUpperCase() + texto.slice(1);
  } catch (_) {
    return fecha;
  }
}

function horaCorta(value) {
  return String(value || '').slice(0, 5);
}

function bloqueosDelDia(fecha) {
  return bloqueosCitas.filter(b => String(b.fecha || '').slice(0, 10) === fecha);
}

function cerrarAvisoCalendario() {
  const aviso = document.getElementById('calAviso');
  if (!aviso) return;
  aviso.classList.add('hidden');
  aviso.textContent = '';
}

function mostrarAvisoCalendario(msg) {
  const aviso = document.getElementById('calAviso');
  if (!aviso) return;
  aviso.textContent = msg;
  aviso.classList.remove('hidden');
}

async function cargarBloqueosCalendario() {
  if (!calMes) {
    const hoy = new Date();
    calMes = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
  }

  const desde = fechaISO(new Date(calMes.getFullYear(), calMes.getMonth(), 1));
  const hasta = fechaISO(new Date(calMes.getFullYear(), calMes.getMonth() + 1, 0));

  const { data, error } = await db.rpc('obtener_bloqueos_citas', {
    p_desde: desde,
    p_hasta: hasta,
  });

  if (error) {
    bloqueosCitas = [];
    const detalle = String(error.message || '');
    const faltaSql = /function|schema cache|does not exist|no existe|not found/i.test(detalle);
    mostrarAvisoCalendario(
      faltaSql
        ? 'Vuelve a ejecutar el SQL de citas para activar el calendario de bloqueos.'
        : (detalle || 'No se pudieron cargar los bloqueos del calendario.')
    );
    renderCalendarioCitas();
    return;
  }

  cerrarAvisoCalendario();
  bloqueosCitas = Array.isArray(data) ? data : [];
  renderCalendarioCitas();
}

function renderCalendarioCitas() {
  const grid = document.getElementById('calGrid');
  const mesEl = document.getElementById('calMes');
  if (!grid || !mesEl || !calMes) return;

  const y = calMes.getFullYear();
  const m = calMes.getMonth();
  const nombreMes = calMes.toLocaleDateString('es-ES', { month: 'long', year: 'numeric' });
  mesEl.textContent = nombreMes.charAt(0).toUpperCase() + nombreMes.slice(1);

  const primerDiaSemana = (new Date(y, m, 1).getDay() + 6) % 7; // lunes = 0
  const diasMes = new Date(y, m + 1, 0).getDate();
  const hoy = hoyISO();
  let html = '';

  for (let i = 0; i < primerDiaSemana; i++) {
    html += '<span class="admin-cal-empty" aria-hidden="true"></span>';
  }

  for (let dia = 1; dia <= diasMes; dia++) {
    const fecha = fechaISO(new Date(y, m, dia));
    const bloques = bloqueosDelDia(fecha);
    const diaBloqueado = bloques.find(b => b.tipo === 'dia');
    const franjas = bloques.filter(b => b.tipo === 'franja');
    const isodow = ((new Date(y, m, dia).getDay() + 6) % 7) + 1;
    const noLaborable = !diasCitasSemana.includes(isodow);

    const clases = ['admin-cal-day'];
    if (fecha < hoy) clases.push('is-past');
    if (fecha === hoy) clases.push('is-today');
    if (noLaborable) clases.push('is-nonworking');
    if (diaBloqueado) clases.push('is-blocked');
    else if (franjas.length) clases.push('is-partial');
    if (fecha === calDiaSeleccionado) clases.push('is-selected');

    const tituloPartes = [];
    if (diaBloqueado) {
      tituloPartes.push(`Día bloqueado${diaBloqueado.motivo ? `: ${diaBloqueado.motivo}` : ''}`);
    }
    franjas.forEach(f => {
      tituloPartes.push(`${horaCorta(f.hora_inicio)}–${horaCorta(f.hora_fin)}${f.motivo ? `: ${f.motivo}` : ''}`);
    });
    const title = tituloPartes.length
      ? `${fechaLargaCalendario(fecha)} · ${tituloPartes.join(' · ')}`
      : fechaLargaCalendario(fecha);

    const puntos = [];
    if (diaBloqueado) puntos.push('<i class="admin-cal-dot dia"></i>');
    for (let i = 0; i < Math.min(franjas.length, 3); i++) {
      puntos.push('<i class="admin-cal-dot franja"></i>');
    }

    html += `
      <button type="button" class="${clases.join(' ')}" data-fecha="${fecha}" title="${esc(title)}" aria-label="${esc(title)}" aria-pressed="${fecha === calDiaSeleccionado ? 'true' : 'false'}">
        <span class="admin-cal-num">${dia}</span>
        <span class="admin-cal-dots" aria-hidden="true">${puntos.join('')}</span>
      </button>`;
  }

  grid.innerHTML = html;
  renderDetalleCalendario();
}

function renderDetalleCalendario() {
  const cont = document.getElementById('calDetalle');
  if (!cont) return;

  if (!calDiaSeleccionado) {
    cont.classList.add('hidden');
    cont.innerHTML = '';
    return;
  }

  const fecha = calDiaSeleccionado;
  const bloques = bloqueosDelDia(fecha);
  const diaBloqueado = bloques.find(b => b.tipo === 'dia');
  const franjas = bloques
    .filter(b => b.tipo === 'franja')
    .sort((a, b) => String(a.hora_inicio).localeCompare(String(b.hora_inicio)));
  const esPasado = fecha < hoyISO();

  const estadoHtml = diaBloqueado
    ? '<span class="admin-cal-estado is-blocked">Día bloqueado</span>'
    : franjas.length
      ? '<span class="admin-cal-estado is-partial">Con franjas bloqueadas</span>'
      : '<span class="admin-cal-estado">Sin bloqueos</span>';

  const listaFranjas = franjas.length
    ? franjas.map(f => `
        <div class="admin-bloqueo-item">
          <div class="admin-bloqueo-info">
            <span class="admin-bloqueo-fecha">${esc(horaCorta(f.hora_inicio))} – ${esc(horaCorta(f.hora_fin))}</span>
            ${f.motivo ? `<span class="admin-bloqueo-motivo">${esc(f.motivo)}</span>` : ''}
          </div>
          <button type="button" class="btn btn-secondary btn-sm" data-cal-action="desbloquear-franja" data-id="${esc(f.id)}">
            <i class="fa-solid fa-lock-open"></i> Desbloquear
          </button>
        </div>`).join('')
    : '<div class="admin-bloqueo-vacio">Sin franjas bloqueadas este día.</div>';

  let accionesHtml = '';
  if (esPasado) {
    accionesHtml = '<div class="admin-cal-aviso">Este día ya ha pasado: solo puedes consultar o quitar sus bloqueos.</div>';
    if (diaBloqueado) {
      accionesHtml += `
        <div class="admin-bloqueo-item">
          <div class="admin-bloqueo-info">
            <span class="admin-bloqueo-fecha">Todo el día</span>
            ${diaBloqueado.motivo ? `<span class="admin-bloqueo-motivo">${esc(diaBloqueado.motivo)}</span>` : ''}
          </div>
          <button type="button" class="btn btn-secondary btn-sm" data-cal-action="desbloquear-dia">
            <i class="fa-solid fa-lock-open"></i> Desbloquear día
          </button>
        </div>`;
    }
  } else if (diaBloqueado) {
    accionesHtml = `
      <div class="admin-bloqueo-item">
        <div class="admin-bloqueo-info">
          <span class="admin-bloqueo-fecha">Todo el día</span>
          ${diaBloqueado.motivo ? `<span class="admin-bloqueo-motivo">${esc(diaBloqueado.motivo)}</span>` : ''}
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-cal-action="desbloquear-dia">
          <i class="fa-solid fa-lock-open"></i> Desbloquear día
        </button>
      </div>
      <div class="admin-cal-aviso">Para bloquear solo unas horas, desbloquea primero el día completo.</div>`;
  } else {
    accionesHtml = `
      <form id="calFormDia" class="admin-cal-form" novalidate>
        <div class="form-group">
          <label class="form-label" for="calDiaMotivo">Bloquear todo el día · motivo <span class="admin-opcional">(opcional)</span></label>
          <input type="text" id="calDiaMotivo" class="form-input no-icon" maxlength="120" placeholder="Festivo, vacaciones, inventario...">
        </div>
        <button type="submit" class="btn btn-secondary btn-sm"><i class="fa-solid fa-ban"></i> Bloquear todo el día</button>
      </form>
      <form id="calFormFranja" class="admin-cal-form" novalidate>
        <strong class="admin-cal-form-title"><i class="fa-regular fa-clock"></i> Bloquear una franja horaria</strong>
        <div class="admin-cal-form-row">
          <div class="form-group">
            <label class="form-label" for="calFranjaInicio">Desde</label>
            <input type="time" id="calFranjaInicio" class="form-input no-icon" min="09:00" max="21:00" step="900" value="09:00">
          </div>
          <div class="form-group">
            <label class="form-label" for="calFranjaFin">Hasta</label>
            <input type="time" id="calFranjaFin" class="form-input no-icon" min="09:00" max="21:00" step="900" value="14:00">
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="calFranjaMotivo">Motivo <span class="admin-opcional">(opcional)</span></label>
          <input type="text" id="calFranjaMotivo" class="form-input no-icon" maxlength="120" placeholder="Médico, gestión, recado...">
        </div>
        <button type="submit" class="btn btn-secondary btn-sm"><i class="fa-regular fa-clock"></i> Bloquear franja</button>
      </form>`;
  }

  cont.innerHTML = `
    <div class="admin-cal-detalle-head">
      <div>
        <h4 class="admin-cal-detalle-title"><i class="fa-regular fa-calendar"></i> ${esc(fechaLargaCalendario(fecha))}</h4>
        ${estadoHtml}
      </div>
      <button type="button" class="btn btn-secondary btn-sm" data-cal-action="cerrar">
        <i class="fa-solid fa-xmark"></i> Cerrar
      </button>
    </div>
    ${accionesHtml}
    <div>
      <div class="admin-cal-subtitle">Franjas bloqueadas</div>
      <div class="admin-bloqueos-list">${listaFranjas}</div>
    </div>`;
  cont.classList.remove('hidden');
}

function cambiarMesCalendario(delta) {
  const base = calMes || new Date();
  calMes = new Date(base.getFullYear(), base.getMonth() + delta, 1);
  calDiaSeleccionado = null;
  cargarBloqueosCalendario();
}

function irAHoyCalendario() {
  const hoy = new Date();
  calMes = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
  calDiaSeleccionado = fechaISO(hoy);
  cargarBloqueosCalendario();
}

function onCalendarioClick(event) {
  const btn = event.target.closest('.admin-cal-day');
  if (!btn || !btn.dataset.fecha) return;
  calDiaSeleccionado = calDiaSeleccionado === btn.dataset.fecha ? null : btn.dataset.fecha;
  renderCalendarioCitas();
}

function onDetalleCalendarioClick(event) {
  const btn = event.target.closest('button[data-cal-action]');
  if (!btn) return;
  const action = btn.dataset.calAction;
  if (action === 'cerrar') {
    calDiaSeleccionado = null;
    renderCalendarioCitas();
  } else if (action === 'desbloquear-dia') {
    desbloquearDiaCita(calDiaSeleccionado, btn);
  } else if (action === 'desbloquear-franja') {
    desbloquearFranjaCita(Number(btn.dataset.id), btn);
  }
}

function onDetalleCalendarioSubmit(event) {
  if (event.target.id === 'calFormDia') {
    event.preventDefault();
    bloquearDiaCita(event);
  } else if (event.target.id === 'calFormFranja') {
    event.preventDefault();
    bloquearFranjaCita(event);
  }
}

async function bloquearDiaCita(event) {
  const fecha = calDiaSeleccionado;
  if (!fecha) return;
  if (fecha < hoyISO()) { showToast('No puedes bloquear una fecha pasada', 'error'); return; }

  const motivoEl = document.getElementById('calDiaMotivo');
  const btn = event?.submitter || event?.target?.querySelector('button[type="submit"]');
  if (btn) setLoading(btn, true);
  try {
    const { error } = await db.rpc('bloquear_dia_cita', {
      p_fecha: fecha,
      p_motivo: motivoEl?.value.trim() || null,
    });
    if (error) throw error;
    showToast('Día bloqueado en la agenda', 'success');
    await cargarBloqueosCalendario();
  } catch (err) {
    showToast(err?.message || 'No se pudo bloquear el día', 'error');
  } finally {
    if (btn && document.body.contains(btn)) setLoading(btn, false);
  }
}

async function bloquearFranjaCita(event) {
  const fecha = calDiaSeleccionado;
  if (!fecha) return;
  if (fecha < hoyISO()) { showToast('No puedes bloquear una fecha pasada', 'error'); return; }

  const inicio = document.getElementById('calFranjaInicio')?.value || '';
  const fin = document.getElementById('calFranjaFin')?.value || '';
  const motivo = document.getElementById('calFranjaMotivo')?.value.trim() || null;
  const btn = event?.submitter || event?.target?.querySelector('button[type="submit"]');

  const minInicio = timeToMinutes(inicio);
  const minFin = timeToMinutes(fin);
  if (!inicio || !fin || !Number.isFinite(minInicio) || !Number.isFinite(minFin)) {
    showToast('Indica la hora de inicio y de fin', 'error');
    return;
  }
  if (minInicio >= minFin) {
    showToast('La hora de fin debe ser posterior a la de inicio', 'error');
    return;
  }
  if (minInicio < 9 * 60 || minFin > 21 * 60) {
    showToast('La franja debe estar entre las 09:00 y las 21:00', 'error');
    return;
  }

  if (btn) setLoading(btn, true);
  try {
    const { error } = await db.rpc('bloquear_franja_cita', {
      p_fecha: fecha,
      p_hora_inicio: inicio,
      p_hora_fin: fin,
      p_motivo: motivo,
    });
    if (error) throw error;
    showToast('Franja horaria bloqueada', 'success');
    await cargarBloqueosCalendario();
  } catch (err) {
    showToast(err?.message || 'No se pudo bloquear la franja', 'error');
  } finally {
    if (btn && document.body.contains(btn)) setLoading(btn, false);
  }
}

async function desbloquearDiaCita(fecha, btn) {
  if (!fecha) return;
  if (btn) setLoading(btn, true);
  try {
    const { error } = await db.rpc('desbloquear_dia_cita', { p_fecha: fecha });
    if (error) throw error;
    showToast('Día desbloqueado', 'success');
    await cargarBloqueosCalendario();
  } catch (err) {
    showToast(err?.message || 'No se pudo desbloquear el día', 'error');
  } finally {
    if (btn && document.body.contains(btn)) setLoading(btn, false);
  }
}

async function desbloquearFranjaCita(id, btn) {
  if (!Number.isFinite(id)) return;
  if (btn) setLoading(btn, true);
  try {
    const { error } = await db.rpc('desbloquear_franja_cita', { p_id: id });
    if (error) throw error;
    showToast('Franja desbloqueada', 'success');
    await cargarBloqueosCalendario();
  } catch (err) {
    showToast(err?.message || 'No se pudo desbloquear la franja', 'error');
  } finally {
    if (btn && document.body.contains(btn)) setLoading(btn, false);
  }
}

// ─── Arranque ───────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  comprobarAdmin();
  document.getElementById('btnNuevo')?.addEventListener('click', () => abrirFormulario(null));
  document.getElementById('formVehiculo')?.addEventListener('submit', guardarVehiculo);
  document.getElementById('vImagenes')?.addEventListener('change', onSeleccionImagenes);
  document.getElementById('btnConfirmarEliminar')?.addEventListener('click', confirmarEliminar);
  document.getElementById('formHorarioCitas')?.addEventListener('submit', guardarConfiguracionCitas);
  document.getElementById('calPrev')?.addEventListener('click', () => cambiarMesCalendario(-1));
  document.getElementById('calNext')?.addEventListener('click', () => cambiarMesCalendario(1));
  document.getElementById('calHoy')?.addEventListener('click', irAHoyCalendario);
  document.getElementById('calGrid')?.addEventListener('click', onCalendarioClick);
  document.getElementById('calDetalle')?.addEventListener('click', onDetalleCalendarioClick);
  document.getElementById('calDetalle')?.addEventListener('submit', onDetalleCalendarioSubmit);

  // Solo dígitos en año, kilometraje y precio
  [['vAno', /[^0-9]/g], ['vKm', /[^0-9]/g], ['vPotencia', /[^0-9]/g], ['vPrecio', /[^0-9.,]/g]].forEach(([id, re]) => {
    document.getElementById(id)?.addEventListener('input', e => { e.target.value = e.target.value.replace(re, ''); });
  });

  document.querySelectorAll('.modal-overlay').forEach(o =>
    o.addEventListener('click', e => { if (e.target === o) o.classList.remove('open'); }));
});
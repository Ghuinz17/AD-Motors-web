-- ============================================================
-- AD Motor's — Chatbot de citas y Google Calendar
-- Ejecutar una vez en Supabase → SQL Editor.
-- Es idempotente: se puede volver a ejecutar sin perder datos.
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. Columnas nuevas en solicitudes_revision
-- ------------------------------------------------------------
alter table public.solicitudes_revision
  add column if not exists duracion_min        integer not null default 60,
  add column if not exists google_event_id     text,
  add column if not exists google_sync_estado  text not null default 'NO_APLICA',
  add column if not exists google_sync_error   text,
  add column if not exists google_sync_at      timestamptz;

create index if not exists idx_solicitudes_citas_fecha_hora
  on public.solicitudes_revision (fecha_visita, hora_visita)
  where tipo = 'visita';

-- ------------------------------------------------------------
-- 2. Configuración de la agenda
-- ------------------------------------------------------------
create table if not exists public.configuracion_citas (
  id                 smallint primary key default 1 check (id = 1),
  dias_semana        smallint[] not null default '{1,2,3,4,5}'::smallint[],
  hora_apertura      time not null default '09:00',
  hora_cierre        time not null default '21:00',
  duracion_min       integer not null default 60,
  intervalo_min      integer not null default 30,
  capacidad          integer not null default 1,
  dias_anticipacion  integer not null default 30,
  actualizado_en     timestamptz not null default now()
);

alter table public.configuracion_citas
  add column if not exists intervalo_min integer not null default 30;

insert into public.configuracion_citas (id)
values (1)
on conflict (id) do nothing;

-- La cita siempre dura 60 minutos; los inicios posibles van cada 30 minutos.
update public.configuracion_citas
   set duracion_min = 60,
       intervalo_min = 30
 where id = 1
   and (duracion_min <> 60 or intervalo_min <> 30);

alter table public.configuracion_citas
  drop constraint if exists configuracion_citas_horario_check;

alter table public.configuracion_citas
  add constraint configuracion_citas_horario_check check (
    hora_apertura >= time '09:00'
    and hora_cierre <= time '21:00'
    and hora_apertura < hora_cierre
    and duracion_min between 15 and 240
    and intervalo_min between 5 and 240
    and capacidad between 1 and 10
    and dias_anticipacion between 1 and 365
    and extract(epoch from (hora_cierre - hora_apertura)) >= duracion_min * 60
    and dias_semana is not null
    and array_length(dias_semana, 1) >= 1
    and dias_semana <@ array[1,2,3,4,5,6,7]::smallint[]
  );

create table if not exists public.dias_bloqueados_citas (
  fecha       date primary key,
  motivo      text,
  creado_en   timestamptz not null default now()
);

-- Franjas horarias bloqueadas dentro de un día (por ejemplo, un lunes por la mañana).
create table if not exists public.franjas_bloqueadas_citas (
  id           bigint generated always as identity primary key,
  fecha        date not null,
  hora_inicio  time not null,
  hora_fin     time not null,
  motivo       text,
  creado_en    timestamptz not null default now(),
  constraint franjas_bloqueadas_citas_rango_check check (
    hora_inicio >= time '09:00'
    and hora_fin <= time '21:00'
    and hora_inicio < hora_fin
  )
);

create index if not exists idx_franjas_bloqueadas_citas_fecha
  on public.franjas_bloqueadas_citas (fecha, hora_inicio);

-- ------------------------------------------------------------
-- 3. RLS: solo administradores pueden leer la configuración
-- ------------------------------------------------------------
alter table public.configuracion_citas enable row level security;
alter table public.dias_bloqueados_citas enable row level security;
alter table public.franjas_bloqueadas_citas enable row level security;

drop policy if exists "config_citas_select_admin" on public.configuracion_citas;
create policy "config_citas_select_admin"
  on public.configuracion_citas
  for select
  to authenticated
  using (public.es_admin());

drop policy if exists "dias_bloqueados_select_admin" on public.dias_bloqueados_citas;
create policy "dias_bloqueados_select_admin"
  on public.dias_bloqueados_citas
  for select
  to authenticated
  using (public.es_admin());

drop policy if exists "franjas_bloqueadas_select_admin" on public.franjas_bloqueadas_citas;
create policy "franjas_bloqueadas_select_admin"
  on public.franjas_bloqueadas_citas
  for select
  to authenticated
  using (public.es_admin());

grant select on public.franjas_bloqueadas_citas to authenticated;

-- Devuelve true si la cita [p_hora, p_hora + duración) se solapa con
-- alguna franja bloqueada de ese día.
create or replace function public.hora_bloqueada_cita(
  p_fecha    date,
  p_hora     time,
  p_duracion integer
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.franjas_bloqueadas_citas f
    where f.fecha = p_fecha
      and f.hora_inicio::interval < p_hora::interval + make_interval(mins => greatest(coalesce(p_duracion, 60), 1))
      and f.hora_fin::interval > p_hora::interval
  );
$$;

revoke all on function public.hora_bloqueada_cita(date, time, integer) from public, anon, authenticated;

-- ------------------------------------------------------------
-- 4. Validación común de citas
--    - Bloquea siempre de 21:00 a 09:00.
--    - Impide reservar en franjas bloqueadas.
--    - Impide superar la capacidad de la franja.
-- ------------------------------------------------------------
create or replace function public.validar_cita_visita()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg       public.configuracion_citas%rowtype;
  v_ocupadas  integer;
begin
  if coalesce(new.tipo, 'visita') <> 'visita' then
    return new;
  end if;

  if coalesce(new.estado, 'PENDIENTE') not in ('PENDIENTE', 'CONFIRMADA') then
    return new;
  end if;

  if new.fecha_visita is null or new.hora_visita is null then
    return new;
  end if;

  -- Bloqueo nocturno obligatorio: la cita completa debe caber entre 09:00 y 21:00.
  -- Se comprueba también el inicio >= 21:00 y el posible desbordamiento de `time`.
  if new.hora_visita < time '09:00'
     or new.hora_visita >= time '21:00'
     or new.hora_visita + make_interval(mins => coalesce(new.duracion_min, 60)) > time '21:00'
     or new.hora_visita + make_interval(mins => coalesce(new.duracion_min, 60)) <= new.hora_visita then
    raise exception 'Las citas solo pueden realizarse entre las 09:00 y las 21:00.';
  end if;

  if public.hora_bloqueada_cita(new.fecha_visita, new.hora_visita, coalesce(new.duracion_min, 60)) then
    raise exception 'Esa hora está bloqueada en la agenda. Elige otra franja.';
  end if;

  select * into v_cfg
  from public.configuracion_citas
  where id = 1;

  if found then
    -- Bloqueo por día para que citas solapadas no superen la capacidad.
    perform pg_advisory_xact_lock(
      hashtext('citas:' || new.fecha_visita::text)
    );

    select count(*) into v_ocupadas
    from public.solicitudes_revision s
    where s.tipo = 'visita'
      and s.estado in ('PENDIENTE', 'CONFIRMADA')
      and s.fecha_visita = new.fecha_visita
      and s.hora_visita::interval < new.hora_visita::interval
          + make_interval(mins => coalesce(new.duracion_min, v_cfg.duracion_min, 60))
      and s.hora_visita::interval
          + make_interval(mins => coalesce(s.duracion_min, v_cfg.duracion_min, 60))
          > new.hora_visita::interval
      and (new.id is null or s.id <> new.id);

    if v_ocupadas >= v_cfg.capacidad then
      raise exception 'Esa hora ya no está disponible. Elige otra franja.';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_validar_cita_visita on public.solicitudes_revision;
create trigger trg_validar_cita_visita
  before insert or update of fecha_visita, hora_visita, tipo, estado, duracion_min
  on public.solicitudes_revision
  for each row
  execute function public.validar_cita_visita();

-- ------------------------------------------------------------
-- 5. Información pública de la agenda para el chatbot
-- ------------------------------------------------------------
create or replace function public.obtener_info_citas()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'dias_semana',       dias_semana,
    'hora_apertura',     to_char(hora_apertura, 'HH24:MI'),
    'hora_cierre',       to_char(hora_cierre, 'HH24:MI'),
    'duracion_min',      duracion_min,
    'intervalo_min',     intervalo_min,
    'dias_anticipacion', dias_anticipacion
  )
  from public.configuracion_citas
  where id = 1;
$$;

revoke all on function public.obtener_info_citas() from public;
grant execute on function public.obtener_info_citas() to anon, authenticated;

-- ------------------------------------------------------------
-- 6. Horas disponibles reales
-- ------------------------------------------------------------
create or replace function public.obtener_horas_disponibles(p_fecha date)
returns table (hora time, disponibles integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg public.configuracion_citas%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión para consultar la disponibilidad.';
  end if;

  select * into v_cfg
  from public.configuracion_citas
  where id = 1;

  if not found then
    return;
  end if;

  if p_fecha is null
     or p_fecha < (now() at time zone 'Europe/Madrid')::date + 1
     or p_fecha > (now() at time zone 'Europe/Madrid')::date + v_cfg.dias_anticipacion then
    return;
  end if;

  if not (extract(isodow from p_fecha)::smallint = any(v_cfg.dias_semana)) then
    return;
  end if;

  if exists (select 1 from public.dias_bloqueados_citas where fecha = p_fecha) then
    return;
  end if;

  return query
  with slots as (
    select gs::time as h
    from generate_series(
      timestamp '2000-01-01' + v_cfg.hora_apertura,
      timestamp '2000-01-01' + v_cfg.hora_cierre - make_interval(mins => v_cfg.duracion_min),
      make_interval(mins => coalesce(v_cfg.intervalo_min, 30))
    ) gs
    where not public.hora_bloqueada_cita(p_fecha, gs::time, v_cfg.duracion_min)
  )
  select s.h,
         greatest(v_cfg.capacidad - count(r.id)::integer, 0) as disponibles
  from slots s
  left join public.solicitudes_revision r
    on r.tipo = 'visita'
   and r.estado in ('PENDIENTE', 'CONFIRMADA')
   and r.fecha_visita = p_fecha
   and r.hora_visita::interval < s.h::interval + make_interval(mins => v_cfg.duracion_min)
   and r.hora_visita::interval + make_interval(mins => coalesce(r.duracion_min, v_cfg.duracion_min)) > s.h::interval
  group by s.h
  having count(r.id) < v_cfg.capacidad
  order by s.h;
end;
$$;

revoke all on function public.obtener_horas_disponibles(date) from public, anon;
grant execute on function public.obtener_horas_disponibles(date) to authenticated;

-- Días con al menos una franja libre, para sugerir otro día en el chatbot.
create or replace function public.obtener_dias_disponibles(p_dias integer default 14)
returns table (fecha date, libres integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg    public.configuracion_citas%rowtype;
  v_hoy    date;
  v_limite date;
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión para consultar la disponibilidad.';
  end if;

  select * into v_cfg
  from public.configuracion_citas
  where id = 1;

  if not found then
    return;
  end if;

  v_hoy    := (now() at time zone 'Europe/Madrid')::date;
  v_limite := least(
    v_hoy + greatest(1, least(coalesce(p_dias, 14), 60)),
    v_hoy + v_cfg.dias_anticipacion
  );

  return query
  with dias as (
    select gs::date as f
    from generate_series(v_hoy + 1, v_limite, interval '1 day') gs
  )
  select d.f,
         (select count(*)::integer from public.obtener_horas_disponibles(d.f)) as libres
  from dias d
  where extract(isodow from d.f)::smallint = any(v_cfg.dias_semana)
    and not exists (
      select 1 from public.dias_bloqueados_citas b where b.fecha = d.f
    )
    and exists (
      select 1 from public.obtener_horas_disponibles(d.f)
    )
  order by d.f;
end;
$$;

revoke all on function public.obtener_dias_disponibles(integer) from public, anon;
grant execute on function public.obtener_dias_disponibles(integer) to authenticated;

-- Disponibilidad de un rango de fechas dentro de una franja horaria.
-- Devuelve solo huecos en los que la cita completa cabe dentro de la franja.
create or replace function public.obtener_disponibilidad_rango(
  p_desde       date,
  p_hasta       date default null,
  p_hora_inicio time default null,
  p_hora_fin    time default null
)
returns table (fecha date, hora time, disponibles integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg   public.configuracion_citas%rowtype;
  v_hoy   date;
  v_desde date;
  v_hasta date;
  v_ini   time;
  v_fin   time;
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión para consultar la disponibilidad.';
  end if;

  select * into v_cfg
  from public.configuracion_citas
  where id = 1;

  if not found then
    return;
  end if;

  if p_desde is null then
    raise exception 'Selecciona una fecha de inicio.';
  end if;

  v_hoy   := (now() at time zone 'Europe/Madrid')::date;
  v_desde := greatest(p_desde, v_hoy + 1);
  v_hasta := least(coalesce(p_hasta, p_desde), v_hoy + v_cfg.dias_anticipacion);

  if v_hasta < v_desde then
    return;
  end if;

  -- Límite de seguridad: como máximo 61 días por búsqueda.
  if v_hasta - v_desde > 60 then
    v_hasta := v_desde + 60;
  end if;

  v_ini := greatest(coalesce(p_hora_inicio, v_cfg.hora_apertura), v_cfg.hora_apertura);
  v_fin := least(coalesce(p_hora_fin, v_cfg.hora_cierre), v_cfg.hora_cierre);

  if v_fin <= v_ini then
    return;
  end if;

  return query
  with dias as (
    select gs::date as f
    from generate_series(v_desde::timestamp, v_hasta::timestamp, interval '1 day') gs
    where extract(isodow from gs)::smallint = any(v_cfg.dias_semana)
      and not exists (
        select 1 from public.dias_bloqueados_citas d where d.fecha = gs::date
      )
  ),
  horas as (
    select gs::time as h
    from generate_series(
      timestamp '2000-01-01' + v_cfg.hora_apertura,
      timestamp '2000-01-01' + v_cfg.hora_cierre - make_interval(mins => v_cfg.duracion_min),
      make_interval(mins => coalesce(v_cfg.intervalo_min, 30))
    ) gs
    where gs::time >= v_ini
      and gs::time + make_interval(mins => v_cfg.duracion_min) <= v_fin
  ),
  slots as (
    select d.f as fecha, h.h as hora
    from dias d
    cross join horas h
    where not public.hora_bloqueada_cita(d.f, h.h, v_cfg.duracion_min)
  )
  select s.fecha,
         s.hora,
         greatest(v_cfg.capacidad - count(r.id)::integer, 0) as disponibles
  from slots s
  left join public.solicitudes_revision r
    on r.tipo = 'visita'
   and r.estado in ('PENDIENTE', 'CONFIRMADA')
   and r.fecha_visita = s.fecha
   and r.hora_visita::interval < s.hora::interval + make_interval(mins => v_cfg.duracion_min)
   and r.hora_visita::interval + make_interval(mins => coalesce(r.duracion_min, v_cfg.duracion_min)) > s.hora::interval
  group by s.fecha, s.hora
  having count(r.id) < v_cfg.capacidad
  order by s.fecha, s.hora;
end;
$$;

revoke all on function public.obtener_disponibilidad_rango(date, date, time, time) from public, anon;
grant execute on function public.obtener_disponibilidad_rango(date, date, time, time) to authenticated;

-- ------------------------------------------------------------
-- 7. Crear una cita desde el chatbot
-- ------------------------------------------------------------
create or replace function public.crear_cita_chatbot(
  p_id_vehiculo text,
  p_fecha       date,
  p_hora        time,
  p_nombre      text default null,
  p_telefono    text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid            uuid := auth.uid();
  v_cfg            public.configuracion_citas%rowtype;
  v_veh            public.vehiculo%rowtype;
  v_nombre         text;
  v_telefono       text;
  v_email          text;
  v_ocupadas       integer;
  v_id             uuid;
  v_marca_modelo   text;
  v_hora_fin       time;
begin
  if v_uid is null then
    raise exception 'Debes iniciar sesión para reservar una cita.';
  end if;

  select * into v_cfg
  from public.configuracion_citas
  where id = 1;

  if not found then
    raise exception 'La agenda de citas todavía no está configurada.';
  end if;

  if p_fecha is null or p_hora is null then
    raise exception 'Selecciona una fecha y una hora.';
  end if;

  if p_fecha < (now() at time zone 'Europe/Madrid')::date + 1 then
    raise exception 'La cita debe ser a partir de mañana.';
  end if;

  if p_fecha > (now() at time zone 'Europe/Madrid')::date + v_cfg.dias_anticipacion then
    raise exception 'La fecha está demasiado lejos. Elige una más cercana.';
  end if;

  if not (extract(isodow from p_fecha)::smallint = any(v_cfg.dias_semana)) then
    raise exception 'Ese día no hay citas disponibles.';
  end if;

  if exists (select 1 from public.dias_bloqueados_citas where fecha = p_fecha) then
    raise exception 'Ese día está cerrado. Elige otra fecha.';
  end if;

  -- Bloqueo nocturno obligatorio.
  v_hora_fin := p_hora + make_interval(mins => v_cfg.duracion_min);

  if p_hora < time '09:00'
     or p_hora >= time '21:00'
     or v_hora_fin > time '21:00'
     or v_hora_fin <= p_hora then
    raise exception 'Las citas solo pueden realizarse entre las 09:00 y las 21:00.';
  end if;

  if p_hora < v_cfg.hora_apertura or v_hora_fin > v_cfg.hora_cierre then
    raise exception 'La hora está fuera del horario de citas.';
  end if;

  if (extract(epoch from (p_hora - v_cfg.hora_apertura))::integer % (coalesce(v_cfg.intervalo_min, 30) * 60)) <> 0 then
    raise exception 'Selecciona una de las horas disponibles.';
  end if;

  if public.hora_bloqueada_cita(p_fecha, p_hora, v_cfg.duracion_min) then
    raise exception 'Esa hora está bloqueada en la agenda. Elige otra franja.';
  end if;

  select * into v_veh
  from public.vehiculo
  where id_vehiculo = p_id_vehiculo;

  if not found then
    raise exception 'El vehículo no existe.';
  end if;

  if lower(coalesce(v_veh.estado, '')) in ('vendido', 'reservado')
     or coalesce(v_veh.reservado, false) = true then
    raise exception 'Este vehículo ya no admite solicitudes de visita.';
  end if;

  -- Datos del usuario autenticado, con posibilidad de sobrescribirlos desde el chat.
  select
    coalesce(nullif(u.nombre, ''), au.raw_user_meta_data->>'nombre', split_part(coalesce(u.email, au.email, ''), '@', 1)),
    coalesce(nullif(u.phone, ''), au.raw_user_meta_data->>'phone', ''),
    coalesce(u.email, au.email, '')
  into v_nombre, v_telefono, v_email
  from auth.users au
  left join public.usuario u on u.id_usuario = au.id
  where au.id = v_uid;

  if not found then
    raise exception 'No se pudieron leer los datos de tu cuenta.';
  end if;

  v_nombre := trim(coalesce(nullif(trim(p_nombre), ''), v_nombre, ''));

  if length(v_nombre) < 2 then
    raise exception 'Introduce el nombre de la persona que asistirá.';
  end if;

  v_telefono := regexp_replace(
    coalesce(nullif(trim(p_telefono), ''), v_telefono, ''),
    '\D',
    '',
    'g'
  );

  -- Acepta 9 dígitos o el prefijo 34 y guarda siempre 9 dígitos.
  if length(v_telefono) = 11 and left(v_telefono, 2) = '34' then
    v_telefono := right(v_telefono, 9);
  end if;

  if length(v_telefono) <> 9 then
    raise exception 'Introduce un teléfono de contacto de 9 dígitos.';
  end if;

  -- Bloqueo por día: evita dobles reservas simultáneas en franjas solapadas.
  perform pg_advisory_xact_lock(
    hashtext('citas:' || p_fecha::text)
  );

  select count(*) into v_ocupadas
  from public.solicitudes_revision s
  where s.tipo = 'visita'
    and s.estado in ('PENDIENTE', 'CONFIRMADA')
    and s.fecha_visita = p_fecha
    and s.hora_visita::interval < v_hora_fin::interval
    and s.hora_visita::interval + make_interval(mins => coalesce(s.duracion_min, v_cfg.duracion_min)) > p_hora::interval;

  if v_ocupadas >= v_cfg.capacidad then
    raise exception 'Esa hora se acaba de ocupar. Elige otra franja.';
  end if;

  v_marca_modelo := trim(coalesce(v_veh.marca, '') || ' ' || coalesce(v_veh.modelo, ''));
  if v_marca_modelo = '' then
    v_marca_modelo := 'Vehículo';
  end if;

  insert into public.solicitudes_revision (
    id_vehiculo,
    id_usuario,
    marca_modelo,
    marca,
    modelo,
    nombre_asistente,
    telefono,
    fecha_visita,
    hora_visita,
    estado,
    tipo,
    duracion_min,
    google_sync_estado
  )
  values (
    p_id_vehiculo,
    v_uid,
    v_marca_modelo,
    v_veh.marca,
    v_veh.modelo,
    v_nombre,
    v_telefono,
    p_fecha,
    p_hora,
    'CONFIRMADA',
    'visita',
    v_cfg.duracion_min,
    'PENDIENTE'
  )
  returning id into v_id;

  return jsonb_build_object(
    'id',           v_id,
    'fecha',        p_fecha,
    'hora',         to_char(p_hora, 'HH24:MI'),
    'duracion_min', v_cfg.duracion_min,
    'marca_modelo', v_marca_modelo,
    'nombre',       v_nombre,
    'telefono',     v_telefono,
    'email',        v_email
  );
end;
$$;

revoke all on function public.crear_cita_chatbot(text, date, time, text, text) from public, anon;
grant execute on function public.crear_cita_chatbot(text, date, time, text, text) to authenticated;

-- ------------------------------------------------------------
-- 8. Administración: configuración, bloqueos y citas
-- ------------------------------------------------------------
create or replace function public.guardar_configuracion_citas(
  p_dias_semana       integer[],
  p_hora_apertura     time,
  p_hora_cierre       time,
  p_duracion_min      integer,
  p_capacidad         integer,
  p_dias_anticipacion integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.es_admin() then
    raise exception 'No autorizado.';
  end if;

  if p_dias_semana is null
     or array_length(p_dias_semana, 1) is null
     or array_length(p_dias_semana, 1) < 1
     or exists (select 1 from unnest(p_dias_semana) d where d < 1 or d > 7) then
    raise exception 'Selecciona al menos un día válido.';
  end if;

  if p_hora_apertura is null
     or p_hora_cierre is null
     or p_hora_apertura < time '09:00'
     or p_hora_cierre > time '21:00'
     or p_hora_apertura >= p_hora_cierre then
    raise exception 'El horario debe estar entre las 09:00 y las 21:00.';
  end if;

  if p_duracion_min is null
     or p_duracion_min < 15
     or p_duracion_min > 240
     or extract(epoch from (p_hora_cierre - p_hora_apertura)) < p_duracion_min * 60 then
    raise exception 'La duración no cabe en el horario elegido.';
  end if;

  if p_capacidad is null or p_capacidad < 1 or p_capacidad > 10 then
    raise exception 'La capacidad debe estar entre 1 y 10.';
  end if;

  if p_dias_anticipacion is null or p_dias_anticipacion < 1 or p_dias_anticipacion > 365 then
    raise exception 'La antelación debe estar entre 1 y 365 días.';
  end if;

  update public.configuracion_citas
     set dias_semana       = p_dias_semana::smallint[],
         hora_apertura     = p_hora_apertura,
         hora_cierre       = p_hora_cierre,
         duracion_min      = p_duracion_min,
         capacidad         = p_capacidad,
         dias_anticipacion = p_dias_anticipacion,
         actualizado_en    = now()
   where id = 1;

  if not found then
    raise exception 'No se encontró la configuración de citas.';
  end if;
end;
$$;

revoke all on function public.guardar_configuracion_citas(integer[], time, time, integer, integer, integer) from public, anon;
grant execute on function public.guardar_configuracion_citas(integer[], time, time, integer, integer, integer) to authenticated;

create or replace function public.bloquear_dia_cita(p_fecha date, p_motivo text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.es_admin() then
    raise exception 'No autorizado.';
  end if;

  if p_fecha is null then
    raise exception 'Selecciona una fecha.';
  end if;

  insert into public.dias_bloqueados_citas (fecha, motivo)
  values (p_fecha, nullif(trim(p_motivo), ''))
  on conflict (fecha) do update
    set motivo = excluded.motivo;
end;
$$;

revoke all on function public.bloquear_dia_cita(date, text) from public, anon;
grant execute on function public.bloquear_dia_cita(date, text) to authenticated;

create or replace function public.desbloquear_dia_cita(p_fecha date)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.es_admin() then
    raise exception 'No autorizado.';
  end if;

  delete from public.dias_bloqueados_citas where fecha = p_fecha;
end;
$$;

revoke all on function public.desbloquear_dia_cita(date) from public, anon;
grant execute on function public.desbloquear_dia_cita(date) to authenticated;

-- Devuelve los días completos y las franjas bloqueadas de un rango de fechas.
create or replace function public.obtener_bloqueos_citas(
  p_desde date,
  p_hasta date
)
returns table (
  tipo        text,
  id          bigint,
  fecha       date,
  hora_inicio time,
  hora_fin    time,
  motivo      text
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.es_admin() then
    raise exception 'No autorizado.';
  end if;

  if p_desde is null or p_hasta is null or p_hasta < p_desde then
    raise exception 'Rango de fechas no válido.';
  end if;

  return query
  select *
  from (
    select 'dia'::text as tipo,
           null::bigint as id,
           d.fecha,
           null::time as hora_inicio,
           null::time as hora_fin,
           d.motivo
    from public.dias_bloqueados_citas d
    where d.fecha between p_desde and p_hasta
    union all
    select 'franja'::text as tipo,
           f.id,
           f.fecha,
           f.hora_inicio,
           f.hora_fin,
           f.motivo
    from public.franjas_bloqueadas_citas f
    where f.fecha between p_desde and p_hasta
  ) b
  order by b.fecha, b.tipo, b.hora_inicio nulls first;
end;
$$;

revoke all on function public.obtener_bloqueos_citas(date, date) from public, anon;
grant execute on function public.obtener_bloqueos_citas(date, date) to authenticated;

create or replace function public.bloquear_franja_cita(
  p_fecha       date,
  p_hora_inicio time,
  p_hora_fin    time,
  p_motivo      text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.es_admin() then
    raise exception 'No autorizado.';
  end if;

  if p_fecha is null or p_hora_inicio is null or p_hora_fin is null then
    raise exception 'Selecciona la fecha y la franja horaria.';
  end if;

  if p_hora_inicio < time '09:00'
     or p_hora_fin > time '21:00'
     or p_hora_inicio >= p_hora_fin then
    raise exception 'La franja debe estar entre las 09:00 y las 21:00 y terminar después de empezar.';
  end if;

  if exists (select 1 from public.dias_bloqueados_citas where fecha = p_fecha) then
    raise exception 'Ese día completo ya está bloqueado. Desbloquéalo antes de añadir franjas.';
  end if;

  perform pg_advisory_xact_lock(hashtext('bloqueo:' || p_fecha::text));

  if exists (
    select 1
    from public.franjas_bloqueadas_citas f
    where f.fecha = p_fecha
      and f.hora_inicio < p_hora_fin
      and f.hora_fin > p_hora_inicio
  ) then
    raise exception 'Ya hay una franja bloqueada que coincide con ese horario.';
  end if;

  insert into public.franjas_bloqueadas_citas (fecha, hora_inicio, hora_fin, motivo)
  values (p_fecha, p_hora_inicio, p_hora_fin, nullif(trim(coalesce(p_motivo, '')), ''));
end;
$$;

revoke all on function public.bloquear_franja_cita(date, time, time, text) from public, anon;
grant execute on function public.bloquear_franja_cita(date, time, time, text) to authenticated;

create or replace function public.desbloquear_franja_cita(p_id bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.es_admin() then
    raise exception 'No autorizado.';
  end if;

  delete from public.franjas_bloqueadas_citas where id = p_id;

  if not found then
    raise exception 'No se encontró la franja bloqueada.';
  end if;
end;
$$;

revoke all on function public.desbloquear_franja_cita(bigint) from public, anon;
grant execute on function public.desbloquear_franja_cita(bigint) to authenticated;

create or replace function public.confirmar_solicitud_visita(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg public.configuracion_citas%rowtype;
  v_sol public.solicitudes_revision%rowtype;
  v_fin time;
begin
  if not public.es_admin() then
    raise exception 'No autorizado.';
  end if;

  select * into v_sol
  from public.solicitudes_revision
  where id = p_id
    and tipo = 'visita'
    and estado = 'PENDIENTE'
  for update;

  if not found then
    raise exception 'No se encontró una solicitud pendiente con ese identificador.';
  end if;

  if v_sol.fecha_visita is null or v_sol.hora_visita is null then
    raise exception 'La solicitud no tiene fecha y hora para confirmar.';
  end if;

  if v_sol.fecha_visita < (now() at time zone 'Europe/Madrid')::date then
    raise exception 'La fecha de la solicitud ya ha pasado.';
  end if;

  select * into v_cfg
  from public.configuracion_citas
  where id = 1;

  if not found then
    raise exception 'La agenda de citas todavía no está configurada.';
  end if;

  if not (extract(isodow from v_sol.fecha_visita)::smallint = any(v_cfg.dias_semana)) then
    raise exception 'Ese día no hay citas según el horario configurado.';
  end if;

  if exists (select 1 from public.dias_bloqueados_citas where fecha = v_sol.fecha_visita) then
    raise exception 'Ese día está bloqueado en la agenda.';
  end if;

  v_fin := v_sol.hora_visita + make_interval(mins => v_cfg.duracion_min);

  if v_sol.hora_visita < time '09:00'
     or v_sol.hora_visita >= time '21:00'
     or v_fin > time '21:00'
     or v_fin <= v_sol.hora_visita
     or v_sol.hora_visita < v_cfg.hora_apertura
     or v_fin > v_cfg.hora_cierre then
    raise exception 'La hora solicitada está fuera del horario de citas.';
  end if;

  if public.hora_bloqueada_cita(v_sol.fecha_visita, v_sol.hora_visita, v_cfg.duracion_min) then
    raise exception 'Esa hora está bloqueada en la agenda.';
  end if;

  update public.solicitudes_revision
     set estado             = 'CONFIRMADA',
         duracion_min       = v_cfg.duracion_min,
         google_sync_estado = 'PENDIENTE',
         google_sync_error  = null
   where id = p_id;
end;
$$;

revoke all on function public.confirmar_solicitud_visita(uuid) from public, anon;
grant execute on function public.confirmar_solicitud_visita(uuid) to authenticated;

create or replace function public.cancelar_cita(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.es_admin() then
    raise exception 'No autorizado.';
  end if;

  update public.solicitudes_revision
     set estado             = 'CANCELADA',
         google_sync_estado = case
           when estado = 'CONFIRMADA'
             or google_event_id is not null
             or google_sync_estado in ('PENDIENTE', 'SINCRONIZANDO')
           then 'PENDIENTE'
           else 'NO_APLICA'
         end,
         google_sync_error  = null
   where id = p_id
     and tipo = 'visita'
     and estado in ('PENDIENTE', 'CONFIRMADA');

  if not found then
    raise exception 'No se encontró una cita activa con ese identificador.';
  end if;
end;
$$;

revoke all on function public.cancelar_cita(uuid) from public, anon;
grant execute on function public.cancelar_cita(uuid) to authenticated;

create or replace function public.reintentar_sincronizacion_cita(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.es_admin() then
    raise exception 'No autorizado.';
  end if;

  update public.solicitudes_revision
     set google_sync_estado = 'PENDIENTE',
         google_sync_error  = null
   where id = p_id
     and tipo = 'visita'
     and estado in ('CONFIRMADA', 'CANCELADA')
     and (
       google_sync_estado in ('ERROR', 'PENDIENTE')
       or (
         google_sync_estado = 'SINCRONIZANDO'
         and (google_sync_at is null or google_sync_at < now() - interval '2 minutes')
       )
     );

  if not found then
    raise exception 'No hay una sincronización pendiente o con error que reintentar.';
  end if;
end;
$$;

revoke all on function public.reintentar_sincronizacion_cita(uuid) from public, anon;
grant execute on function public.reintentar_sincronizacion_cita(uuid) to authenticated;

commit;

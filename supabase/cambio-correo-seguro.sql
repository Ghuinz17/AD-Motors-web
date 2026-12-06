-- ============================================================
--  Cambio de correo con confirmación en el correo ACTUAL (antiguo)
--  AD Motor´s
--
--  Ejecuta este script completo en el SQL Editor de Supabase.
--  Es idempotente: puedes volver a ejecutarlo sin perder datos.
--
--  Cómo funciona:
--   1. El usuario pide el cambio desde Mi cuenta.
--   2. Se guarda la solicitud y se le envía un enlace (Magic Link)
--      a su correo ACTUAL, no al nuevo.
--   3. Al pulsar el botón, confirm.html llama a confirmar_cambio_correo().
--      Esa función comprueba que la sesión se creó con un enlace de correo
--      después de la solicitud y aplica el cambio en auth.users,
--      auth.identities y public.usuario.
--
--  Seguridad:
--   - Nadie puede leer ni escribir la tabla de solicitudes directamente.
--   - Solo se aplica el cambio si la sesión actual se creó con un enlace
--     enviado por correo (claim amr = otp/magiclink) DESPUÉS de crear la
--     solicitud. Una sesión robada con contraseña no basta.
--   - El enlace caduca a la hora y solo se puede usar una vez.
-- ============================================================

-- 1) Tabla de solicitudes pendientes -------------------------
create table if not exists public.solicitudes_cambio_correo (
  id          uuid primary key default gen_random_uuid(),
  id_usuario  uuid not null references auth.users(id) on delete cascade,
  correo_nuevo text not null,
  creada_en   timestamptz not null default now(),
  expira_en   timestamptz not null default now() + interval '1 hour',
  usado_en    timestamptz,
  constraint solicitudes_cambio_correo_usuario_key unique (id_usuario)
);

alter table public.solicitudes_cambio_correo enable row level security;

-- Sin acceso directo: solo las funciones SECURITY DEFINER de abajo.
revoke all on table public.solicitudes_cambio_correo from anon, authenticated;

-- 2) Crear / renovar la solicitud ----------------------------
create or replace function public.solicitar_cambio_correo(p_correo_nuevo text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_correo text := lower(trim(coalesce(p_correo_nuevo, '')));
  v_id     uuid;
begin
  if v_uid is null then
    raise exception 'Debes iniciar sesión para cambiar el correo.'
      using errcode = '28000';
  end if;

  if v_correo = '' or v_correo !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'El correo no tiene un formato válido.'
      using errcode = '22023';
  end if;

  if exists (
    select 1
      from auth.users
     where lower(email) = v_correo
       and id <> v_uid
  ) or exists (
    select 1
      from public.usuario
     where lower(email) = v_correo
       and id_usuario <> v_uid
  ) then
    raise exception 'Ese correo ya está registrado en otra cuenta.'
      using errcode = '23505';
  end if;

  insert into public.solicitudes_cambio_correo
    (id_usuario, correo_nuevo, creada_en, expira_en, usado_en)
  values
    (v_uid, v_correo, now(), now() + interval '1 hour', null)
  on conflict (id_usuario) do update
    set correo_nuevo = excluded.correo_nuevo,
        creada_en    = excluded.creada_en,
        expira_en    = excluded.expira_en,
        usado_en     = null
  returning id into v_id;

  return v_id;
end;
$$;

revoke all on function public.solicitar_cambio_correo(text) from public, anon;
grant execute on function public.solicitar_cambio_correo(text) to authenticated;

-- 3) Aplicar el cambio ---------------------------------------
create or replace function public.confirmar_cambio_correo(p_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_correo text;
  v_creada timestamptz;
  v_expira timestamptz;
  v_usado  timestamptz;
  v_amr    jsonb := auth.jwt() -> 'amr';
  v_item   jsonb;
  v_otp    boolean := false;
begin
  if v_uid is null then
    raise exception 'Abre el enlace que hemos enviado a tu correo actual para confirmar el cambio.'
      using errcode = '28000';
  end if;

  select correo_nuevo, creada_en, expira_en, usado_en
    into v_correo, v_creada, v_expira, v_usado
    from public.solicitudes_cambio_correo
   where id = p_id
     and id_usuario = v_uid;

  if v_correo is null then
    raise exception 'No hemos encontrado esta solicitud de cambio. Solicítala de nuevo desde Mi cuenta.'
      using errcode = 'P0002';
  end if;

  if v_usado is not null then
    raise exception 'Este enlace ya se ha utilizado. Si no ves el cambio, solicítalo de nuevo.'
      using errcode = 'P0001';
  end if;

  if now() > v_expira then
    raise exception 'El enlace ha caducado. Solicita el cambio de nuevo desde Mi cuenta.'
      using errcode = 'P0001';
  end if;

  -- La sesión debe venir de un enlace enviado por correo (OTP/Magic Link)
  -- creado después de la solicitud. Así una sesión robada con contraseña
  -- no puede aplicar el cambio sin acceso al correo actual.
  if v_amr is null or jsonb_typeof(v_amr) <> 'array' then
    raise exception 'Abre el enlace que hemos enviado a tu correo actual para confirmar el cambio.'
      using errcode = '28000';
  end if;

  for v_item in select value from jsonb_array_elements(v_amr) loop
    if (v_item ->> 'method') in ('otp', 'magiclink')
       and coalesce((v_item ->> 'timestamp')::bigint, 0)
           >= extract(epoch from v_creada)::bigint then
      v_otp := true;
      exit;
    end if;
  end loop;

  if not v_otp then
    raise exception 'Abre el enlace que hemos enviado a tu correo actual para confirmar el cambio.'
      using errcode = '28000';
  end if;

  if exists (
    select 1
      from auth.users
     where lower(email) = lower(v_correo)
       and id <> v_uid
  ) or exists (
    select 1
      from public.usuario
     where lower(email) = lower(v_correo)
       and id_usuario <> v_uid
  ) then
    raise exception 'Ese correo ya está registrado en otra cuenta.'
      using errcode = '23505';
  end if;

  -- Aplicar el cambio igual que hace Supabase internamente.
  update auth.users
     set email                     = v_correo,
         email_change              = '',
         email_change_token_current = '',
         email_change_token_new    = '',
         email_change_confirm_status = 0,
         email_change_sent_at      = null,
         email_confirmed_at        = coalesce(email_confirmed_at, now()),
         raw_user_meta_data        = coalesce(raw_user_meta_data, '{}'::jsonb)
                                     - 'cambio_correo_pendiente',
         updated_at                = now()
   where id = v_uid;

  update auth.identities
     set identity_data = jsonb_set(
           jsonb_set(
             coalesce(identity_data, '{}'::jsonb),
             '{email}',
             to_jsonb(v_correo),
             true
           ),
           '{email_verified}',
           'true'::jsonb,
           true
         ),
         updated_at = now()
   where user_id = v_uid
     and provider = 'email';

  -- Si la cuenta no tenía identidad de email, la creamos igual que GoTrue.
  if not found then
    insert into auth.identities
      (id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values
      (v_uid::text, v_uid,
       jsonb_build_object(
         'sub', v_uid::text,
         'email', v_correo,
         'email_verified', true
       ),
       'email', now(), now(), now())
    on conflict do nothing;
  end if;

  -- Invalida otros enlaces de un solo uso pendientes.
  delete from auth.one_time_tokens where user_id = v_uid;

  -- Mantener sincronizada la ficha pública.
  update public.usuario
     set email = v_correo
   where id_usuario = v_uid;

  update public.solicitudes_cambio_correo
     set usado_en = now()
   where id = p_id;

  return v_correo;
end;
$$;

revoke all on function public.confirmar_cambio_correo(uuid) from public, anon;
grant execute on function public.confirmar_cambio_correo(uuid) to authenticated;

-- 4) Comprobación rápida -------------------------------------
-- Debe devolver las dos funciones creadas.
select proname, prosecdef
  from pg_proc
 where proname in ('solicitar_cambio_correo', 'confirmar_cambio_correo')
 order by proname;

-- Cuentas: entrar solo con invitación.
-- Las funciones con privilegios viven en privado; public solo tiene la puerta de entrada.

create function privado.huella(p_codigo text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(p_codigo, 'UTF8')), 'hex')
$$;

create function privado.nueva_invitacion(p_lab uuid, p_rol text) returns text
language plpgsql set search_path = '' as $$
declare
  v_codigo text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  insert into public.invitaciones (lab_id, rol, codigo_hash, vence_en)
  values (p_lab, p_rol, privado.huella(v_codigo), now() + interval '7 days');
  return v_codigo;
end $$;

-- Solo para el administrador, desde el panel. Devuelve el código del primer dueño.
create function privado.crear_laboratorio(p_nombre text, p_ciudad text default '', out lab_id uuid, out codigo text)
language plpgsql set search_path = '' as $$
begin
  insert into public.laboratorios (nombre, ciudad) values (p_nombre, p_ciudad) returning id into lab_id;
  codigo := privado.nueva_invitacion(lab_id, 'dueno');
end $$;

create function privado.crear_invitacion(p_lab uuid, p_rol text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if p_lab is null or p_lab not in (select privado.labs_dueno()) then
    raise exception 'Solo el dueño puede invitar.' using errcode = '42501';
  end if;
  return privado.nueva_invitacion(p_lab, p_rol);
end $$;

create function privado.anular_invitacion(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.invitaciones set vence_en = now()
  where id = p_id and usada_en is null and vence_en > now() and lab_id in (select privado.labs_dueno());
  if not found then raise exception 'Esa invitación ya no está pendiente.' using errcode = 'P0002'; end if;
end $$;

create function privado.aceptar_invitacion(p_codigo text, p_nombre text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_yo uuid := auth.uid();
  v_inv public.invitaciones;
begin
  if v_yo is null then raise exception 'Primero inicia sesión.' using errcode = '42501'; end if;
  -- El bloqueo impide que dos personas usen el mismo código a la vez.
  select i.* into v_inv from public.invitaciones i join public.laboratorios l on l.id = i.lab_id
  where i.codigo_hash = privado.huella(p_codigo) and i.usada_en is null and i.vence_en > now() and l.estado <> 'cerrado'
  for update of i;
  if not found then
    raise exception 'La invitación no es válida o ya venció. Pide una nueva.' using errcode = 'P0002';
  end if;
  insert into public.miembros as m (lab_id, persona_id, nombre, rol) values (v_inv.lab_id, v_yo, btrim(p_nombre), v_inv.rol)
  on conflict (lab_id, persona_id) do update set activo = true, rol = excluded.rol, nombre = excluded.nombre where not m.activo;
  if not found then raise exception 'Ya perteneces a este laboratorio.' using errcode = '23505'; end if;
  update public.invitaciones set usada_por = v_yo, usada_en = now() where id = v_inv.id;
  return v_inv.lab_id;
end $$;

-- Lo único que ve un dueño sin doble factor: a qué laboratorio pertenece y que le falta activarlo.
create function privado.mis_laboratorios() returns table (lab_id uuid, laboratorio text, estado text, nombre text, rol text, falta_doble_factor boolean)
language sql stable security definer set search_path = '' as $$
  select l.id, l.nombre, l.estado, m.nombre, m.rol, m.rol = 'dueno' and not privado.con_doble_factor()
  from public.miembros m join public.laboratorios l on l.id = m.lab_id
  where m.persona_id = (select auth.uid()) and m.activo
  order by l.nombre
$$;

-- Supabase la llama antes de crear una cuenta (hook «before user created»).
create function privado.solo_con_invitacion(event jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when exists (
    select 1 from public.invitaciones i join public.laboratorios l on l.id = i.lab_id
    where i.codigo_hash = event -> 'user' -> 'user_metadata' ->> 'invitacion' and i.usada_en is null and i.vence_en > now() and l.estado <> 'cerrado'
  ) then '{}'::jsonb
  else '{"error": {"http_code": 403, "message": "Para crear una cuenta necesitas una invitación vigente."}}'::jsonb end
$$;

create function public.crear_invitacion(p_lab uuid, p_rol text) returns text
language sql set search_path = '' as $$ select privado.crear_invitacion(p_lab, p_rol) $$;
create function public.anular_invitacion(p_id uuid) returns void
language sql set search_path = '' as $$ select privado.anular_invitacion(p_id) $$;
create function public.aceptar_invitacion(p_codigo text, p_nombre text) returns uuid
language sql set search_path = '' as $$ select privado.aceptar_invitacion(p_codigo, p_nombre) $$;
create function public.mis_laboratorios() returns table (lab_id uuid, laboratorio text, estado text, nombre text, rol text, falta_doble_factor boolean)
language sql stable set search_path = '' as $$ select * from privado.mis_laboratorios() $$;

-- Quien sale o deja de ser dueño pudo guardar un código: se anulan todos los pendientes del laboratorio.
create function privado.anular_pendientes() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.invitaciones set vence_en = now() where lab_id = new.lab_id and usada_en is null and vence_en > now();
  return null;
end $$;
create trigger anular_pendientes after update on public.miembros for each row
  when (old.activo and (not new.activo or (old.rol = 'dueno' and new.rol <> 'dueno')))
  execute function privado.anular_pendientes();

revoke all on all functions in schema public, privado from public, anon, authenticated;
grant execute on function privado.labs_lectura(), privado.labs_escritura(), privado.labs_dueno(),
  privado.crear_invitacion(uuid, text), privado.anular_invitacion(uuid), privado.aceptar_invitacion(text, text), privado.mis_laboratorios(),
  public.crear_invitacion(uuid, text), public.anular_invitacion(uuid), public.aceptar_invitacion(text, text), public.mis_laboratorios()
  to authenticated;
grant usage on schema privado to supabase_auth_admin;
grant execute on function privado.solo_con_invitacion(jsonb) to supabase_auth_admin;

-- Base del piloto: tablas, permisos y registro de cambios.
-- Regla: toda tabla de un laboratorio lleva lab_id, y toda relación entre ellas lo incluye.

-- Supabase da permisos amplios a las tablas nuevas de public. Se quitan antes de crear nada; cada permiso se da a mano.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from anon, authenticated;
alter default privileges revoke execute on functions from public;

create schema privado; -- no se expone en la API
revoke all on schema privado from public;
grant usage on schema privado to authenticated;

-- ---------- Laboratorio y personas ----------
create table public.laboratorios (
  id uuid primary key default gen_random_uuid(),
  nombre text not null check (btrim(nombre) <> '' and length(nombre) <= 120),
  ciudad text not null default '' check (length(ciudad) <= 120),
  estado text not null default 'piloto' check (estado in ('piloto', 'activo', 'cerrado')),
  creado_en timestamptz not null default now()
);

create table public.miembros (
  lab_id uuid not null references public.laboratorios (id),
  persona_id uuid not null references auth.users (id),
  nombre text not null check (btrim(nombre) <> '' and length(nombre) <= 120),
  rol text not null check (rol in ('dueno', 'ayudante')),
  activo boolean not null default true,
  creado_en timestamptz not null default now(),
  primary key (lab_id, persona_id)
);
create index on public.miembros (persona_id);

create table public.invitaciones (
  id uuid primary key default gen_random_uuid(),
  lab_id uuid not null references public.laboratorios (id),
  rol text not null check (rol in ('dueno', 'ayudante')),
  codigo_hash text not null unique, -- nunca el código: solo su huella
  vence_en timestamptz not null,
  usada_por uuid references auth.users (id),
  usada_en timestamptz,
  creado_en timestamptz not null default now(),
  check ((usada_por is null) = (usada_en is null))
);
create index on public.invitaciones (lab_id);

-- ---------- Control interno ----------
create table public.analitos (
  id uuid primary key default gen_random_uuid(),
  lab_id uuid not null references public.laboratorios (id),
  nombre text not null check (btrim(nombre) <> '' and length(nombre) <= 120),
  unidad text not null default '' check (length(unidad) <= 40),
  equipo text not null default '' check (length(equipo) <= 120),
  dias smallint[] not null default '{1,2,3,4,5,6,7}' check (dias <@ '{1,2,3,4,5,6,7}'::smallint[]), -- 1 = lunes
  activo boolean not null default true,
  unique (lab_id, id),
  unique (lab_id, nombre, equipo)
);

create table public.lotes (
  id uuid primary key default gen_random_uuid(),
  lab_id uuid not null,
  analito_id uuid not null,
  nivel smallint not null check (nivel between 1 and 9),
  numero text not null check (btrim(numero) <> '' and length(numero) <= 60),
  vence date,
  activo boolean not null default true,
  foreign key (lab_id, analito_id) references public.analitos (lab_id, id),
  unique (lab_id, id),
  unique (lab_id, analito_id, id),
  unique (lab_id, analito_id, nivel, numero)
);

-- Los límites no se editan: aprobar otros es agregar una fila. Así cada lectura conserva los suyos.
create table public.limites (
  id uuid primary key default gen_random_uuid(),
  lab_id uuid not null,
  lote_id uuid not null,
  media numeric not null check (media > '-Infinity' and media < 'Infinity'), -- también descarta NaN
  de numeric not null check (de > 0 and de < 'Infinity'),
  fuente text not null check (fuente in ('laboratorio', 'historial', 'propuesta')),
  n_lecturas integer check (n_lecturas >= 20),
  desde date not null,
  aprobado_por uuid not null default auth.uid(),
  aprobado_en timestamptz not null default now(),
  check (fuente = 'laboratorio' or n_lecturas is not null),
  foreign key (lab_id, lote_id) references public.lotes (lab_id, id),
  foreign key (lab_id, aprobado_por) references public.miembros (lab_id, persona_id),
  unique (lab_id, lote_id, id)
);

create table public.cargas (
  id uuid primary key default gen_random_uuid(),
  lab_id uuid not null,
  archivo text not null check (length(archivo) <= 255),
  n_lecturas integer not null default 0 check (n_lecturas >= 0),
  n_valores integer not null default 0 check (n_valores >= 0),
  persona_id uuid not null default auth.uid(),
  registrada_en timestamptz not null default now(),
  foreign key (lab_id, persona_id) references public.miembros (lab_id, persona_id),
  unique (lab_id, id)
);

create table public.corridas (
  id uuid primary key default gen_random_uuid(),
  lab_id uuid not null,
  analito_id uuid not null,
  fecha date not null,
  numero smallint not null default 1 check (numero >= 1),
  foreign key (lab_id, analito_id) references public.analitos (lab_id, id),
  unique (lab_id, analito_id, id),
  unique (lab_id, analito_id, fecha, numero)
);

create table public.lecturas (
  id uuid primary key default gen_random_uuid(),
  lab_id uuid not null,
  analito_id uuid not null, -- repetido a propósito: obliga a que corrida y lote sean del mismo analito
  corrida_id uuid not null,
  lote_id uuid not null,
  carga_id uuid,
  valor numeric not null check (valor > '-Infinity' and valor < 'Infinity'),
  limites_id uuid,
  resultado text check (resultado in ('bien', 'alerta', 'fuera', 'sin_limites')), -- null = sin evaluar (etapa 3)
  reglas text[] not null default '{}',
  excluida boolean not null default false,
  motivo_exclusion text,
  persona_id uuid not null default auth.uid(),
  registrada_en timestamptz not null default now(),
  check (not excluida or btrim(coalesce(motivo_exclusion, '')) <> ''),
  foreign key (lab_id, analito_id, corrida_id) references public.corridas (lab_id, analito_id, id),
  foreign key (lab_id, analito_id, lote_id) references public.lotes (lab_id, analito_id, id),
  foreign key (lab_id, lote_id, limites_id) references public.limites (lab_id, lote_id, id),
  foreign key (lab_id, carga_id) references public.cargas (lab_id, id),
  foreign key (lab_id, persona_id) references public.miembros (lab_id, persona_id),
  unique (lab_id, id),
  unique (corrida_id, lote_id)
);
create index on public.lecturas (lab_id, lote_id);
create index on public.lecturas (lab_id, carga_id);

create table public.acciones (
  id uuid primary key default gen_random_uuid(),
  lab_id uuid not null,
  causa text not null check (btrim(causa) <> '' and length(causa) <= 2000),
  accion text not null check (btrim(accion) <> '' and length(accion) <= 2000),
  por_revisar boolean not null default false,
  persona_id uuid not null default auth.uid(),
  registrada_en timestamptz not null default now(),
  foreign key (lab_id, persona_id) references public.miembros (lab_id, persona_id),
  unique (lab_id, id)
);

create table public.acciones_lecturas (
  lab_id uuid not null,
  accion_id uuid not null,
  lectura_id uuid not null,
  primary key (lab_id, accion_id, lectura_id),
  foreign key (lab_id, accion_id) references public.acciones (lab_id, id),
  foreign key (lab_id, lectura_id) references public.lecturas (lab_id, id)
);
create index on public.acciones_lecturas (lab_id, lectura_id);

create table public.no_realizados (
  lab_id uuid not null,
  analito_id uuid not null,
  fecha date not null,
  persona_id uuid not null default auth.uid(),
  registrado_en timestamptz not null default now(),
  primary key (lab_id, analito_id, fecha),
  foreign key (lab_id, analito_id) references public.analitos (lab_id, id),
  foreign key (lab_id, persona_id) references public.miembros (lab_id, persona_id)
);

-- ---------- Indicadores ----------
create table public.indicadores (
  id uuid primary key default gen_random_uuid(),
  lab_id uuid not null references public.laboratorios (id),
  nombre text not null check (btrim(nombre) <> '' and length(nombre) <= 200),
  fase text not null check (fase in ('preanalitica', 'analitica', 'postanalitica')),
  numerador text not null default '' check (length(numerador) <= 200),
  denominador text not null default '' check (length(denominador) <= 200),
  meta numeric check (meta > '-Infinity' and meta < 'Infinity'),
  mejor text not null check (mejor in ('sube', 'baja')),
  activo boolean not null default true,
  unique (lab_id, id),
  unique (lab_id, nombre)
);

create table public.valores_indicador (
  id uuid primary key default gen_random_uuid(),
  lab_id uuid not null,
  indicador_id uuid not null,
  mes date not null check (extract(day from mes) = 1),
  numerador numeric check (numerador >= 0 and numerador < 'Infinity'),
  denominador numeric check (denominador > 0 and denominador < 'Infinity'),
  valor numeric check (valor > '-Infinity' and valor < 'Infinity'), -- solo si el Excel trae el resultado sin sus conteos
  carga_id uuid,
  persona_id uuid not null default auth.uid(),
  registrado_en timestamptz not null default now(),
  check ((numerador is null) = (denominador is null) and (numerador is null) <> (valor is null)),
  foreign key (lab_id, indicador_id) references public.indicadores (lab_id, id),
  foreign key (lab_id, carga_id) references public.cargas (lab_id, id),
  foreign key (lab_id, persona_id) references public.miembros (lab_id, persona_id),
  unique (lab_id, indicador_id, mes)
);
create index on public.valores_indicador (lab_id, carga_id);

-- ---------- Reportes y registro de cambios ----------
create table public.reportes (
  id uuid primary key default gen_random_uuid(),
  lab_id uuid not null,
  pantalla text not null default '' check (length(pantalla) <= 200),
  mensaje text not null check (btrim(mensaje) <> '' and length(mensaje) <= 4000),
  persona_id uuid not null default auth.uid(),
  registrado_en timestamptz not null default now(),
  foreign key (lab_id, persona_id) references public.miembros (lab_id, persona_id)
);
create index on public.reportes (lab_id);

create table public.cambios (
  id bigint generated always as identity primary key,
  lab_id uuid not null references public.laboratorios (id),
  tabla text not null,
  operacion text not null check (operacion in ('INSERT', 'UPDATE', 'DELETE')),
  antes jsonb,
  despues jsonb,
  motivo text,
  persona_id uuid, -- null = lo hizo el administrador o el sistema
  registrado_en timestamptz not null default now()
);
create index on public.cambios (lab_id, registrado_en);

create function privado.anotar_cambio() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_antes jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - 'codigo_hash' end;
  v_despues jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - 'codigo_hash' end;
  v_fila jsonb := coalesce(v_despues, v_antes);
begin
  if tg_op = 'UPDATE' and v_antes = v_despues then return null; end if;
  insert into public.cambios (lab_id, tabla, operacion, antes, despues, motivo, persona_id)
  values (
    (case when tg_table_name = 'laboratorios' then v_fila ->> 'id' else v_fila ->> 'lab_id' end)::uuid,
    tg_table_name, tg_op, v_antes, v_despues, nullif(current_setting('app.motivo', true), ''), auth.uid()
  );
  return null;
end $$;

create function privado.impedir() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'El registro de cambios no se modifica ni se borra.' using errcode = '42501';
end $$;
create trigger solo_agregar before update or delete or truncate on public.cambios
  for each statement execute function privado.impedir();

-- Un laboratorio nunca queda sin dueño activo. El bloqueo evita que dos dueños se quiten el rol a la vez.
create function privado.cuidar_ultimo_dueno() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.rol = 'dueno' and old.activo and (tg_op = 'DELETE' or new.rol <> 'dueno' or not new.activo) then
    perform 1 from public.laboratorios where id = old.lab_id for update;
    if not exists (select 1 from public.miembros
                   where lab_id = old.lab_id and persona_id <> old.persona_id and rol = 'dueno' and activo) then
      raise exception 'El laboratorio debe tener al menos un dueño activo.' using errcode = '23514';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger ultimo_dueno before update or delete on public.miembros
  for each row execute function privado.cuidar_ultimo_dueno();

-- ---------- Permisos ----------
-- Laboratorios de la persona que consulta. Son security definer porque leen miembros sin pasar por sus propias reglas.
-- El dueño necesita doble factor (aal2) para ver o cambiar cualquier dato.
create function privado.con_doble_factor() returns boolean
language sql stable set search_path = '' as $$ select coalesce((select auth.jwt()) ->> 'aal', '') = 'aal2' $$;
create function privado.labs_lectura() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select lab_id from public.miembros where persona_id = (select auth.uid()) and activo
    and (rol <> 'dueno' or privado.con_doble_factor())
$$;
create function privado.labs_escritura() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select m.lab_id from public.miembros m join public.laboratorios l on l.id = m.lab_id
  where m.persona_id = (select auth.uid()) and m.activo and l.estado <> 'cerrado'
    and (m.rol <> 'dueno' or privado.con_doble_factor())
$$;
create function privado.labs_dueno() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select m.lab_id from public.miembros m join public.laboratorios l on l.id = m.lab_id
  where m.persona_id = (select auth.uid()) and m.activo and m.rol = 'dueno' and l.estado <> 'cerrado'
    and privado.con_doble_factor()
$$;
revoke all on all functions in schema privado from public, anon, authenticated;
grant execute on function privado.labs_lectura(), privado.labs_escritura(), privado.labs_dueno() to authenticated;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

do $$
declare t text;
begin
  -- Todas: protección por fila, y registro de cambios (salvo el propio registro).
  for t in select tablename from pg_catalog.pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
    if t <> 'cambios' then
      execute format('create trigger anotar after insert or update or delete on public.%I for each row execute function privado.anotar_cambio()', t);
    end if;
    if t not in ('laboratorios', 'invitaciones') then
      execute format('create policy leer on public.%I for select to authenticated using (lab_id in (select privado.labs_lectura()))', t);
      execute format('grant select on public.%I to authenticated', t);
    end if;
  end loop;
  -- Lo que registra cualquier miembro en su trabajo.
  foreach t in array array['cargas', 'corridas', 'lecturas', 'acciones', 'acciones_lecturas', 'no_realizados', 'valores_indicador', 'reportes'] loop
    execute format('create policy agregar on public.%I for insert to authenticated with check (lab_id in (select privado.labs_escritura()))', t);
  end loop;
  -- Lo que configura el dueño.
  foreach t in array array['analitos', 'lotes', 'indicadores', 'limites'] loop
    execute format('create policy agregar on public.%I for insert to authenticated with check (lab_id in (select privado.labs_dueno()))', t);
  end loop;
  foreach t in array array['analitos', 'lotes', 'indicadores', 'miembros'] loop
    execute format('create policy cambiar on public.%I for update to authenticated using (lab_id in (select privado.labs_dueno())) with check (lab_id in (select privado.labs_dueno()))', t);
  end loop;
end $$;

create policy leer on public.laboratorios for select to authenticated using (id in (select privado.labs_lectura()));
create policy cambiar on public.laboratorios for update to authenticated
  using (id in (select privado.labs_dueno())) with check (id in (select privado.labs_dueno()));
create policy leer on public.invitaciones for select to authenticated using (lab_id in (select privado.labs_dueno()));
create policy quitar on public.no_realizados for delete to authenticated using (lab_id in (select privado.labs_escritura()));

-- Permisos por columna: persona, fecha de registro, resultado y lab_id (al editar) no los decide la pantalla.
grant select, update (nombre, ciudad) on public.laboratorios to authenticated;
grant select (id, lab_id, rol, vence_en, usada_por, usada_en, creado_en) on public.invitaciones to authenticated;
grant update (nombre, rol, activo) on public.miembros to authenticated;
grant insert (id, lab_id, nombre, unidad, equipo, dias, activo), update (nombre, unidad, equipo, dias, activo) on public.analitos to authenticated;
grant insert (id, lab_id, analito_id, nivel, numero, vence, activo), update (numero, vence, activo) on public.lotes to authenticated;
grant insert (id, lab_id, lote_id, media, de, fuente, n_lecturas, desde) on public.limites to authenticated;
grant insert (id, lab_id, nombre, fase, numerador, denominador, meta, mejor, activo), update (nombre, fase, numerador, denominador, meta, mejor, activo) on public.indicadores to authenticated;
grant insert (id, lab_id, archivo, n_lecturas, n_valores) on public.cargas to authenticated;
grant insert (id, lab_id, analito_id, fecha, numero) on public.corridas to authenticated;
grant insert (id, lab_id, analito_id, corrida_id, lote_id, carga_id, valor) on public.lecturas to authenticated;
grant insert (id, lab_id, causa, accion) on public.acciones to authenticated;
grant insert (lab_id, accion_id, lectura_id) on public.acciones_lecturas to authenticated;
grant insert (lab_id, analito_id, fecha), delete on public.no_realizados to authenticated;
grant insert (id, lab_id, indicador_id, mes, numerador, denominador, valor, carga_id) on public.valores_indicador to authenticated;
grant insert (id, lab_id, pantalla, mensaje) on public.reportes to authenticated;

-- El servidor (service_role) administra laboratorios, pero tampoco reescribe el registro de cambios.
grant select, insert, update, delete on all tables in schema public to service_role;
revoke insert, update, delete, truncate on public.cambios from service_role;

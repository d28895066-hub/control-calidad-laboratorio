// Prepara una base nueva con lo que Supabase trae de fábrica y dos laboratorios inventados, cada uno con una fila en cada tabla.
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const CARPETA = new URL('../supabase/migrations/', import.meta.url);
const migraciones = readdirSync(CARPETA).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(new URL(f, CARPETA), 'utf8')).join('\n');

// Incluye los permisos amplios que Supabase da por defecto: la migración debe quitarlos.
const SUPABASE = `
  create role anon; create role authenticated; create role service_role bypassrls; create role supabase_auth_admin;
  create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`;

export const id = (lab, n) => `${lab === 'A' ? 'a' : 'b'}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const P = { duenoA: id('A', 1), ayudanteA: id('A', 2), duenoB: id('B', 1), ayudanteB: id('B', 2), enAmbos: id('A', 3), nadie: id('B', 9) };
export const LAB = { A: id('A', 100), B: id('B', 100) };

// Crear Postgres tarda unos 10 s; copiarlo, mucho menos. Se crea una vez y cada prueba usa su copia.
let vacia, lista;
const abiertas = [];
const copiar = async (db) => { const c = await db.clone(); abiertas.push(c); return c; };
// Sin esto el proceso de pruebas no termina.
export const cerrarTodo = () => Promise.all(abiertas.map((db) => db.close()));
const crearVacia = async () => { const db = new PGlite(); abiertas.push(db); await db.exec(SUPABASE); return db; };
export async function nueva(alterar) {
  vacia ??= crearVacia();
  if (alterar) return preparar(await copiar(await vacia), alterar);
  lista ??= vacia.then(copiar).then((db) => preparar(db, (sql) => sql));
  return copiar(await lista);
}

async function preparar(db, alterar) {
  await db.exec(alterar(migraciones));
  for (const p of Object.values(P)) await db.query('insert into auth.users values ($1)', [p]);
  for (const L of ['A', 'B']) {
    const i = (n) => `'${id(L, n)}'`, lab = i(100), dueno = i(1);
    await db.exec(`
      insert into laboratorios (id, nombre) values (${lab}, 'Laboratorio ${L}');
      insert into miembros (lab_id, persona_id, nombre, rol) values (${lab}, ${dueno}, 'Dueño ${L}', 'dueno'), (${lab}, ${i(2)}, 'Ayudante ${L}', 'ayudante'), (${lab}, '${P.enAmbos}', 'En ambos', 'dueno');
      insert into invitaciones (lab_id, rol, codigo_hash, vence_en) values (${lab}, 'ayudante', 'huella-${L}', now() + interval '1 day');
      insert into analitos (id, lab_id, nombre) values (${i(10)}, ${lab}, 'Glucosa'), (${i(11)}, ${lab}, 'Urea');
      insert into lotes (id, lab_id, analito_id, nivel, numero) values (${i(20)}, ${lab}, ${i(10)}, 1, 'L-1'), (${i(21)}, ${lab}, ${i(11)}, 1, 'L-1');
      insert into limites (id, lab_id, lote_id, media, de, fuente, desde, aprobado_por) values (${i(30)}, ${lab}, ${i(20)}, 100, 2, 'laboratorio', '2026-01-01', ${dueno});
      insert into cargas (id, lab_id, archivo, persona_id) values (${i(40)}, ${lab}, 'historial.xlsx', ${dueno});
      insert into corridas (id, lab_id, analito_id, fecha) values (${i(50)}, ${lab}, ${i(10)}, '2026-01-05'), (${i(51)}, ${lab}, ${i(10)}, '2026-01-06');
      insert into lecturas (id, lab_id, analito_id, corrida_id, lote_id, valor, persona_id) values (${i(60)}, ${lab}, ${i(10)}, ${i(50)}, ${i(20)}, 101, ${dueno});
      insert into acciones (id, lab_id, causa, accion, persona_id) values (${i(70)}, ${lab}, 'Calibrador', 'Se recalibró', ${dueno});
      insert into acciones_lecturas values (${lab}, ${i(70)}, ${i(60)});
      insert into no_realizados (lab_id, analito_id, fecha, persona_id) values (${lab}, ${i(11)}, '2026-01-05', ${dueno});
      insert into indicadores (id, lab_id, nombre, fase, mejor) values (${i(80)}, ${lab}, 'Muestras rechazadas', 'preanalitica', 'baja');
      insert into valores_indicador (id, lab_id, indicador_id, mes, numerador, denominador, persona_id) values (${i(81)}, ${lab}, ${i(80)}, '2026-01-01', 3, 450, ${dueno});
      insert into reportes (lab_id, mensaje, persona_id) values (${lab}, 'No carga', ${dueno});
    `);
  }
  return db;
}

// Ejecuta una consulta como lo haría la página: con el rol y la persona de la sesión. Siempre se deshace, salvo que se pida guardar.
export async function como(db, persona, sql, params = [], { rol = 'authenticated', guardar = false, aal = 'aal2' } = {}) {
  await db.exec('begin');
  try {
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [persona ?? '']);
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: persona, aal })]);
    await db.exec(`set local role ${rol}`);
    const r = await db.query(sql, params);
    await db.exec(guardar ? 'commit' : 'rollback');
    return { filas: r.rows, n: r.affectedRows ?? 0 };
  } catch (e) { await db.exec('rollback'); throw e; }
}

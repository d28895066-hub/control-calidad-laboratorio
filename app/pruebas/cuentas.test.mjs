import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { nueva, cerrarTodo, como, P, LAB } from './base.mjs';

after(cerrarTodo);
const guardar = { guardar: true };
const NO_VALE = { code: 'P0002' }, SIN_PERMISO = { code: '42501' };
const invitar = async (db, quien, lab, rol, op = guardar) => (await como(db, quien, 'select crear_invitacion($1, $2) c', [lab, rol], op)).filas[0].c;
const aceptar = (db, quien, codigo, op = guardar) => como(db, quien, `select aceptar_invitacion($1, 'Persona Nueva') lab`, [codigo], op);
const registro = async (db, codigo) => (await como(db, null, `select privado.solo_con_invitacion(jsonb_build_object('user', jsonb_build_object('user_metadata', jsonb_build_object('invitacion', encode(sha256(convert_to($1, 'UTF8')), 'hex'))))) r`, [codigo], { rol: 'supabase_auth_admin' })).filas[0].r;

test('recorrido completo: el administrador crea el laboratorio, el dueño entra e invita a un ayudante', async () => {
  const db = await nueva();
  const { lab_id, codigo } = (await db.query(`select * from privado.crear_laboratorio('Laboratorio C', 'Cartagena')`)).rows[0];
  assert.deepEqual(await registro(db, codigo), {});
  assert.equal((await aceptar(db, P.nadie, codigo)).filas[0].lab, lab_id);
  const [yo] = (await como(db, P.nadie, 'select * from mis_laboratorios()')).filas;
  assert.equal(yo.rol, 'dueno'); assert.equal(yo.laboratorio, 'Laboratorio C'); assert.equal(yo.falta_doble_factor, false);
  const otro = await invitar(db, P.nadie, lab_id, 'ayudante');
  await aceptar(db, P.ayudanteB, otro);
  const labs = (await como(db, P.ayudanteB, 'select id from laboratorios order by nombre')).filas.map((f) => f.id);
  assert.deepEqual(labs, [LAB.B, lab_id]);
  assert.ok(!JSON.stringify((await db.query('select * from invitaciones')).rows).includes(otro), 'el código quedó guardado');
});

test('solo el dueño invita, y solo a su laboratorio', async () => {
  const db = await nueva();
  for (const [quien, lab] of [[P.ayudanteA, LAB.A], [P.duenoA, LAB.B], [P.nadie, LAB.A], [P.duenoA, null]]) await assert.rejects(invitar(db, quien, lab, 'ayudante'), SIN_PERMISO);
  await assert.rejects(invitar(db, P.duenoA, LAB.A, 'jefe'), { code: '23514' });
  await assert.rejects(como(db, null, 'select crear_invitacion($1, $2)', [LAB.A, 'dueno'], { rol: 'anon' }), SIN_PERMISO);
  await assert.rejects(como(db, P.duenoA, `select * from privado.crear_laboratorio('X')`), SIN_PERMISO);
  await assert.rejects(como(db, P.duenoA, `select privado.nueva_invitacion($1, 'dueno')`, [LAB.B]), SIN_PERMISO);
});

test('un código sirve una sola vez y no vale si es falso, venció, se anuló o el laboratorio cerró', async () => {
  const db = await nueva();
  const usado = await invitar(db, P.duenoA, LAB.A, 'ayudante');
  await aceptar(db, P.nadie, usado);
  await assert.rejects(aceptar(db, P.duenoB, usado), NO_VALE);
  assert.equal((await registro(db, usado)).error.http_code, 403);

  for (const falso of ['', 'huella-A', null]) await assert.rejects(aceptar(db, P.duenoB, falso), NO_VALE);
  assert.equal((await registro(db, 'inventado')).error.http_code, 403);
  assert.equal((await db.query(`select privado.solo_con_invitacion('{"user": {}}') r`)).rows[0].r.error.http_code, 403, 'registro sin código');

  const anulado = await invitar(db, P.duenoA, LAB.A, 'ayudante');
  const { filas: [{ id }] } = await como(db, P.duenoA, 'select id from invitaciones where usada_en is null order by creado_en desc limit 1');
  await assert.rejects(como(db, P.duenoB, 'select anular_invitacion($1)', [id]), NO_VALE, 'otro dueño la anuló');
  await assert.rejects(como(db, P.ayudanteA, 'select anular_invitacion($1)', [id]), NO_VALE, 'el ayudante la anuló');
  await como(db, P.duenoA, 'select anular_invitacion($1)', [id], guardar);
  await assert.rejects(aceptar(db, P.duenoB, anulado), NO_VALE);

  const vencido = await invitar(db, P.duenoA, LAB.A, 'ayudante');
  await db.query(`update invitaciones set vence_en = now() - interval '1 second' where usada_en is null`);
  await assert.rejects(aceptar(db, P.duenoB, vencido), NO_VALE);
  assert.equal((await registro(db, vencido)).error.http_code, 403);

  const cerrado = await invitar(db, P.duenoA, LAB.A, 'ayudante');
  await db.query(`update laboratorios set estado = 'cerrado' where id = $1`, [LAB.A]);
  await assert.rejects(aceptar(db, P.duenoB, cerrado), NO_VALE);
  assert.equal((await registro(db, cerrado)).error.http_code, 403);
});

test('quien ya pertenece no gasta la invitación; quien fue desactivado vuelve con el rol nuevo', async () => {
  const db = await nueva();
  const codigo = await invitar(db, P.duenoA, LAB.A, 'dueno');
  await assert.rejects(aceptar(db, P.ayudanteA, codigo), { code: '23505' }, 'un ayudante activo no se asciende solo');
  await como(db, P.duenoA, 'update miembros set activo = false where persona_id = $1', [P.ayudanteA], guardar);
  await aceptar(db, P.ayudanteA, await invitar(db, P.duenoA, LAB.A, 'dueno'));
  const [m] = (await db.query('select rol, activo from miembros where persona_id = $1 and lab_id = $2', [P.ayudanteA, LAB.A])).rows;
  assert.deepEqual(m, { rol: 'dueno', activo: true });
});

test('quien sale o deja de ser dueño no puede volver con un código guardado', async () => {
  for (const cambio of ['activo = false', `rol = 'ayudante'`]) {
    const db = await nueva();
    const guardado = await invitar(db, P.enAmbos, LAB.A, 'dueno'), deB = await invitar(db, P.duenoB, LAB.B, 'ayudante');
    await como(db, P.duenoA, `update miembros set ${cambio} where persona_id = $1 and lab_id = $2`, [P.enAmbos, LAB.A], guardar);
    for (const quien of [P.enAmbos, P.nadie]) await assert.rejects(aceptar(db, quien, guardado), NO_VALE, cambio);
    assert.equal((await registro(db, guardado)).error.http_code, 403);
    await aceptar(db, P.nadie, deB); // las de otro laboratorio siguen vigentes
  }
});

test('dueño sin doble factor: no lee ni cambia datos, solo ve que le falta activarlo', async () => {
  const db = await nueva(), sin = { aal: 'aal1' };
  const tablas = (await db.query(`select tablename t from pg_tables where schemaname = 'public'`)).rows.map((r) => r.t);
  for (const t of tablas) assert.equal((await como(db, P.duenoA, `select ${t === 'laboratorios' ? 'id' : 'lab_id'} from ${t}`, [], sin)).filas.length, 0, t);
  assert.equal((await como(db, P.duenoA, `update analitos set unidad = 'x'`, [], sin)).n, 0);
  await assert.rejects(como(db, P.duenoA, `insert into reportes (lab_id, mensaje) values ($1, 'x')`, [LAB.A], sin), SIN_PERMISO);
  await assert.rejects(invitar(db, P.duenoA, LAB.A, 'dueno', sin), SIN_PERMISO);
  const [yo] = (await como(db, P.duenoA, 'select * from mis_laboratorios()', [], sin)).filas;
  assert.equal(yo.falta_doble_factor, true);
  const [ay] = (await como(db, P.ayudanteA, 'select * from mis_laboratorios()', [], sin)).filas;
  assert.equal(ay.falta_doble_factor, false);
  assert.equal((await como(db, P.ayudanteA, 'select 1 from lecturas', [], sin)).filas.length, 1, 'el ayudante no lo necesita');
});

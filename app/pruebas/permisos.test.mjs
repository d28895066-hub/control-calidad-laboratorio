import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { nueva, cerrarTodo, como, P, LAB, id } from './base.mjs';

let db, tablas;
before(async () => {
  db = await nueva();
  tablas = (await db.query(`select tablename t from pg_tables where schemaname = 'public' order by 1`)).rows.map((r) => r.t);
});
after(cerrarTodo);
const col = (t) => (t === 'laboratorios' ? 'id' : 'lab_id');
const SIN_PERMISO = { code: '42501' };

test('toda tabla tiene protección por fila y filas de los dos laboratorios para probarla', async () => {
  assert.equal(tablas.length, 16);
  const sin = (await db.query(`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity`)).rows;
  assert.deepEqual(sin, []);
  for (const t of tablas) for (const L of ['A', 'B']) {
    assert.ok((await db.query(`select 1 from ${t} where ${col(t)} = $1`, [LAB[L]])).rows.length, `${t}: falta la fila de ${L}`);
  }
});

test('nadie lee datos de otro laboratorio, y cada miembro sí lee los suyos', async () => {
  for (const t of tablas) for (const p of ['duenoA', 'ayudanteA']) {
    const { filas } = await como(db, P[p], `select ${col(t)} lab from ${t}`);
    assert.ok(filas.every((f) => f.lab === LAB.A), `${t}: ${p} ve otro laboratorio`);
    if (t === 'invitaciones' && p === 'ayudanteA') assert.equal(filas.length, 0); else assert.ok(filas.length, `${t}: ${p} no ve lo suyo`);
  }
});

test('quien no es miembro no ve nada, y sin iniciar sesión ni siquiera se puede consultar', async () => {
  for (const t of tablas) {
    assert.equal((await como(db, P.nadie, `select ${col(t)} from ${t}`)).filas.length, 0, t);
    await assert.rejects(como(db, null, `select ${col(t)} from ${t}`, [], { rol: 'anon' }), SIN_PERMISO, t);
  }
});

// Cada alta que la página puede hacer. L es el laboratorio donde se escribe.
const ALTAS = {
  analitos: [(L) => [`insert into analitos (lab_id, nombre) values ($1, 'Calcio')`, [LAB[L]]], 'dueno'],
  lotes: [(L) => [`insert into lotes (lab_id, analito_id, nivel, numero) values ($1, $2, 2, 'L-9')`, [LAB[L], id(L, 10)]], 'dueno'],
  limites: [(L) => [`insert into limites (lab_id, lote_id, media, de, fuente, desde) values ($1, $2, 99, 2, 'laboratorio', '2026-02-01')`, [LAB[L], id(L, 20)]], 'dueno'],
  indicadores: [(L) => [`insert into indicadores (lab_id, nombre, fase, mejor) values ($1, 'Quejas', 'postanalitica', 'baja')`, [LAB[L]]], 'dueno'],
  cargas: [(L) => [`insert into cargas (lab_id, archivo) values ($1, 'x.xlsx')`, [LAB[L]]], 'todos'],
  corridas: [(L) => [`insert into corridas (lab_id, analito_id, fecha) values ($1, $2, '2026-03-01')`, [LAB[L], id(L, 10)]], 'todos'],
  lecturas: [(L) => [`insert into lecturas (lab_id, analito_id, corrida_id, lote_id, valor) values ($1, $2, $3, $4, 98)`, [LAB[L], id(L, 10), id(L, 51), id(L, 20)]], 'todos'],
  acciones: [(L) => [`insert into acciones (lab_id, causa, accion) values ($1, 'x', 'y')`, [LAB[L]]], 'todos'],
  no_realizados: [(L) => [`insert into no_realizados (lab_id, analito_id, fecha) values ($1, $2, '2026-03-01')`, [LAB[L], id(L, 10)]], 'todos'],
  valores_indicador: [(L) => [`insert into valores_indicador (lab_id, indicador_id, mes, numerador, denominador) values ($1, $2, '2026-02-01', 1, 10)`, [LAB[L], id(L, 80)]], 'todos'],
  reportes: [(L) => [`insert into reportes (lab_id, mensaje) values ($1, 'hola')`, [LAB[L]]], 'todos'],
};
test('las altas funcionan en el laboratorio propio según el rol, y nunca en otro', async () => {
  for (const [t, [alta, quien]] of Object.entries(ALTAS)) {
    assert.equal((await como(db, P.duenoA, ...alta('A'))).n, 1, `${t}: el dueño no pudo`);
    if (quien === 'todos') assert.equal((await como(db, P.ayudanteA, ...alta('A'))).n, 1, `${t}: el ayudante no pudo`);
    else await assert.rejects(como(db, P.ayudanteA, ...alta('A')), SIN_PERMISO, `${t}: el ayudante pudo`);
    await assert.rejects(como(db, P.duenoA, ...alta('B')), SIN_PERMISO, `${t}: escribió en otro laboratorio`);
    await assert.rejects(como(db, null, ...alta('A'), { rol: 'anon' }), SIN_PERMISO, `${t}: escribió sin sesión`);
  }
});

test('las acciones se enlazan con lecturas propias y no con las de otro laboratorio', async () => {
  const enlazar = 'insert into acciones_lecturas (lab_id, accion_id, lectura_id) values ($1, $2, $3)';
  const otra = await nueva();
  const [sql, params] = ALTAS.lecturas[0]('A');
  const { filas: [l] } = await como(otra, P.ayudanteA, `${sql} returning id`, params, { guardar: true });
  assert.equal((await como(otra, P.ayudanteA, enlazar, [LAB.A, id('A', 70), l.id])).n, 1);
  await assert.rejects(como(db, P.duenoA, enlazar, [LAB.B, id('B', 70), id('B', 60)]), SIN_PERMISO);
  await assert.rejects(como(db, P.enAmbos, enlazar, [LAB.A, id('A', 70), id('B', 60)]), { code: '23503' });
});

test('editar y borrar: solo el dueño, solo lo suyo y solo lo permitido', async () => {
  for (const [t, set] of [['analitos', `unidad = 'mg/dL'`], ['lotes', 'activo = false'], ['indicadores', 'meta = 2'], ['miembros', `nombre = 'Otro'`], ['laboratorios', `ciudad = 'Cartagena'`]]) {
    const de = (L) => [`update ${t} set ${set} where ${col(t)} = $1`, [LAB[L]]];
    assert.ok((await como(db, P.duenoA, ...de('A'))).n > 0, `${t}: el dueño no pudo`);
    assert.equal((await como(db, P.ayudanteA, ...de('A'))).n, 0, `${t}: el ayudante pudo`);
    assert.equal((await como(db, P.duenoA, ...de('B'))).n, 0, `${t}: cambió otro laboratorio`);
  }
  for (const t of tablas) {
    if (t !== 'no_realizados') await assert.rejects(como(db, P.duenoA, `delete from ${t}`), SIN_PERMISO, `${t}: se pudo borrar`);
    await assert.rejects(como(db, P.enAmbos, `update ${t} set ${col(t)} = $1`, [LAB.B]), SIN_PERMISO, `${t}: se pudo mudar de laboratorio`);
  }
  assert.equal((await como(db, P.duenoA, 'delete from no_realizados')).n, 1);
});

test('la página no puede fingir autor, resultado, estado ni miembros', async () => {
  const lectura = (c, v) => `insert into lecturas (lab_id, analito_id, corrida_id, lote_id, valor, ${c}) values ('${LAB.A}', '${id('A', 10)}', '${id('A', 51)}', '${id('A', 20)}', 1, '${v}')`;
  for (const sql of [
    lectura('persona_id', P.ayudanteA), lectura('resultado', 'bien'), lectura('registrada_en', '2020-01-01'),
    `update lecturas set valor = 100`, `update limites set de = 50`, `update laboratorios set estado = 'activo'`,
    `insert into miembros (lab_id, persona_id, nombre, rol) values ('${LAB.A}', '${P.nadie}', 'X', 'dueno')`,
    `insert into laboratorios (nombre) values ('Nuevo')`, `select codigo_hash from invitaciones`,
    `insert into cambios (lab_id, tabla, operacion) values ('${LAB.A}', 'x', 'INSERT')`,
    `select privado.anotar_cambio()`,
  ]) await assert.rejects(como(db, P.duenoA, sql), SIN_PERMISO, sql);
});

test('persona en dos laboratorios: no puede mezclar datos de uno en otro', async () => {
  const lect = `insert into lecturas (lab_id, analito_id, corrida_id, lote_id, valor) values ($1, $2, $3, $4, 1)`;
  await assert.rejects(como(db, P.enAmbos, lect, [LAB.A, id('A', 10), id('A', 51), id('B', 20)]), { code: '23503' });
  await assert.rejects(como(db, P.enAmbos, lect, [LAB.A, id('A', 10), id('A', 51), id('A', 21)]), { code: '23503' }, 'lote de otro analito');
  const malas = (await db.query(`
    select conrelid::regclass::text t, conname from pg_constraint c where contype = 'f' and connamespace = 'public'::regnamespace
      and confrelid not in ('public.laboratorios'::regclass, 'auth.users'::regclass)
      and not exists (select 1 from pg_attribute where attrelid = conrelid and attnum = any(conkey) and attname = 'lab_id')`)).rows;
  assert.deepEqual(malas, [], 'relación sin lab_id');
});

test('persona desactivada pierde el acceso aunque su sesión siga abierta', async () => {
  const otra = await nueva();
  await como(otra, P.duenoA, `update miembros set activo = false where persona_id = $1`, [P.ayudanteA], { guardar: true });
  for (const t of tablas) assert.equal((await como(otra, P.ayudanteA, `select ${col(t)} from ${t}`)).filas.length, 0, t);
  await assert.rejects(como(otra, P.ayudanteA, ...ALTAS.lecturas[0]('A')), SIN_PERMISO);
});

test('laboratorio cerrado: se lee para descargar, no se escribe', async () => {
  const otra = await nueva();
  await otra.query(`update laboratorios set estado = 'cerrado' where id = $1`, [LAB.A]);
  assert.equal((await como(otra, P.duenoA, 'select 1 from lecturas')).filas.length, 1);
  for (const [t, [alta]] of Object.entries(ALTAS)) await assert.rejects(como(otra, P.duenoA, ...alta('A')), SIN_PERMISO, t);
  assert.equal((await como(otra, P.duenoA, `update analitos set unidad = 'x'`)).n, 0);
  assert.equal((await como(otra, P.duenoA, 'delete from no_realizados')).n, 0);
});

test('el laboratorio no puede quedar sin dueño', async () => {
  const quitar = `update miembros set rol = 'ayudante' where lab_id = $1 and rol = 'dueno'`;
  await assert.rejects(como(db, P.duenoA, quitar, [LAB.A]), { code: '23514' });
  assert.equal((await como(db, P.duenoA, `${quitar} and persona_id = '${P.enAmbos}'`, [LAB.A])).n, 1);
});

test('valores imposibles se rechazan', async () => {
  for (const v of ['NaN', 'Infinity', '-Infinity']) {
    await assert.rejects(como(db, P.duenoA, `insert into lecturas (lab_id, analito_id, corrida_id, lote_id, valor) values ($1, $2, $3, $4, '${v}')`, [LAB.A, id('A', 10), id('A', 51), id('A', 20)]), { code: '23514' }, v);
  }
  for (const [de, fuente] of [['0', 'laboratorio'], ['NaN', 'laboratorio'], ['2', 'historial']]) {
    await assert.rejects(como(db, P.duenoA, `insert into limites (lab_id, lote_id, media, de, fuente, desde) values ($1, $2, 1, '${de}', '${fuente}', '2026-02-01')`, [LAB.A, id('A', 20)]), { code: '23514' }, `${de} ${fuente}`);
  }
  await assert.rejects(como(db, P.duenoA, `insert into valores_indicador (lab_id, indicador_id, mes) values ($1, $2, '2026-05-01')`, [LAB.A, id('A', 80)]), { code: '23514' }, 'mes sin conteos ni valor');
});

test('el registro de cambios anota quién, antes y después, y nadie lo reescribe', async () => {
  const otra = await nueva();
  await como(otra, P.duenoA, `update analitos set unidad = 'mg/dL' where id = $1`, [id('A', 10)], { guardar: true });
  const [c] = (await como(otra, P.ayudanteA, `select * from cambios where tabla = 'analitos' and operacion = 'UPDATE'`)).filas;
  assert.equal(c.persona_id, P.duenoA); assert.equal(c.antes.unidad, ''); assert.equal(c.despues.unidad, 'mg/dL');
  assert.ok(!JSON.stringify((await otra.query('select * from cambios')).rows).includes('huella-'), 'guardó la huella de una invitación');
  for (const sql of [`update cambios set tabla = 'x'`, 'delete from cambios', 'truncate cambios']) {
    await assert.rejects(como(otra, null, sql, [], { rol: 'service_role' }), SIN_PERMISO, sql);
    await assert.rejects(otra.query(sql), SIN_PERMISO, `administrador: ${sql}`);
  }
});

// Las pruebas también se prueban: sin cada protección, algo que debía fallar funciona.
test('si se quita una protección, se nota', async () => {
  const quitar = async (texto, por = '') => nueva((sql) => { assert.ok(sql.includes(texto), `ya no existe: ${texto}`); return sql.replace(texto, por); });
  const sinRls = await quitar(`execute format('alter table public.%I enable row level security', t);`);
  assert.ok((await como(sinRls, P.duenoA, 'select lab_id from lecturas')).filas.some((f) => f.lab_id === LAB.B));
  const sinActivo = await quitar('where persona_id = (select auth.uid()) and activo', 'where persona_id = (select auth.uid())');
  await sinActivo.query('update miembros set activo = false where persona_id = $1', [P.ayudanteA]);
  assert.ok((await como(sinActivo, P.ayudanteA, 'select 1 from lecturas')).filas.length);
});

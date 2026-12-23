// Comprueba en un Supabase real, por la misma API que usará la página, lo que PGlite no puede. Requiere `supabase start`.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execSync, execFileSync } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';

const env = Object.fromEntries([...execSync('npx supabase status -o env', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).matchAll(/^(\w+)="?(.*?)"?$/gm)].map((m) => [m[1], m[2]]));
const { API_URL, DB_URL } = env, CLAVE = env.PUBLISHABLE_KEY ?? env.ANON_KEY;
assert.match(API_URL, /^http:\/\/(127\.0\.0\.1|localhost):/, 'solo se prueba contra el Supabase local');

const sql = (q) => execFileSync('psql', [DB_URL, '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim();
const huella = (codigo) => createHash('sha256').update(codigo).digest('hex');
async function pedir(ruta, { token, metodo = 'GET', cuerpo, cabeceras = {} } = {}) {
  const r = await fetch(API_URL + ruta, {
    method: metodo, body: cuerpo && JSON.stringify(cuerpo),
    headers: { apikey: CLAVE, 'Content-Type': 'application/json', Prefer: 'return=representation', ...(token && { Authorization: `Bearer ${token}` }), ...cabeceras },
  });
  const texto = await r.text();
  return { estado: r.status, datos: texto ? JSON.parse(texto) : null };
}
const post = (ruta, cuerpo, token, cabeceras) => pedir(ruta, { metodo: 'POST', cuerpo, token, cabeceras });
const rpc = (f, cuerpo, token, cabeceras) => post(`/rest/v1/rpc/${f}`, cuerpo, token, cabeceras);
const bien = (r) => { assert.ok(r.estado < 300, `${r.estado} ${JSON.stringify(r.datos)}`); return r.datos; };
const registrar = (codigo) => post('/auth/v1/signup', { email: `${randomUUID()}@prueba.example`, password: randomUUID(), ...(codigo && { data: { invitacion: huella(codigo) } }) });

function codigoTotp(secreto) { // RFC 6238
  const bits = [...secreto.replace(/=+$/, '')].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const contador = Buffer.alloc(8); contador.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)))).update(contador).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
}
async function entrar(codigo, nombre) {
  const { access_token: token, user } = bien(await registrar(codigo));
  bien(await rpc('aceptar_invitacion', { p_codigo: codigo, p_nombre: nombre }, token));
  return { token, id: user.id };
}
async function activarDobleFactor(token) {
  const f = bien(await post('/auth/v1/factors', { factor_type: 'totp', friendly_name: 'celular' }, token));
  const reto = async () => bien(await post(`/auth/v1/factors/${f.id}/challenge`, {}, token)).id;
  const malo = await post(`/auth/v1/factors/${f.id}/verify`, { challenge_id: await reto(), code: codigoTotp(f.totp.secret) === '000000' ? '111111' : '000000' }, token);
  assert.ok(malo.estado >= 400, 'aceptó un código equivocado');
  return bien(await post(`/auth/v1/factors/${f.id}/verify`, { challenge_id: await reto(), code: codigoTotp(f.totp.secret) }, token)).access_token;
}

const lab = {}, dueno = {};
let tablas;
before(async () => {
  tablas = sql(`select tablename from pg_tables where schemaname = 'public' order by 1`).split('\n');
  assert.equal(tablas.length, 16);
  for (const L of ['A', 'B']) {
    const [id, codigo] = sql(`select lab_id, codigo from privado.crear_laboratorio('Laboratorio ${L}')`).split('|');
    lab[L] = id;
    dueno[L] = await entrar(codigo, `Dueño ${L}`);
  }
});

test('sin invitación vigente no se crea la cuenta', async () => {
  const antes = sql('select count(*) from auth.users');
  for (const codigo of [null, 'inventado']) assert.equal((await registrar(codigo)).estado, 403);
  assert.equal(sql('select count(*) from auth.users'), antes);
});

test('el dueño ve datos solo después del doble factor, y solo los suyos', async () => {
  for (const L of ['A', 'B']) {
    const d = dueno[L];
    for (const t of tablas) assert.deepEqual(bien(await pedir(`/rest/v1/${t}?select=${t === 'laboratorios' ? 'id' : 'lab_id'}`, d)), [], `${t} sin doble factor`);
    assert.equal(bien(await rpc('mis_laboratorios', {}, d.token))[0].falta_doble_factor, true);
    d.token = await activarDobleFactor(d.token);
    assert.equal(bien(await rpc('mis_laboratorios', {}, d.token))[0].falta_doble_factor, false);
    bien(await post('/rest/v1/analitos', { lab_id: lab[L], nombre: 'Glucosa' }, d.token));
  }
  for (const L of ['A', 'B']) for (const t of tablas) {
    const col = t === 'laboratorios' ? 'id' : 'lab_id', filas = bien(await pedir(`/rest/v1/${t}?select=${col}`, dueno[L]));
    assert.ok(filas.every((f) => f[col] === lab[L]), `${t}: ve otro laboratorio`);
    if (['laboratorios', 'miembros', 'invitaciones', 'analitos', 'cambios'].includes(t)) assert.ok(filas.length, `${t}: no ve lo suyo`);
  }
  assert.equal((await post('/rest/v1/analitos', { lab_id: lab.B, nombre: 'Urea' }, dueno.A.token)).estado, 403);
});

test('el dueño invita, el ayudante trabaja, y al desactivarlo pierde el acceso con la sesión abierta', async () => {
  const codigo = bien(await rpc('crear_invitacion', { p_lab: lab.A, p_rol: 'ayudante' }, dueno.A.token));
  const ayudante = await entrar(codigo, 'Ayudante A');
  assert.equal((await registrar(codigo)).estado, 403, 'el código sirvió dos veces');
  bien(await post('/rest/v1/cargas', { lab_id: lab.A, archivo: 'inventado.xlsx' }, ayudante.token));
  assert.equal((await post('/rest/v1/analitos', { lab_id: lab.A, nombre: 'Calcio' }, ayudante.token)).estado, 403);
  assert.equal((await rpc('crear_invitacion', { p_lab: lab.A, p_rol: 'dueno' }, ayudante.token)).estado, 403);
  const desactivar = `/rest/v1/miembros?persona_id=eq.${ayudante.id}`;
  assert.equal(bien(await pedir(desactivar, { metodo: 'PATCH', cuerpo: { activo: false }, token: dueno.A.token })).length, 1);
  assert.deepEqual(bien(await pedir('/rest/v1/cargas', ayudante)), []);
});

test('la API no expone lo privado, y sin iniciar sesión no se consulta nada', async () => {
  const perfil = { 'Accept-Profile': 'privado', 'Content-Profile': 'privado' };
  assert.equal((await rpc('crear_laboratorio', { p_nombre: 'X' }, dueno.A.token, perfil)).estado, 406);
  for (const f of ['crear_laboratorio', 'nueva_invitacion', 'solo_con_invitacion']) assert.equal((await rpc(f, {}, dueno.A.token)).estado, 404, f);
  assert.equal((await pedir('/rest/v1/invitaciones?select=codigo_hash', dueno.A)).estado, 403);
  for (const t of tablas) assert.equal((await pedir(`/rest/v1/${t}?select=*`)).estado, 401, t);
  for (const [f, c] of [['mis_laboratorios', {}], ['crear_invitacion', { p_lab: lab.A, p_rol: 'dueno' }], ['aceptar_invitacion', { p_codigo: 'x', p_nombre: 'x' }]]) assert.equal((await rpc(f, c)).estado, 401, f);
});

test('dos dueños que se quitan el rol a la vez no dejan el laboratorio sin dueño', async () => {
  const codigo = bien(await rpc('crear_invitacion', { p_lab: lab.B, p_rol: 'dueno' }, dueno.B.token));
  const otro = await entrar(codigo, 'Otro dueño B');
  otro.token = await activarDobleFactor(otro.token);
  for (let i = 0; i < 10; i++) {
    sql(`update miembros set rol = 'dueno' where lab_id = '${lab.B}'`);
    const r = await Promise.all([dueno.B, otro].map((d) => pedir(`/rest/v1/miembros?persona_id=eq.${d.id}`, { metodo: 'PATCH', cuerpo: { rol: 'ayudante' }, token: d.token })));
    assert.equal(sql(`select count(*) from miembros where lab_id = '${lab.B}' and rol = 'dueno' and activo`), '1', JSON.stringify(r));
  }
});

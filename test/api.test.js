const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createPool, migrate } = require('../src/db');
const { createApp } = require('../src/routes');
const { createUser } = require('../src/auth');

try { process.loadEnvFile(); } catch { /* переменные уже заданы */ }

// Тесты работают в отдельной временной схеме и удаляют ее после себя.
const url = process.env.DATABASE_URL;
const schema = `test_${Date.now()}`;
let admin, pool, server, base;
const tokens = {};

async function call(method, path, { body, as, raw } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(as && { Authorization: `Bearer ${tokens[as]}` }) },
    body: raw ?? (body && JSON.stringify(body)),
  });
  return { status: res.status, data: await res.json() };
}

const person = (login) => ({ name: 'Тест', login, password: 'test-pass-1', phone: '+77001234567' });
const order = (deliveryType) => ({
  address: 'г. Алматы, ул. Сатпаева, 22', phone: '87001234567', deliveryType,
  items: [{ name: 'Наушники', quantity: 2, price: 1500 }],
});

before(async () => {
  assert.ok(url, 'Задайте DATABASE_URL');
  admin = createPool(url);
  await admin.query(`CREATE SCHEMA ${schema}`);
  pool = createPool(url, schema);
  await migrate(pool);
  await createUser(pool, person('operator'), true);
  server = createApp(pool).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  server?.close();
  await pool?.end();
  await admin?.query(`DROP SCHEMA ${schema} CASCADE`);
  await admin?.end();
});

test('регистрация и вход', async () => {
  const first = await call('POST', '/auth/register', { body: person('client') });
  assert.equal(first.status, 201);
  assert.equal(first.data.operator, false);
  assert.equal((await call('POST', '/auth/register', { body: person('client') })).status, 400);
  assert.equal((await call('POST', '/auth/register', { body: { login: 'a b' } })).status, 400);
  assert.equal((await call('POST', '/auth/register', { body: person('other') })).status, 201);
  assert.equal((await call('POST', '/auth/login', { body: { login: 'client', password: 'wrong' } })).status, 401);
  const courier = await call('POST', '/auth/register', { body: { ...person('courier'), role: 'courier' } });
  assert.equal(courier.data.courier, true);
  assert.equal((await call('POST', '/auth/register', { body: { ...person('boss'), role: 'operator' } })).status, 400);
  for (const login of ['client', 'other', 'courier', 'operator']) {
    const res = await call('POST', '/auth/login', { body: { login, password: 'test-pass-1' } });
    assert.equal(res.status, 200);
    tokens[login] = res.data.token;
  }
});

test('заказы, экспресс, доступ, статусы и отслеживание', async () => {
  assert.equal((await call('GET', '/orders')).status, 401);

  const standard = await call('POST', '/orders', { body: order('standard'), as: 'client' });
  assert.equal(standard.status, 201);
  assert.equal(standard.data.total, 3990);
  const express = await call('POST', '/orders', { body: order('express'), as: 'client' });
  assert.equal(express.data.priority, 1);
  assert.equal(express.data.total, 5490);
  assert.equal(new Date(express.data.deadline) - new Date(express.data.date), 3 * 3600_000);

  assert.equal((await call('POST', '/orders', { body: {}, as: 'client' })).status, 400);
  assert.equal((await call('POST', '/orders', { raw: 'не json', as: 'client' })).status, 400);

  const list = await call('GET', '/orders', { as: 'client' });
  assert.equal(list.data.length, 2);
  assert.equal(list.data[0].id, express.data.id);
  assert.equal((await call('GET', '/orders', { as: 'other' })).data.length, 0);
  assert.equal((await call('GET', '/orders', { as: 'operator' })).data.length, 2);

  const a = `/orders/${standard.data.id}`;
  const b = `/orders/${express.data.id}`;
  assert.equal((await call('GET', a, { as: 'client' })).status, 200);
  assert.equal((await call('GET', a, { as: 'other' })).status, 404);
  assert.equal((await call('DELETE', a, { as: 'other' })).status, 404);
  assert.equal((await call('GET', '/orders/abc', { as: 'client' })).status, 404);
  assert.equal((await call('PUT', a, { body: { address: 'г. Алматы, пр. Абая, 10' }, as: 'client' })).status, 200);

  assert.equal((await call('POST', '/orders', { body: order('standard'), as: 'courier' })).status, 403);
  assert.equal((await call('POST', '/orders', { body: order('standard'), as: 'operator' })).status, 403);
  assert.equal((await call('GET', '/orders', { as: 'courier' })).data.length, 2);
  assert.equal((await call('PUT', b, { body: { status: 'ПереданКурьеру' }, as: 'client' })).status, 403);
  assert.equal((await call('PUT', b, { body: { status: 'ПереданКурьеру' }, as: 'operator' })).status, 403);
  assert.equal((await call('PUT', b, { body: { status: 'Доставлен' }, as: 'courier' })).status, 409);
  assert.equal((await call('PUT', b, { body: { status: 'constructor' }, as: 'courier' })).status, 400);
  const taken = await call('PUT', b, { body: { status: 'ПереданКурьеру' }, as: 'courier' });
  assert.equal(taken.status, 200);
  assert.equal(taken.data.courier, 'Тест');
  assert.equal((await call('DELETE', b, { as: 'courier' })).status, 403);
  assert.equal((await call('PUT', b, { body: { status: 'ВПути' }, as: 'courier' })).status, 200);

  const tracking = await call('GET', `/delivery/${express.data.id}`, { as: 'client' });
  assert.equal(tracking.data.status, 'ВПути');
  assert.equal(tracking.data.history.length, 3);

  assert.equal((await call('DELETE', b, { as: 'client' })).status, 409);
  const cancelled = await call('DELETE', a, { as: 'client' });
  assert.equal(cancelled.data.status, 'Отменен');

  // Оператор отменяет и удаляет из базы.
  assert.equal((await call('DELETE', b, { as: 'operator' })).data.status, 'Отменен');
  assert.equal((await call('DELETE', `${b}?permanent=true`, { as: 'client' })).status, 403);
  assert.equal((await call('DELETE', `${b}?permanent=true`, { as: 'operator' })).status, 200);
  assert.equal((await call('GET', b, { as: 'client' })).status, 404);
  const left = await pool.query('SELECT 1 FROM delivery_history WHERE order_id = $1', [express.data.id]);
  assert.equal(left.rowCount, 0);
});

test('подбор пароля ограничен', async () => {
  const attempt = () => call('POST', '/auth/login', { body: { login: 'other', password: 'wrong' } });
  for (let i = 0; i < 10; i++) assert.equal((await attempt()).status, 401);
  assert.equal((await attempt()).status, 429);
});

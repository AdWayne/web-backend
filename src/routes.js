const express = require('express');
const { transaction } = require('./db');
const auth = require('./auth');
const { STATUSES, str, normalizePhone, checkRegistration, checkAddressAndPhone, buildOrder } = require('./rules');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const orderView = (o) => ({
  id: o.id,
  number: String(o.number).padStart(9, '0'),
  date: o.created_at,
  status: o.status,
  statusText: STATUSES[o.status].text,
  deliveryType: o.delivery_type,
  priority: o.priority,
  deadline: o.deadline,
  address: o.address,
  phone: o.phone,
  deliveryCost: Number(o.delivery_cost),
  total: Number(o.total),
  items: o.items,
  courier: o.courier ?? '',
});

// Заказ вместе с именем курьера.
const COURIER_NAME = '(SELECT name FROM users WHERE users.id = orders.courier_id) AS courier';
const ACTIVE = ['Новый', 'ВОбработке', 'ПереданКурьеру', 'ВПути'];

// Клиент видит свои заказы, курьер - свободные и взятые им, оператор - все.
function canSee(order, user) {
  if (user.is_operator) return true;
  if (!user.is_courier) return order.user_id === user.id;
  return order.courier_id === null ? ACTIVE.includes(order.status) : order.courier_id === user.id;
}

const addHistory = (db, orderId, status) =>
  db.query('INSERT INTO delivery_history (order_id, status, comment) VALUES ($1, $2, $3)',
    [orderId, status, STATUSES[status].text]);

// Не больше 10 неудачных входов за 15 минут с одного адреса на один логин.
function loginLimiter() {
  const failures = new Map();
  return {
    check(key) {
      const entry = failures.get(key);
      if (entry && entry.until < Date.now()) failures.delete(key);
      else if (entry && entry.count >= 10) throw new HttpError(429, 'Слишком много попыток. Повторите позже.');
    },
    fail(key) {
      if (failures.size > 10_000) failures.clear();
      const entry = failures.get(key) ?? { count: 0, until: Date.now() + 15 * 60_000 };
      entry.count += 1;
      failures.set(key, entry);
    },
    reset: (key) => failures.delete(key),
  };
}

// Чужой заказ для клиента выглядит так же, как несуществующий.
async function findOrder(db, id, user, lock = false) {
  if (UUID.test(id)) {
    const { rows } = await db.query(`SELECT *, ${COURIER_NAME} FROM orders WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
    if (rows[0] && canSee(rows[0], user)) return rows[0];
  }
  throw new HttpError(404, 'Заказ не найден.');
}

// Отменяют заказ его клиент (пока новый) или оператор (пока не доставлен), этапы отмечает курьер.
async function setStatus(db, order, status, user) {
  const cancel = status === 'Отменен';
  if (cancel && !user.is_operator && order.user_id !== user.id) {
    throw new HttpError(403, 'Отменить можно только свой заказ.');
  }
  if (!cancel && !user.is_courier) throw new HttpError(403, 'Брать и доставлять заказы может только курьер.');
  const allowed = cancel && user.is_operator
    ? ACTIVE.includes(order.status)
    : STATUSES[order.status].next.includes(status);
  if (!allowed) throw new HttpError(409, `Нельзя изменить статус "${order.status}" на "${status}".`);
  const { rows } = await db.query(
    `UPDATE orders SET status = $2, courier_id = $3 WHERE id = $1 RETURNING *, ${COURIER_NAME}`,
    [order.id, status, cancel ? order.courier_id : user.id]);
  await addHistory(db, order.id, status);
  return rows[0];
}

function createApp(pool) {
  const app = express();
  const limiter = loginLimiter();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // за прокси Replit
  app.use(express.json({ limit: '50kb' }));

  const body = (req) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw new HttpError(400, 'Тело запроса должно быть объектом JSON.');
    }
    return req.body;
  };

  app.get('/', (req, res) => res.json({ service: 'Delivery API (учебный проект)', status: 'ok' }));

  app.post('/api/auth/register', async (req, res) => {
    const { data, errors } = checkRegistration(body(req));
    if (errors.length) throw new HttpError(400, errors.join(' '));
    const user = await auth.createUser(pool, data);
    if (!user) throw new HttpError(400, 'Пользователь с таким логином уже есть.');
    res.status(201).json({ name: user.name, courier: user.is_courier, operator: user.is_operator });
  });

  app.post('/api/auth/login', async (req, res) => {
    const data = body(req);
    const login = str(data.login).toLowerCase().slice(0, 30);
    const password = typeof data.password === 'string' ? data.password.slice(0, 100) : '';
    const key = `${req.ip} ${login}`;
    limiter.check(key);
    const user = await auth.checkPassword(pool, login, password);
    if (!user) {
      limiter.fail(key);
      throw new HttpError(401, 'Неверный логин или пароль.');
    }
    limiter.reset(key);
    res.json({ token: await auth.issueToken(pool, user.id), name: user.name, courier: user.is_courier, operator: user.is_operator });
  });

  // Все, что ниже, только после входа.
  app.use(['/api/orders', '/api/delivery'], async (req, res, next) => {
    req.user = await auth.userByToken(pool, req.headers.authorization);
    if (!req.user) throw new HttpError(401, 'Нужен вход: передайте заголовок Authorization: Bearer <токен>.');
    next();
  });

  // Экспресс-заказы идут первыми.
  app.get('/api/orders', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT *, ${COURIER_NAME} FROM orders
       WHERE $1 OR CASE WHEN $2 THEN courier_id = $3 OR (courier_id IS NULL AND status = ANY($4))
                        ELSE user_id = $3 END
       ORDER BY priority, created_at DESC`,
      [req.user.is_operator, req.user.is_courier, req.user.id, ACTIVE]);
    res.json(rows.map(orderView));
  });

  app.get('/api/orders/:id', async (req, res) => {
    res.json(orderView(await findOrder(pool, req.params.id, req.user)));
  });

  app.post('/api/orders', async (req, res) => {
    if (req.user.is_courier || req.user.is_operator) throw new HttpError(403, 'Заказы создают только клиенты.');
    const { order, errors } = buildOrder(body(req));
    if (errors.length) throw new HttpError(400, errors.join(' '));
    const saved = await transaction(pool, async (db) => {
      const { rows } = await db.query(
        `INSERT INTO orders (user_id, created_at, status, delivery_type, priority, deadline,
                             address, phone, items, delivery_cost, total)
         VALUES ($1, $2, 'Новый', $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [req.user.id, order.createdAt, order.type, order.priority, order.deadline,
          order.address, order.phone, JSON.stringify(order.items), order.cost, order.total]);
      await addHistory(db, rows[0].id, 'Новый');
      return rows[0];
    });
    res.status(201).json(orderView(saved));
  });

  // Меняется либо статус (курьер), либо адрес и телефон нового заказа (клиент).
  app.put('/api/orders/:id', async (req, res) => {
    const data = body(req);
    const status = str(data.status);
    const address = str(data.address);
    const phone = str(data.phone);
    if (!status && !address && !phone) throw new HttpError(400, 'Передайте status, address или phone.');
    if (status && (address || phone)) throw new HttpError(400, 'Статус и данные получателя меняются отдельными запросами.');
    if (status && !Object.hasOwn(STATUSES, status)) throw new HttpError(400, 'Неизвестный статус.');

    const saved = await transaction(pool, async (db) => {
      const order = await findOrder(db, req.params.id, req.user, true);
      if (status) {
        return setStatus(db, order, status, req.user);
      }
      if (order.user_id !== req.user.id) throw new HttpError(403, 'Данные получателя меняет только клиент заказа.');
      if (order.status !== 'Новый') throw new HttpError(409, 'Данные получателя можно менять только у нового заказа.');
      const newAddress = address || order.address;
      const newPhone = phone ? normalizePhone(phone) : order.phone;
      const errors = checkAddressAndPhone(newAddress, newPhone);
      if (errors.length) throw new HttpError(400, errors.join(' '));
      const { rows } = await db.query(`UPDATE orders SET address = $2, phone = $3 WHERE id = $1 RETURNING *, ${COURIER_NAME}`,
        [order.id, newAddress, newPhone]);
      return rows[0];
    });
    res.json(orderView(saved));
  });

  // DELETE отменяет заказ, история сохраняется.
  // DELETE ?permanent=true - оператор удаляет заказ из базы вместе с историей.
  app.delete('/api/orders/:id', async (req, res) => {
    if (req.query.permanent === 'true') {
      if (!req.user.is_operator) throw new HttpError(403, 'Удалять заказы из базы может только оператор.');
      const order = await findOrder(pool, req.params.id, req.user);
      await pool.query('DELETE FROM orders WHERE id = $1', [order.id]); // история удаляется каскадом
      return res.json({ deleted: order.id });
    }
    const saved = await transaction(pool, async (db) =>
      setStatus(db, await findOrder(db, req.params.id, req.user, true), 'Отменен', req.user));
    res.json(orderView(saved));
  });

  app.get('/api/delivery/:id', async (req, res) => {
    const order = await findOrder(pool, req.params.id, req.user);
    const { rows } = await pool.query(
      'SELECT date, status, comment FROM delivery_history WHERE order_id = $1 ORDER BY id', [order.id]);
    res.json({
      orderId: order.id,
      deliveryType: order.delivery_type,
      status: order.status,
      statusText: STATUSES[order.status].text,
      deadline: order.deadline,
      history: rows,
    });
  });

  app.use((req, res) => res.status(404).json({ error: 'Адрес не найден.' }));

  app.use((error, req, res, next) => {
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Неверный JSON.' });
    const status = error.status ?? 500;
    if (status >= 500) console.error(error);
    res.status(status).json({ error: status >= 500 ? 'Внутренняя ошибка сервера.' : error.message });
  });

  return app;
}

module.exports = { createApp };

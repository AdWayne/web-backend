// Точка входа: Vercel берет отсюда экспортированное приложение, `npm start` запускает его на порту.
const express = require('express');
const { createPool, migrate } = require('./src/db');
const { createApp } = require('./src/routes');
const { createUser } = require('./src/auth');

try { process.loadEnvFile(); } catch { /* на хостинге переменные задаются в настройках */ }

async function setup() {
  const { DATABASE_URL, OPERATOR_LOGIN, OPERATOR_PASSWORD } = process.env;
  if (!DATABASE_URL) throw new Error('Не задана переменная DATABASE_URL (см. .env.example).');

  const pool = createPool(DATABASE_URL);
  await migrate(pool);

  // Оператор задается владельцем сервера, а не регистрацией: иначе им мог бы стать любой.
  if (OPERATOR_LOGIN && OPERATOR_PASSWORD) {
    if (OPERATOR_PASSWORD.length < 8) throw new Error('OPERATOR_PASSWORD: не короче 8 символов.');
    const created = await createUser(pool,
      { name: 'Оператор', login: OPERATOR_LOGIN.toLowerCase(), password: OPERATOR_PASSWORD, phone: '+70000000000' }, true);
    if (created) console.log('Создан оператор.');
  }
  return createApp(pool);
}

// База готовится при первом запросе; после ошибки следующий запрос пробует снова.
let ready;
const init = () => (ready ??= setup().catch((error) => { ready = undefined; throw error; }));

const app = express();
app.disable('x-powered-by');
app.use(async (req, res, next) => (await init())(req, res, next));
app.use((error, req, res, next) => {
  console.error('Сервер не готов:', error.message);
  res.status(500).json({ error: 'Внутренняя ошибка сервера.' });
});

module.exports = app;

if (require.main === module) {
  const port = process.env.PORT || 3000;
  init().then(
    () => app.listen(port, '0.0.0.0', () => console.log(`Сервер запущен на порту ${port}`)),
    (error) => { console.error('Сервер не запущен:', error.message); process.exit(1); });
}

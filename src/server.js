const { createPool, migrate } = require('./db');
const { createApp } = require('./app');
const { createUser } = require('./auth');

try { process.loadEnvFile(); } catch { /* на Replit переменные задаются в Secrets */ }

async function main() {
  const { DATABASE_URL, OPERATOR_LOGIN, OPERATOR_PASSWORD, PORT = 3000 } = process.env;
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

  createApp(pool).listen(PORT, '0.0.0.0', () => console.log(`Сервер запущен на порту ${PORT}`));
}

main().catch((error) => {
  console.error('Сервер не запущен:', error.message);
  process.exit(1);
});

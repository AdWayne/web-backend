const crypto = require('node:crypto');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);

const hashPassword = async (password, salt) => (await scrypt(password, salt, 64)).toString('hex');
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

async function createUser(db, { name, login, password, phone, role }, isOperator = false) {
  const salt = crypto.randomBytes(16).toString('hex');
  const { rows } = await db.query(
    `INSERT INTO users (login, name, phone, salt, password_hash, is_operator, is_courier)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (login) DO NOTHING
     RETURNING id, name, is_operator, is_courier`,
    [login, name, phone, salt, await hashPassword(password, salt), isOperator, !isOperator && role === 'courier']
  );
  return rows[0]; // undefined, если логин занят
}

async function checkPassword(db, login, password) {
  const { rows } = await db.query('SELECT * FROM users WHERE login = $1', [login]);
  const user = rows[0];
  // Хеш считается и для несуществующего логина, чтобы по времени ответа его нельзя было угадать.
  const hash = await hashPassword(password, user?.salt ?? 'no-user');
  if (!user) return null;
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(user.password_hash, 'hex')) ? user : null;
}

// Ключ действует сутки. В базе хранится только его хеш.
async function issueToken(db, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.query('DELETE FROM tokens WHERE expires_at < now()');
  await db.query(
    "INSERT INTO tokens (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')",
    [hashToken(token), userId]
  );
  return token;
}

async function userByToken(db, header) {
  const token = /^Bearer (\S+)$/.exec(header ?? '')?.[1];
  if (!token) return null;
  const { rows } = await db.query(
    `SELECT u.id, u.name, u.is_operator, u.is_courier FROM tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1 AND t.expires_at > now()`,
    [hashToken(token)]
  );
  return rows[0] ?? null;
}

module.exports = { createUser, checkPassword, issueToken, userByToken };

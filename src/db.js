const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');

// schema нужен тестам, чтобы не трогать настоящие данные.
function createPool(connectionString, schema) {
  const pool = new Pool({ connectionString, ...(schema && { options: `-c search_path=${schema}` }) });
  pool.on('error', (error) => console.error('Ошибка соединения с базой:', error.message));
  return pool;
}

const migrate = (pool) => pool.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

async function transaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { createPool, migrate, transaction };

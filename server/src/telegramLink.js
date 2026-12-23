/**
 * Vínculo de cuenta ↔ Telegram, mediante un código de un solo uso.
 * Nunca pasa contraseñas por el bot: el código se genera en el panel web (ya autenticado)
 * y se consume una sola vez desde el bot, igual que el "código de candado" del login.
 */
const crypto = require('crypto');
const db = require('./db');

function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function genCode() { return String(crypto.randomInt(100000, 1000000)); } // 6 dígitos, 100000-999999

/** Genera (o reemplaza) el código de vinculación de un usuario. Válido 10 minutos. */
async function createLinkCode(userId) {
  const code = genCode();
  const hash = sha256(code);
  const expiresAt = new Date(Date.now() + 10 * 60000).toISOString().slice(0, 19).replace('T', ' ');
  await db.pool.query('DELETE FROM telegram_link_codes WHERE user_id = $1', [userId]);
  await db.pool.query(
    'INSERT INTO telegram_link_codes (user_id, code_hash, expires_at) VALUES ($1, $2, $3)',
    [userId, hash, expiresAt]
  );
  return { code, expires_in_min: 10 };
}

/**
 * Consume un código (llamado desde el bot). Devuelve { ok, user_id } o { ok:false, reason }.
 * reason: 'bad_code' | 'expired' | 'chat_taken' | 'user_taken'
 */
async function consumeLinkCode(code, chatId, telegramUsername, expectedUsername) {
  const hash = sha256(String(code || '').trim());
  const r = await db.pool.query('SELECT user_id, expires_at FROM telegram_link_codes WHERE code_hash = $1', [hash]);
  if (!r.rows.length) return { ok: false, reason: 'bad_code' };
  const row = r.rows[0];
  const expMs = row.expires_at instanceof Date ? row.expires_at.getTime() : Date.parse(String(row.expires_at).replace(' ', 'T') + 'Z');
  if (!expMs || expMs < Date.now()) {
    await db.pool.query('DELETE FROM telegram_link_codes WHERE code_hash = $1', [hash]);
    return { ok: false, reason: 'expired' };
  }
  // Cuando el bot pidió primero el usuario (flujo guiado), el código debe ser justo de esa cuenta.
  if (expectedUsername) {
    const owner = await db.pool.query('SELECT username FROM users WHERE id = $1', [row.user_id]);
    if (!owner.rows.length || String(owner.rows[0].username).toLowerCase() !== String(expectedUsername).toLowerCase()) {
      return { ok: false, reason: 'username_mismatch' };
    }
  }
  const existingChat = await db.pool.query('SELECT user_id FROM telegram_links WHERE telegram_chat_id = $1', [String(chatId)]);
  if (existingChat.rows.length && Number(existingChat.rows[0].user_id) !== Number(row.user_id)) {
    return { ok: false, reason: 'chat_taken' };
  }
  const existingUser = await db.pool.query('SELECT telegram_chat_id FROM telegram_links WHERE user_id = $1', [row.user_id]);
  if (existingUser.rows.length && String(existingUser.rows[0].telegram_chat_id) !== String(chatId)) {
    return { ok: false, reason: 'user_taken' };
  }
  await db.pool.query(
    `INSERT INTO telegram_links (user_id, telegram_chat_id, telegram_username) VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE SET telegram_chat_id = EXCLUDED.telegram_chat_id, telegram_username = EXCLUDED.telegram_username`,
    [row.user_id, String(chatId), telegramUsername || null]
  );
  await db.pool.query('DELETE FROM telegram_link_codes WHERE code_hash = $1', [hash]);
  return { ok: true, user_id: row.user_id };
}

async function unlinkByUser(userId) {
  await db.pool.query('DELETE FROM telegram_links WHERE user_id = $1', [userId]);
}

async function unlinkByChat(chatId) {
  await db.pool.query('DELETE FROM telegram_links WHERE telegram_chat_id = $1', [String(chatId)]);
}

async function getStatusByUser(userId) {
  const r = await db.pool.query('SELECT telegram_username, linked_at FROM telegram_links WHERE user_id = $1', [userId]);
  if (!r.rows.length) return { linked: false };
  return { linked: true, telegram_username: r.rows[0].telegram_username || null, linked_at: r.rows[0].linked_at };
}

async function getUserIdByChat(chatId) {
  const r = await db.pool.query('SELECT user_id FROM telegram_links WHERE telegram_chat_id = $1', [String(chatId)]);
  return r.rows.length ? Number(r.rows[0].user_id) : null;
}

module.exports = { createLinkCode, consumeLinkCode, unlinkByUser, unlinkByChat, getStatusByUser, getUserIdByChat };

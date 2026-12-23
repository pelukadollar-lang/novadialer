/**
 * Sesión única por cuenta + historial de IPs de login.
 * - Cada login correcto genera un id de sesión (sid) que se guarda en users.active_session
 *   y viaja dentro del JWT. Si la cuenta inicia sesión en otro dispositivo, el sid cambia
 *   y el token anterior deja de valer (el último que entra gana).
 * - Admin y encargados quedan exentos del corte (suelen usar varios equipos) pero sí se registran.
 */
const crypto = require('crypto');
const db = require('./db');

function clientIp(req) {
  const raw = String(req.ip || req.socket?.remoteAddress || '').trim();
  return raw.replace(/^::ffff:/, '').slice(0, 64) || 'desconocida';
}

/** 'YYYY-MM-DD HH:MM:SS' en UTC (formato que entienden SQLite y PostgreSQL al comparar) */
function dbTimestamp(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/** Fecha de la BD (Date en PG, texto UTC en SQLite) → milisegundos */
function toMs(v) {
  if (v == null) return 0;
  if (v instanceof Date) return v.getTime();
  const s = String(v).trim();
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s.replace(' ', 'T') : s.replace(' ', 'T') + 'Z';
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

/**
 * Registra el login y abre una sesión nueva. Nunca bloquea el login:
 * si algo falla devuelve null y el token se emite sin sid (queda válido).
 */
async function startSession(req, user) {
  try {
    const sid = crypto.randomBytes(16).toString('hex');
    await db.pool.query('UPDATE users SET active_session = $1 WHERE id = $2', [sid, user.id]);
    await db.pool.query(
      'INSERT INTO login_events (user_id, username, ip, user_agent) VALUES ($1, $2, $3, $4)',
      [user.id, String(user.username || '').slice(0, 64), clientIp(req), String(req.headers['user-agent'] || '').slice(0, 250)]
    );
    // Limpieza ocasional: historial de más de 45 días
    if (Math.random() < 0.02) {
      db.pool.query('DELETE FROM login_events WHERE created_at < $1', [dbTimestamp(Date.now() - 45 * 86400000)]).catch(() => {});
    }
    return sid;
  } catch (e) {
    console.error('[sessions] startSession:', e.message);
    return null;
  }
}

module.exports = { startSession, clientIp, toMs, dbTimestamp };

const jwt = require('jsonwebtoken');
const db = require('../db');
const { JWT_SECRET } = require('../config');

/** Normaliza estado de cuenta en BD → 'active' | 'suspended' */
function normalizedAccountStatus(status) {
  const s = String(status == null ? '' : status).trim().toLowerCase();
  if (s === 'suspended') return 'suspended';
  return 'active';
}

/**
 * JWT + comprobar que el usuario siga activo (no suspendido).
 * Coloca req.user = { userId, username } como antes.
 */
function authUserMiddleware(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ ok: false, message: 'Token requerido', error: 'Token requerido' });
  }
  let decoded;
  try {
    decoded = jwt.verify(header.slice(7), JWT_SECRET);
  } catch {
    return res.status(401).json({ ok: false, message: 'Token inválido', error: 'Token inválido' });
  }
  const userId = decoded.userId;
  if (userId == null || Number.isNaN(Number(userId))) {
    return res.status(401).json({ ok: false, message: 'Token inválido', error: 'Token inválido' });
  }

  db.pool
    .query(
      `SELECT id, username, status FROM users WHERE id = $1 LIMIT 1`,
      [userId]
    )
    .then((r) => {
      if (!r.rows.length) {
        return res.status(401).json({ ok: false, message: 'Usuario no encontrado', error: 'Usuario no encontrado' });
      }
      const row = r.rows[0];
      if (normalizedAccountStatus(row.status) === 'suspended') {
        const msg = 'Tu cuenta está suspendida. Contacta al administrador.';
        return res.status(403).json({
          ok: false,
          message: msg,
          error: msg,
          code: 'SUSPENDED',
        });
      }
      req.user = { userId: row.id, username: row.username };
      next();
    })
    .catch((err) => {
      console.error('[authUserMiddleware]', err);
      res.status(500).json({ ok: false, message: 'Error en el servidor', error: 'Error en el servidor' });
    });
}

module.exports = { authUserMiddleware, normalizedAccountStatus };

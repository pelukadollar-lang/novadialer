const express = require('express');
const router = express.Router();
const db = require('../db');
const { safeError, DEFAULT_SIP_SERVER } = require('../config');
const { authUserMiddleware } = require('../middleware/authUser');
// URL y secreto de sincronización con Asterisk: se leen en runtime, no en config, para que el build en Railway no exija ASTERISK_SYNC_SECRET
const { syncToAsterisk } = require('../asteriskSync');

const MASKED_PASSWORD = '••••••••';

/** Caller ID: solo dígitos, sin importar cómo se escriba o pegue (+1 (609) 782-2030 → 16097822030). null = no tocar */
function normalizeCallerNumber(value) {
  if (value == null) return null;
  return String(value).replace(/\D/g, '');
}

router.use(authUserMiddleware);

/** No exponer contraseña SIP al cliente; devolver enmascarada */
function maskDevice(device) {
  if (!device) return device;
  const { sip_password, ...rest } = device;
  return { ...rest, sip_password: sip_password ? MASKED_PASSWORD : null };
}

router.get('/', async (req, res) => {
  try {
    const r = await db.pool.query(
      `SELECT id, name, sip_username, sip_server, sip_password, caller_name, caller_number, voicemail, status, created_at, modified_at,
              COALESCE(outbound_trunk, 'mystic') AS outbound_trunk
       FROM sip_devices WHERE user_id = $1 ORDER BY created_at DESC`,
      [req.user.userId]
    );
    const devices = (r.rows || []).map(maskDevice);
    res.json({ ok: true, devices });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

router.post('/', async (req, res) => {
  const { sip_username, sip_password, caller_name, caller_number, voicemail, status, sip_server } = req.body || {};
  if (!sip_username || !String(sip_username).trim()) {
    return res.status(400).json({ ok: false, error: 'Username es obligatorio' });
  }
  const usernameStr = String(sip_username).trim();
  if (usernameStr.length > 64) {
    return res.status(400).json({ ok: false, error: 'sip_username demasiado largo (máximo 64 caracteres)' });
  }
  const effectiveServer = (sip_server && String(sip_server).trim()) || DEFAULT_SIP_SERVER || null;
  try {
    const username = usernameStr;
    // El usuario SIP identifica la línea en Asterisk: no puede repetirse entre cuentas.
    const dup = await db.pool.query(
      'SELECT 1 FROM sip_devices WHERE LOWER(sip_username) = LOWER($1) AND user_id <> $2 LIMIT 1',
      [username, req.user.userId]
    );
    if (dup.rows.length) {
      return res.status(409).json({ ok: false, error: 'Ese usuario SIP ya está en uso. Elige otro.', code: 'SIP_USERNAME_TAKEN' });
    }
    // Máximo 1 dispositivo por cuenta.
    const LIMIT_MSG = { ok: false, error: 'Tu cuenta ya tiene su dispositivo SIP. Solo se permite 1 por cuenta.', code: 'SIP_DEVICE_LIMIT' };
    const have = await db.pool.query('SELECT id FROM sip_devices WHERE user_id = $1 LIMIT 1', [req.user.userId]);
    if (have.rows.length) return res.status(409).json(LIMIT_MSG);

    const r = await db.pool.query(
      `INSERT INTO sip_devices (user_id, name, sip_username, sip_server, sip_password, caller_name, caller_number, voicemail, status, modified_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP)
       RETURNING id, name, sip_username, sip_server, sip_password, caller_name, caller_number, voicemail, status, created_at, modified_at`,
      [
        req.user.userId,
        username,
        username,
        effectiveServer,
        sip_password || null,
        caller_name || null,
        normalizeCallerNumber(caller_number) || null,
        voicemail == null ? 1 : (voicemail ? 1 : 0),
        status == null ? 1 : (status ? 1 : 0),
      ]
    );
    // Anti-carrera: si dos peticiones pasaron la comprobación a la vez, solo se queda el dispositivo más antiguo.
    const mine = r.rows[0] && r.rows[0].id;
    const firstRow = await db.pool.query('SELECT id FROM sip_devices WHERE user_id = $1 ORDER BY id ASC LIMIT 1', [req.user.userId]);
    if (mine && firstRow.rows.length && Number(firstRow.rows[0].id) !== Number(mine)) {
      await db.pool.query('DELETE FROM sip_devices WHERE id = $1 AND user_id = $2', [mine, req.user.userId]);
      return res.status(409).json(LIMIT_MSG);
    }
    syncToAsterisk().catch(() => {});
    res.status(201).json({ ok: true, device: maskDevice(r.rows[0]) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

router.put('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ ok: false, error: 'ID inválido' });
  const { sip_username, sip_password, caller_name, caller_number, voicemail, status, sip_server } = req.body || {};
  if (sip_username && String(sip_username).trim().length > 64) {
    return res.status(400).json({ ok: false, error: 'sip_username demasiado largo (máximo 64 caracteres)' });
  }
  const newPassword = (sip_password && String(sip_password).trim() && String(sip_password).trim() !== MASKED_PASSWORD) ? String(sip_password).trim() : null;
  const effectiveServer = (sip_server !== undefined && sip_server !== null && String(sip_server).trim() !== '') ? String(sip_server).trim() : (DEFAULT_SIP_SERVER || null);
  try {
    const existing = await db.pool.query('SELECT id, sip_password FROM sip_devices WHERE id = $1 AND user_id = $2', [id, req.user.userId]);
    if (existing.rows.length === 0) return res.status(404).json({ ok: false, error: 'Dispositivo no encontrado' });
    if (sip_username && String(sip_username).trim()) {
      const dup = await db.pool.query(
        'SELECT 1 FROM sip_devices WHERE LOWER(sip_username) = LOWER($1) AND user_id <> $2 LIMIT 1',
        [String(sip_username).trim(), req.user.userId]
      );
      if (dup.rows.length) return res.status(409).json({ ok: false, error: 'Ese usuario SIP ya está en uso. Elige otro.', code: 'SIP_USERNAME_TAKEN' });
    }
    const passwordToSet = newPassword !== null ? newPassword : existing.rows[0].sip_password;

    const r = await db.pool.query(
      `UPDATE sip_devices
       SET name = COALESCE($1, name),
           sip_username = COALESCE($2, sip_username),
           sip_server = COALESCE($3, sip_server),
           sip_password = $4,
           caller_name = COALESCE($5, caller_name),
           caller_number = COALESCE($6, caller_number),
           voicemail = COALESCE($7, voicemail),
           status = COALESCE($8, status),
           modified_at = CURRENT_TIMESTAMP
       WHERE id = $9 AND user_id = $10
       RETURNING id, name, sip_username, sip_server, sip_password, caller_name, caller_number, voicemail, status, created_at, modified_at`,
      [
        sip_username ? String(sip_username).trim() : null,
        sip_username ? String(sip_username).trim() : null,
        effectiveServer !== undefined ? effectiveServer : null,
        passwordToSet,
        caller_name ?? null,
        normalizeCallerNumber(caller_number),
        voicemail == null ? null : (voicemail ? 1 : 0),
        status == null ? null : (status ? 1 : 0),
        id,
        req.user.userId,
      ]
    );
    syncToAsterisk().catch(() => {});
    res.json({ ok: true, device: maskDevice(r.rows[0]) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

router.delete('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ ok: false, error: 'ID inválido' });
  try {
    const r = await db.pool.query('DELETE FROM sip_devices WHERE id = $1 AND user_id = $2 RETURNING id', [id, req.user.userId]);
    if (r.rows.length === 0) return res.status(404).json({ ok: false, error: 'Dispositivo no encontrado' });
    syncToAsterisk().catch(() => {});
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

module.exports = router;

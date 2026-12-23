const express = require('express');
const router = express.Router();
const db = require('../db');
const { applyReloadWithLoyalty } = require('../loyalty');
const { creditOxapayTrack } = require('../oxapayCredit');
const jwt = require('jsonwebtoken');
const { JWT_SECRET, isAdminUsername, isManagerUsername, safeError } = require('../config');

// Autenticacion de /api/csp. authAdmin: solo admin. authStaff: admin o encargado (MANAGER_USERS);
// al encargado luego lo limita managerGate (lista blanca de rutas) mas abajo.
function makeAuth(allowManager) {
  return async function (req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ ok: false, error: 'Token requerido' });
  }
  try {
    const token = header.slice(7);
    const payload = jwt.verify(token, JWT_SECRET);
    const isAdminUser = isAdminUsername(payload.username);
    const isManagerUser = !isAdminUser && isManagerUsername(payload.username);
    if (!isAdminUser && !(allowManager && isManagerUser)) {
      return res.status(403).json({ ok: false, error: 'Solo admin' });
    }
    const userId = payload.userId;
    if (userId != null && !Number.isNaN(Number(userId))) {
      const ur = await db.pool.query(
        'SELECT id, status FROM users WHERE id = $1 LIMIT 1',
        [userId]
      );
      if (!ur.rows.length) {
        return res.status(401).json({ ok: false, error: 'Usuario no encontrado' });
      }
      const st = String(ur.rows[0].status == null ? '' : ur.rows[0].status).trim().toLowerCase();
      if (st === 'suspended') {
        return res.status(403).json({ ok: false, error: 'Cuenta suspendida', code: 'SUSPENDED' });
      }
    }
    req.user = { ...payload, isAdmin: isAdminUser, isManager: isManagerUser };
    next();
  } catch (err) {
    return res.status(401).json({ ok: false, error: 'Token inválido' });
  }
  };
}
const authAdmin = makeAuth(false);
const authStaff = makeAuth(true);

// Rutas que puede usar un encargado (todo lo demas: trunk, proveedor, resellers, costos, depositos, etc. -> 403).
const MANAGER_ALLOWED = [
  ['GET',   /^\/customers\/?$/],
  ['POST',  /^\/customers\/?$/],
  ['GET',   /^\/customers\/\d+\/?$/],
  ['POST',  /^\/customers\/\d+\/topup\/?$/],
  ['PATCH', /^\/customers\/\d+\/balance\/?$/],
  ['PATCH', /^\/customers\/\d+\/password\/?$/],
  ['POST',  /^\/customers\/\d+\/status\/?$/],
  ['GET',   /^\/calls\/?$/],
];

async function managerGate(req, res, next) {
  if (!req.user || !req.user.isManager) return next();
  const allowed = MANAGER_ALLOWED.some(([m, re]) => m === req.method && re.test(req.path));
  if (!allowed) {
    console.warn(`[manager] BLOQUEADO ${req.user.username} ${req.method} ${req.path}`);
    return res.status(403).json({ ok: false, error: 'Sin permiso para esta sección' });
  }
  try {
    // Un encargado no puede crear cuentas con nombre de admin/encargado ni modificar cuentas admin/encargado (incluida la suya).
    if (req.method === 'POST' && /^\/customers\/?$/.test(req.path)) {
      const name = String(req.body?.username || '').trim();
      if (isAdminUsername(name) || isManagerUsername(name)) {
        return res.status(403).json({ ok: false, error: 'Nombre de usuario no permitido' });
      }
    }
    const m = req.path.match(/^\/customers\/(\d+)\/(topup|balance|password|status)\/?$/);
    if (m) {
      const t = await db.pool.query('SELECT username FROM users WHERE id = $1 LIMIT 1', [parseInt(m[1], 10)]);
      const target = t.rows[0]?.username;
      if (target && (isAdminUsername(target) || isManagerUsername(target))) {
        console.warn(`[manager] BLOQUEADO ${req.user.username} ${req.method} ${req.path} sobre cuenta privilegiada ${target}`);
        return res.status(403).json({ ok: false, error: 'No permitido sobre esta cuenta' });
      }
      console.log(`[manager] ${req.user.username} ${req.method} ${req.path} -> ${target || '(no existe)'} amount=${req.body?.amount_usd ?? req.body?.balance_usd ?? ''}`);
    } else if (req.method !== 'GET') {
      console.log(`[manager] ${req.user.username} ${req.method} ${req.path}`);
    }
  } catch (err) {
    console.error('[manager gate]', err.message);
    return res.status(500).json({ ok: false, error: 'Error de permisos' });
  }
  next();
}

router.use(authStaff);
router.use(managerGate);

// Crear cuenta de usuario (solo admin)
router.post('/customers', async (req, res) => {
  const bcrypt = require('bcryptjs');
  const crypto = require('crypto');
  const rawUsername = String(req.body?.username || '').trim();
  const rawPassword = String(req.body?.password || '').trim();
  const initialBalance = parseFloat(req.body?.initial_balance) || 0;

  if (!rawUsername || rawUsername.length < 2) {
    return res.status(400).json({ ok: false, error: 'Usuario debe tener al menos 2 caracteres' });
  }
  if (rawUsername.length > 64) {
    return res.status(400).json({ ok: false, error: 'Usuario demasiado largo (máximo 64 caracteres)' });
  }
  if (!rawPassword || rawPassword.length < 6) {
    return res.status(400).json({ ok: false, error: 'Contraseña debe tener al menos 6 caracteres' });
  }
  try {
    const exist = await db.pool.query(
      'SELECT id FROM users WHERE LOWER(username) = LOWER($1)', [rawUsername]
    );
    if (exist.rows.length > 0) {
      return res.status(409).json({ ok: false, error: 'Ese nombre de usuario ya existe' });
    }
    const passwordHash = await bcrypt.hash(rawPassword, 10);
    const result = await db.pool.query(
      'INSERT INTO users (username, password_hash, balance_usd) VALUES ($1, $2, $3) RETURNING id, username, balance_usd, created_at',
      [rawUsername, passwordHash, initialBalance > 0 ? initialBalance : 0]
    );
    const userId = result.rows[0].id;
    // Generar backup code
    const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%&*';
    const bytes = crypto.randomBytes(25);
    let backupCode = '';
    for (let i = 0; i < 25; i++) backupCode += CHARS[bytes[i] % CHARS.length];
    try {
      const backupCodeHash = await bcrypt.hash(backupCode, 10);
      await db.pool.query('UPDATE users SET backup_code_hash = $1 WHERE id = $2', [backupCodeHash, userId]);
    } catch {}
    // Si hay saldo inicial, registrar en payments para que no aparezca el aviso de "primera recarga"
    if (initialBalance > 0) {
      try {
        await db.pool.query(
          `INSERT INTO payments (user_id, amount_usd, method, reference) VALUES ($1, $2, $3, $4)`,
          [userId, initialBalance, 'admin', `Saldo inicial asignado por admin`]
        );
        await db.pool.query(
          `UPDATE users SET total_reloaded_usd = COALESCE(total_reloaded_usd, 0) + $1 WHERE id = $2`,
          [initialBalance, userId]
        );
      } catch (payErr) {
        console.error('[admin POST /customers] Error insertando payment inicial:', payErr.message);
      }
    }
    console.log(`[admin] Cuenta creada por admin: ${rawUsername} (id=${userId})`);
    res.status(201).json({ ok: true, user: result.rows[0], backupCode });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ ok: false, error: 'Ese nombre de usuario ya existe' });
    }
    console.error('[admin POST /customers]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// Listar clientes con búsqueda y paginación ligera
router.get('/customers', async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
  const page = Math.max(parseInt(req.query.page || '1', 10), 1);
  const pageSize = Math.max(Math.min(parseInt(req.query.pageSize || '20', 10), 100), 1);
  const offset = (page - 1) * pageSize;

  try {
    const params = [];
    let where = '1=1';
    if (q) {
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
      where = `(LOWER(u.username) LIKE $1 OR LOWER(COALESCE(p.company, '')) LIKE $2 OR LOWER(COALESCE(p.email, '')) LIKE $3)`;
    }
    params.push(pageSize, offset);
    const limitIdx = params.length - 1;
    const offsetIdx = params.length;

    const sql = `
      SELECT
        u.id,
        u.username,
        u.created_at,
        COALESCE(u.balance_usd, 0) AS balance_usd,
        COALESCE(u.status, 'active') AS status,
        p.company,
        p.first_name,
        p.last_name,
        p.email,
        p.country
      FROM users u
      LEFT JOIN user_profiles p ON p.user_id = u.id
      WHERE ${where}
      ORDER BY u.created_at DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `;

    const r = await db.pool.query(sql, params);
    res.json({ ok: true, customers: r.rows, page, pageSize });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// Detalle de un cliente
router.get('/customers/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ ok: false, error: 'ID inválido' });
  try {
    const r = await db.pool.query(
      `SELECT
        u.id,
        u.username,
        u.created_at,
        COALESCE(u.balance_usd, 0) AS balance_usd,
        COALESCE(u.status, 'active') AS status,
        p.account_number,
        p.company,
        p.first_name,
        p.last_name,
        p.telephone1,
        p.telephone2,
        p.email,
        p.address1,
        p.address2,
        p.city,
        p.province_state,
        p.zip_postal_code,
        p.country,
        p.timezone,
        p.fax_number
      FROM users u
      LEFT JOIN user_profiles p ON p.user_id = u.id
      WHERE u.id = $1`,
      [id]
    );
    if (!r.rows.length) return res.status(404).json({ ok: false, error: 'Cliente no encontrado' });

    const topups = await db.pool.query(
      `SELECT id, amount_usd, note, created_at
       FROM user_topups
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [id]
    );

    const oxapayInvoices = await db.pool.query(
      `SELECT o.id, o.track_id, o.amount_usd, o.status, o.created_at, o.paid_at,
              EXISTS (SELECT 1 FROM payments p WHERE p.reference = o.track_id) AS balance_credited
       FROM oxapay_invoices o
       WHERE o.user_id = $1
       ORDER BY o.created_at DESC
       LIMIT 50`,
      [id]
    );

    res.json({
      ok: true,
      customer: r.rows[0],
      topups: topups.rows,
      oxapay_invoices: oxapayInvoices.rows,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// Agregar saldo a un cliente (user_topups + users.balance_usd + payments para que el dashboard lo muestre)
router.post('/customers/:id/topup', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const amount = Number(req.body?.amount_usd || 0);
  const note = (req.body?.note || '').slice(0, 255);

  if (!id) return res.status(400).json({ ok: false, error: 'ID inválido' });
  if (!amount || amount <= 0) return res.status(400).json({ ok: false, error: 'Monto inválido' });

  try {
    await db.pool.query(
      `INSERT INTO user_topups (user_id, amount_usd, note)
       VALUES ($1, $2, $3)`,
      [id, amount, note || null]
    );
    await applyReloadWithLoyalty(id, amount);
    await db.pool.query(
      `INSERT INTO payments (user_id, amount_usd, method, reference)
       VALUES ($1, $2, $3, $4)`,
      [id, amount, 'admin_topup', note || null]
    );
    const r = await db.pool.query(
      `SELECT id, username, balance_usd, status FROM users WHERE id = $1`,
      [id]
    );
    if (!r.rows.length) return res.status(404).json({ ok: false, error: 'Cliente no encontrado' });
    res.status(201).json({ ok: true, customer: r.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// Fijar saldo a un valor exacto (corrección: no aplica bono de lealtad ni altera total_reloaded_usd).
router.patch('/customers/:id/balance', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const raw = req.body?.balance_usd;
  const newBal = Number(raw);
  const note = String(req.body?.note != null ? req.body.note : 'Ajuste manual admin').trim().slice(0, 240);

  if (!id) return res.status(400).json({ ok: false, error: 'ID inválido' });
  if (raw === undefined || raw === null || raw === '') {
    return res.status(400).json({ ok: false, error: 'Indica balance_usd (nuevo saldo)' });
  }
  if (!Number.isFinite(newBal) || newBal < 0) {
    return res.status(400).json({ ok: false, error: 'Saldo inválido (debe ser número ≥ 0)' });
  }

  try {
    const cur = await db.pool.query('SELECT id, balance_usd FROM users WHERE id = $1', [id]);
    if (!cur.rows.length) return res.status(404).json({ ok: false, error: 'Cliente no encontrado' });
    const prev = Number(cur.rows[0].balance_usd || 0);
    const fixed = Number(newBal.toFixed(4));
    const delta = Number((fixed - prev).toFixed(4));

    await db.pool.query('UPDATE users SET balance_usd = $1 WHERE id = $2', [fixed, id]);
    await db.pool.query(
      `INSERT INTO user_topups (user_id, amount_usd, note)
       VALUES ($1, $2, $3)`,
      [id, delta, `${note} | saldo: $${prev.toFixed(2)} → $${fixed.toFixed(2)}`]
    );
    // Misma condición que topup manual: fila en `payments` para ocultar aviso 24h y evitar auto-suspend
    if (delta > 0) {
      await db.pool.query(
        `INSERT INTO payments (user_id, amount_usd, method, reference)
         VALUES ($1, $2, $3, $4)`,
        [id, delta, 'admin_balance_set', `${note.slice(0, 120)} | Δ desde ajuste saldo`.slice(0, 255)]
      );
    }

    const r = await db.pool.query(
      `SELECT id, username, balance_usd, status FROM users WHERE id = $1`,
      [id]
    );
    res.json({
      ok: true,
      customer: r.rows[0],
      previous_balance_usd: prev,
      new_balance_usd: fixed,
      delta_usd: delta,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// Cambiar contraseña de cualquier cuenta (cliente normal, reseller o cliente de reseller). Solo admin.
router.patch('/customers/:id/password', async (req, res) => {
  const bcrypt = require('bcryptjs');
  const id = parseInt(req.params.id, 10);
  const rawPassword = String(req.body?.password || '').trim();

  if (!id) return res.status(400).json({ ok: false, error: 'ID inválido' });
  if (!rawPassword || rawPassword.length < 6) {
    return res.status(400).json({ ok: false, error: 'Contraseña debe tener al menos 6 caracteres' });
  }

  try {
    const passwordHash = await bcrypt.hash(rawPassword, 10);
    const r = await db.pool.query(
      `UPDATE users SET password_hash = $1 WHERE id = $2 RETURNING id, username`,
      [passwordHash, id]
    );
    if (!r.rows.length) return res.status(404).json({ ok: false, error: 'Usuario no encontrado' });
    res.json({ ok: true, user: r.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// Cambiar estado (active / suspended)
router.post('/customers/:id/status', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const status = String(req.body?.status || '').toLowerCase();
  if (!id) return res.status(400).json({ ok: false, error: 'ID inválido' });
  if (!['active', 'suspended'].includes(status)) {
    return res.status(400).json({ ok: false, error: 'Estado inválido' });
  }
  const skipAuto = status === 'active' ? 1 : 0;
  try {
    // $1/$2/$3 distintos: el adaptador SQLite convierte cada $n en ? y no soporta repetir el mismo índice.
    const r = await db.pool.query(
      `UPDATE users
       SET status = $1, skip_auto_suspend_no_payment = $3
       WHERE id = $2
       RETURNING id, username, balance_usd, status`,
      [status, id, skipAuto]
    );
    if (!r.rows.length) return res.status(404).json({ ok: false, error: 'Cliente no encontrado' });
    res.json({ ok: true, customer: r.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// Depósitos manuales pendientes (cripto): listar y confirmar para abonar saldo al cliente.
router.get('/pending-deposits', async (req, res) => {
  try {
    const r = await db.pool.query(
      `SELECT d.id, d.user_id, d.amount_usd, d.currency, d.network, d.tx_hash, d.status, d.created_at, u.username
       FROM pending_manual_deposits d
       JOIN users u ON u.id = d.user_id
       WHERE d.status = 'pending'
       ORDER BY d.created_at ASC`
    );
    res.json({ ok: true, deposits: r.rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// Invoices OxaPay (panel): ver track_id, estado y si el saldo ya subió en NovaDialer
router.get('/oxapay-invoices', async (req, res) => {
  try {
    const r = await db.pool.query(
      `SELECT o.id, o.user_id, o.track_id, o.amount_usd, o.status, o.created_at, o.paid_at,
              u.username,
              EXISTS (SELECT 1 FROM payments p WHERE p.reference = o.track_id) AS balance_credited
       FROM oxapay_invoices o
       JOIN users u ON u.id = o.user_id
       ORDER BY o.created_at DESC
       LIMIT 150`
    );
    res.json({ ok: true, invoices: r.rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// Tras verificar en el panel de OxaPay que el pago entró, acredita saldo si el webhook falló
/**
 * Clientes trunk SIP: whitelist lógica + plan de facturación (p. ej. tornillo_v1).
 * La IP es referencia; el firewall del servidor sigue siendo obligatorio para RTP/SIP desde el cliente.
 */
router.get('/sip-trunk-clients', async (req, res) => {
  try {
    const r = await db.pool.query(
      `SELECT t.id, t.sip_username, t.user_id, t.allowed_ip, t.billing_plan, t.active, t.notes, t.created_at,
              u.username
       FROM sip_trunk_clients t
       INNER JOIN users u ON u.id = t.user_id
       ORDER BY t.active DESC, t.sip_username ASC`
    );
    res.json({ ok: true, clients: r.rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

router.post('/sip-trunk-clients', async (req, res) => {
  const sipUsername = String(req.body?.sip_username || '').trim();
  const allowedIp = req.body?.allowed_ip != null ? String(req.body.allowed_ip).trim().slice(0, 64) : null;
  const billingPlan = String(req.body?.billing_plan || 'tornillo_v1').trim();
  const notes = req.body?.notes != null ? String(req.body.notes).trim().slice(0, 500) : null;
  let userId = parseInt(req.body?.user_id, 10);
  if (!sipUsername) return res.status(400).json({ ok: false, error: 'sip_username requerido' });
  if (!userId || Number.isNaN(userId)) {
    const d = await db.pool.query(
      'SELECT user_id FROM sip_devices WHERE sip_username = $1 AND status = 1 LIMIT 1',
      [sipUsername]
    );
    if (!d.rows.length) {
      return res.status(400).json({
        ok: false,
        error: 'No hay extensión SIP activa con ese usuario; créala primero en la cuenta del cliente.',
      });
    }
    userId = d.rows[0].user_id;
  }
  try {
    await db.pool.query(
      `INSERT INTO sip_trunk_clients (sip_username, user_id, allowed_ip, billing_plan, active, notes)
       VALUES ($1,$2,$3,$4,1,$5)
       ON CONFLICT (sip_username) DO UPDATE SET
         user_id = EXCLUDED.user_id,
         allowed_ip = EXCLUDED.allowed_ip,
         billing_plan = EXCLUDED.billing_plan,
         active = 1,
         notes = EXCLUDED.notes`,
      [sipUsername, userId, allowedIp || null, billingPlan, notes]
    );
    const r = await db.pool.query('SELECT * FROM sip_trunk_clients WHERE sip_username = $1', [sipUsername]);
    res.status(201).json({ ok: true, client: r.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

router.patch('/sip-trunk-clients/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ ok: false, error: 'ID inválido' });
  const activeRaw = req.body?.active;
  const active = activeRaw === true || activeRaw === 1 || activeRaw === '1' ? 1 : 0;
  try {
    const r = await db.pool.query(
      `UPDATE sip_trunk_clients SET active = $1 WHERE id = $2 RETURNING *`,
      [active, id]
    );
    if (!r.rows.length) return res.status(404).json({ ok: false, error: 'Registro no encontrado' });
    res.json({ ok: true, client: r.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

/**
 * Tronco de salida global: solo mystic-trunk. auto = mismo resultado (todas las extensiones → from-internal / mystic).
 */
router.get('/settings/global-outbound', async (req, res) => {
  try {
    const { getGlobalOutboundTrunk } = require('../appSettings');
    const global_outbound_trunk = await getGlobalOutboundTrunk();
    res.json({ ok: true, global_outbound_trunk });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

router.put('/settings/global-outbound', async (req, res) => {
  try {
    const { setGlobalOutboundTrunk } = require('../appSettings');
    const global_outbound_trunk = await setGlobalOutboundTrunk(req.body?.global_outbound_trunk);
    const { syncToAsterisk } = require('../asteriskSync');
    const asterisk_sync = await syncToAsterisk();
    res.json({ ok: true, global_outbound_trunk, asterisk_sync });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

/**
 * Mensaje de voz que escucha el cliente durante la llamada de verificación OTP.
 */
router.get('/settings/otp-voice-message', async (req, res) => {
  try {
    const { getOtpVoiceMessage } = require('../appSettings');
    const otp_voice_message = await getOtpVoiceMessage();
    res.json({ ok: true, otp_voice_message });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

router.put('/settings/otp-voice-message', async (req, res) => {
  try {
    const { setOtpVoiceMessage } = require('../appSettings');
    const otp_voice_message = await setOtpVoiceMessage(req.body?.otp_voice_message);
    res.json({ ok: true, otp_voice_message });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

/**
 * Fuerza outbound_trunk en BD (siempre mystic; no hay otro tronco).
 */
router.patch('/sip-outbound-trunk', async (req, res) => {
  const sipUsername = String(req.body?.sip_username || '').trim();
  const outbound = 'mystic';
  if (!sipUsername) return res.status(400).json({ ok: false, error: 'sip_username requerido' });
  try {
    const r = await db.pool.query(
      `UPDATE sip_devices SET outbound_trunk = $1, modified_at = CURRENT_TIMESTAMP
       WHERE sip_username = $2 AND status = 1
       RETURNING id, sip_username, outbound_trunk`,
      [outbound, sipUsername]
    );
    if (!r.rows.length) {
      return res.status(404).json({ ok: false, error: 'No hay SIP device activo con ese sip_username' });
    }
    const { syncToAsterisk } = require('../asteriskSync');
    const asterisk_sync = await syncToAsterisk();
    res.json({ ok: true, device: r.rows[0], asterisk_sync });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// =========================================================
// TRUNK SWITCHER: gestión del trunk SIP de salida desde panel
// =========================================================

/** GET /csp/trunk — devuelve config actual (sin password en claro) */
router.get('/trunk', async (req, res) => {
  try {
    const { getTrunkConfig } = require('../appSettings');
    const config = await getTrunkConfig();
    res.json({ ok: true, trunk: { ...config, password: config.password ? '••••••••' : '' } });
  } catch (err) {
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

/** PUT /csp/trunk — guarda credenciales y sincroniza al VPS inmediatamente */
router.put('/trunk', async (req, res) => {
  const { host, port, username, password, fromuser, name, register } = req.body || {};
  if (!host || !username) {
    return res.status(400).json({ ok: false, error: 'host y username son obligatorios' });
  }
  try {
    const { setTrunkConfig } = require('../appSettings');
    const { syncTrunkToAsterisk } = require('../asteriskSync');
    const saved = await setTrunkConfig({ host, port, username, password, fromuser, name, register });
    const sync  = await syncTrunkToAsterisk(saved);
    res.json({
      ok: true,
      trunk: { ...saved, password: saved.password ? '••••••••' : '' },
      sync,
      message: sync.ok
        ? `Trunk "${saved.name}" aplicado en Asterisk correctamente.`
        : `Config guardada. Sync al VPS falló: ${sync.detail || 'revisa el agente'}`,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

/** POST /csp/trunk/test — prueba la conexión sin guardar */
router.post('/trunk/test', async (req, res) => {
  const { host, port, username } = req.body || {};
  if (!host || !username) {
    return res.status(400).json({ ok: false, error: 'host y username requeridos para el test' });
  }
  try {
    const { syncTrunkToAsterisk } = require('../asteriskSync');
    const { getTrunkConfig } = require('../appSettings');
    const current = await getTrunkConfig();
    // Test: sync temporal con los datos nuevos (si el VPS responde OK el host es alcanzable)
    const testConfig = { ...current, host, port: port || '5060', username };
    const result = await syncTrunkToAsterisk(testConfig);
    res.json({
      ok: result.ok,
      message: result.ok ? 'VPS alcanzable y trunk actualizado correctamente.' : `Error: ${result.detail || result.reason || 'VPS no responde'}`,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

router.post('/oxapay-invoices/credit', async (req, res) => {
  const trackId = String(req.body?.track_id || '').trim();
  if (!trackId) return res.status(400).json({ ok: false, error: 'track_id requerido' });
  try {
    const result = await creditOxapayTrack(trackId, { markPaid: true });
    if (!result.ok) {
      const status = result.code === 'not_found' ? 404 : 400;
      return res.status(status).json({ ok: false, error: result.message || result.code });
    }
    const u = await db.pool.query(
      `SELECT id, username, balance_usd FROM users WHERE id = $1`,
      [result.userId]
    );
    res.json({
      ok: true,
      message: result.code === 'already_credited' ? 'Este invoice ya estaba acreditado al saldo' : 'Saldo acreditado',
      credited: result.code === 'credited',
      already_credited: result.code === 'already_credited',
      amount: result.amount,
      user_id: result.userId,
      customer: u.rows[0] || null,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

router.post('/pending-deposits/:id/confirm', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ ok: false, error: 'ID inválido' });
  try {
    const dep = await db.pool.query(
      'SELECT id, user_id, amount_usd FROM pending_manual_deposits WHERE id = $1 AND status = $2',
      [id, 'pending']
    );
    if (!dep.rows.length) return res.status(404).json({ ok: false, error: 'Depósito no encontrado o ya procesado' });
    const { user_id, amount_usd } = dep.rows[0];
    await applyReloadWithLoyalty(user_id, amount_usd);
    await db.pool.query(
      `INSERT INTO payments (user_id, amount_usd, method, reference) VALUES ($1, $2, $3, $4)`,
      [user_id, amount_usd, 'manual_crypto', 'Depósito manual confirmado']
    );
    await db.pool.query(
      `UPDATE pending_manual_deposits SET status = 'confirmed', confirmed_at = CURRENT_TIMESTAMP WHERE id = $1`,
      [id]
    );
    res.json({ ok: true, message: 'Saldo abonado correctamente' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// GET /api/admin/calls — CDR global de todos los usuarios (solo admin)
router.get('/calls', authStaff, async (req, res) => {
  try {
    const limit  = Math.min(200, Math.max(1, parseInt(req.query.limit  || '100', 10)));
    const offset = Math.max(0, parseInt(req.query.offset || '0', 10));
    const user   = req.query.user   ? String(req.query.user).trim()   : null;
    const dest   = req.query.dest   ? String(req.query.dest).trim()   : null;
    const days   = req.query.days   ? Math.min(365, Math.max(1, parseInt(req.query.days, 10))) : null;

    const conditions = [];
    const params     = [];

    if (user) {
      params.push(`%${user}%`);
      conditions.push(`(c.sip_username ILIKE $${params.length} OR u.username ILIKE $${params.length})`);
    }
    if (dest) {
      params.push(`%${dest}%`);
      conditions.push(`c.phone ILIKE $${params.length}`);
    }
    if (days) {
      const isSqlite = process.env.USE_SQLITE === '1';
      const expr = isSqlite
        ? `c.created_at >= datetime('now', '-' || $${params.length + 1} || ' days')`
        : `c.created_at >= CURRENT_TIMESTAMP - ($${params.length + 1}::integer * INTERVAL '1 day')`;
      params.push(days);
      conditions.push(expr);
    }

    const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';

    params.push(limit);
    params.push(offset);

    const sql = `
      SELECT c.id, c.created_at, c.sip_username, u.username,
             c.phone AS destination, c.duration, c.credit_used,
             c.disposition, c.caller_id, c.billable_seconds
      FROM calls c
      LEFT JOIN users u ON u.id = c.user_id
      ${where}
      ORDER BY c.created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
    `;

    const r     = await db.pool.query(sql, params);
    const total = await db.pool.query(
      `SELECT COUNT(*) AS cnt FROM calls c LEFT JOIN users u ON u.id = c.user_id ${where}`,
      params.slice(0, params.length - 2)
    );

    res.json({ ok: true, rows: r.rows, total: parseInt(total.rows[0]?.cnt || '0', 10) });
  } catch (err) {
    console.error('[admin/calls]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// ─── RESELLERS ───────────────────────────────────────────────────────────────

// GET /api/admin/resellers — lista todos los resellers con saldo, CDR y rentabilidad
router.get('/resellers', authAdmin, async (req, res) => {
  try {
    const isSqlite = process.env.USE_SQLITE === '1';
    const monthFilter = isSqlite
      ? `strftime('%Y-%m', c.created_at) = strftime('%Y-%m', 'now')`
      : `c.created_at >= date_trunc('month', CURRENT_TIMESTAMP)`;
    const r = await db.pool.query(`
      SELECT u.id, u.username, u.balance_usd, u.status, u.created_at,
             u.reseller_rate_usd_per_min, u.total_reloaded_usd, u.reseller_background_url,
             u.reseller_trunk_host, u.reseller_trunk_port, u.reseller_trunk_username,
             u.reseller_trunk_fromuser, u.reseller_trunk_name,
             (u.reseller_trunk_password IS NOT NULL AND u.reseller_trunk_password != '') AS reseller_trunk_has_password,
             COUNT(c.id) AS total_calls,
             COALESCE(SUM(c.credit_used), 0)         AS total_charged_usd,
             COALESCE(SUM(c.billable_seconds), 0)    AS total_billable_seconds,
             COALESCE(SUM(CASE WHEN ${monthFilter} THEN c.credit_used      ELSE 0 END), 0) AS monthly_charged_usd,
             COALESCE(SUM(CASE WHEN ${monthFilter} THEN c.billable_seconds ELSE 0 END), 0) AS monthly_billable_seconds
      FROM users u
      LEFT JOIN calls c ON c.user_id = u.id
      WHERE u.reseller_rate_usd_per_min IS NOT NULL
      GROUP BY u.id
      ORDER BY u.created_at DESC
    `);
    const providerCost = Number(process.env.PROVIDER_COST_USD_PER_MIN || '0.25');
    const resellers = r.rows.map(row => {
      const charged  = Number(row.total_charged_usd || 0);
      const bsec     = Number(row.total_billable_seconds || 0);
      const cost     = (bsec / 60) * providerCost;
      const profit   = charged - cost;
      const mCharged = Number(row.monthly_charged_usd || 0);
      const mBsec    = Number(row.monthly_billable_seconds || 0);
      const mCost    = (mBsec / 60) * providerCost;
      const mProfit  = mCharged - mCost;
      return {
        ...row,
        total_charged_usd: Number(charged.toFixed(4)),
        estimated_cost_usd: Number(cost.toFixed(4)),
        profit_usd: Number(profit.toFixed(4)),
        monthly_charged_usd: Number(mCharged.toFixed(4)),
        monthly_cost_usd: Number(mCost.toFixed(4)),
        monthly_profit_usd: Number(mProfit.toFixed(4)),
      };
    });
    res.json({ ok: true, resellers, provider_cost_per_min: providerCost });
  } catch (err) {
    console.error('[admin/resellers]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// POST /api/admin/resellers — asignar tarifa reseller a un usuario existente
router.post('/resellers', authAdmin, async (req, res) => {
  const { user_id, rate_usd_per_min } = req.body || {};
  const userId = parseInt(user_id, 10);
  const rate = Number(rate_usd_per_min);
  if (!userId || !rate || rate <= 0) {
    return res.status(400).json({ ok: false, error: 'user_id y rate_usd_per_min requeridos' });
  }
  try {
    const u = await db.pool.query('SELECT id, username FROM users WHERE id = $1 LIMIT 1', [userId]);
    if (!u.rows.length) return res.status(404).json({ ok: false, error: 'Usuario no encontrado' });
    await db.pool.query(
      'UPDATE users SET reseller_rate_usd_per_min = $1 WHERE id = $2',
      [rate, userId]
    );
    console.log(`[admin] reseller asignado: userId=${userId} rate=${rate}`);
    res.json({ ok: true, user_id: userId, username: u.rows[0].username, rate_usd_per_min: rate });
  } catch (err) {
    console.error('[admin/resellers POST]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// PUT /api/admin/resellers/:userId/background — asignar/quitar imagen de fondo del panel (se hereda a sus clientes)
router.put('/resellers/:userId/background', authAdmin, async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  if (!userId) return res.status(400).json({ ok: false, error: 'userId inválido' });
  const backgroundUrl = String(req.body?.background_url || '').trim();
  if (backgroundUrl.length > 500) {
    return res.status(400).json({ ok: false, error: 'URL demasiado larga (máximo 500 caracteres)' });
  }
  try {
    const u = await db.pool.query('SELECT id, username, reseller_rate_usd_per_min FROM users WHERE id = $1 LIMIT 1', [userId]);
    if (!u.rows.length) return res.status(404).json({ ok: false, error: 'Usuario no encontrado' });
    if (u.rows[0].reseller_rate_usd_per_min == null) {
      return res.status(400).json({ ok: false, error: 'Ese usuario no es reseller' });
    }
    await db.pool.query(
      'UPDATE users SET reseller_background_url = $1 WHERE id = $2',
      [backgroundUrl || null, userId]
    );
    res.json({ ok: true, user_id: userId, background_url: backgroundUrl || null });
  } catch (err) {
    console.error('[admin/resellers background]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// PUT /api/admin/resellers/:userId/trunk — asignar/quitar trunk SIP de salida propio (se hereda a sus clientes).
// Deja host vacío para quitarlo y que vuelva a usar el trunk global (mystic).
router.put('/resellers/:userId/trunk', authAdmin, async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  if (!userId) return res.status(400).json({ ok: false, error: 'userId inválido' });
  const { host, port, username, password, fromuser, name } = req.body || {};
  const hostStr = String(host || '').trim();
  const usernameStr = String(username || '').trim();
  try {
    const u = await db.pool.query('SELECT id, reseller_rate_usd_per_min, reseller_trunk_password FROM users WHERE id = $1 LIMIT 1', [userId]);
    if (!u.rows.length) return res.status(404).json({ ok: false, error: 'Usuario no encontrado' });
    if (u.rows[0].reseller_rate_usd_per_min == null) {
      return res.status(400).json({ ok: false, error: 'Ese usuario no es reseller' });
    }
    if (!hostStr) {
      // Quitar trunk custom: vuelve a usar el trunk global
      await db.pool.query(
        `UPDATE users SET reseller_trunk_host = NULL, reseller_trunk_port = NULL, reseller_trunk_username = NULL,
                reseller_trunk_password = NULL, reseller_trunk_fromuser = NULL, reseller_trunk_name = NULL
         WHERE id = $1`,
        [userId]
      );
      const { syncToAsterisk } = require('../asteriskSync');
      const asterisk_sync = await syncToAsterisk();
      return res.json({ ok: true, cleared: true, asterisk_sync });
    }
    if (!usernameStr) {
      return res.status(400).json({ ok: false, error: 'username es obligatorio si defines host' });
    }
    const passwordToSet = (password != null && String(password).trim() !== '')
      ? String(password).trim()
      : u.rows[0].reseller_trunk_password;
    await db.pool.query(
      `UPDATE users SET reseller_trunk_host = $1, reseller_trunk_port = $2, reseller_trunk_username = $3,
              reseller_trunk_password = $4, reseller_trunk_fromuser = $5, reseller_trunk_name = $6
       WHERE id = $7`,
      [hostStr, String(port || '5060').trim(), usernameStr, passwordToSet || null, String(fromuser || usernameStr).trim(), String(name || hostStr).trim(), userId]
    );
    const { syncToAsterisk } = require('../asteriskSync');
    const asterisk_sync = await syncToAsterisk();
    res.json({ ok: true, cleared: false, asterisk_sync });
  } catch (err) {
    console.error('[admin/resellers trunk]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// DELETE /api/admin/resellers/:userId — quitar tarifa reseller (vuelve a cliente normal)
router.delete('/resellers/:userId', authAdmin, async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  if (!userId) return res.status(400).json({ ok: false, error: 'userId inválido' });
  try {
    await db.pool.query('UPDATE users SET reseller_rate_usd_per_min = NULL WHERE id = $1', [userId]);
    res.json({ ok: true, message: 'Tarifa reseller eliminada — usuario vuelve a tarifa estándar' });
  } catch (err) {
    console.error('[admin/resellers DELETE]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// GET /api/admin/resellers/:userId/calls — CDR del reseller
router.get('/resellers/:userId/calls', authAdmin, async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  const limit = Math.min(parseInt(req.query.limit || '50', 10), 200);
  const offset = parseInt(req.query.offset || '0', 10);
  if (!userId) return res.status(400).json({ ok: false, error: 'userId inválido' });
  try {
    const r = await db.pool.query(
      `SELECT id, customer, phone, status, duration, credit_used, disposition,
              billable_seconds, billing_plan, caller_id, created_at
       FROM calls WHERE user_id = $1
       ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      [userId, limit, offset]
    );
    const total = await db.pool.query('SELECT COUNT(*) AS cnt FROM calls WHERE user_id = $1', [userId]);
    res.json({ ok: true, calls: r.rows, total: parseInt(total.rows[0]?.cnt || '0', 10) });
  } catch (err) {
    console.error('[admin/resellers calls]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// ── BILLING FIX: ver y compensar saldo bloqueado por el bug de reserve-at-authorize ──────────
// GET  /api/csp/billing-fix/affected  → lista usuarios con sesiones reserved (balance bloqueado)
// POST /api/csp/billing-fix/apply     → acredita exactamente lo bloqueado a cada afectado

router.get('/billing-fix/affected', authAdmin, async (req, res) => {
  try {
    // Sesiones que quedaron 'reserved' (el authorize descontó pero finalize/cleanup aún no devolvió)
    // Solo las creadas después del deploy buggy (últimas 24h como ventana segura)
    const r = await db.pool.query(`
      SELECT
        u.id          AS user_id,
        u.username,
        u.balance_usd AS balance_actual,
        COUNT(cbs.id)         AS sesiones_bloqueadas,
        SUM(cbs.reserved_usd) AS total_bloqueado_usd
      FROM call_billing_sessions cbs
      JOIN users u ON u.id = cbs.user_id
      WHERE cbs.status = 'reserved'
        AND cbs.created_at > NOW() - INTERVAL '24 hours'
      GROUP BY u.id, u.username, u.balance_usd
      ORDER BY total_bloqueado_usd DESC
    `);
    res.json({
      ok: true,
      affected: r.rows,
      total_users: r.rows.length,
      total_usd_blocked: r.rows.reduce((s, x) => s + Number(x.total_bloqueado_usd || 0), 0).toFixed(4),
    });
  } catch (err) {
    console.error('[billing-fix/affected]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

router.post('/billing-fix/apply', authAdmin, async (req, res) => {
  try {
    await db.pool.query('BEGIN');

    // Traer todas las sesiones reserved de las últimas 24h
    const sessions = await db.pool.query(`
      SELECT id, user_id, reserved_usd
      FROM call_billing_sessions
      WHERE status = 'reserved'
        AND created_at > NOW() - INTERVAL '24 hours'
    `);

    let credited = 0;
    let usersFixed = new Set();

    for (const sess of sessions.rows) {
      const amount = Number(sess.reserved_usd || 0);
      if (amount <= 0) continue;

      // Devolver el saldo bloqueado
      await db.pool.query(
        'UPDATE users SET balance_usd = balance_usd + $1 WHERE id = $2',
        [amount, sess.user_id]
      );

      // Marcar sesión como compensada para no procesarla dos veces
      await db.pool.query(
        `UPDATE call_billing_sessions
         SET status = 'finalized', billed_usd = 0, disposition = 'BILLING_FIX_REFUND', finalized_at = NOW()
         WHERE id = $1`,
        [sess.id]
      );

      credited += amount;
      usersFixed.add(sess.user_id);
    }

    await db.pool.query('COMMIT');

    console.log(`[billing-fix/apply] Compensación aplicada: ${usersFixed.size} usuarios, $${credited.toFixed(4)} USD devueltos`);
    res.json({
      ok: true,
      users_fixed: usersFixed.size,
      total_credited_usd: credited.toFixed(4),
      sessions_processed: sessions.rows.length,
    });
  } catch (err) {
    try { await db.pool.query('ROLLBACK'); } catch {}
    console.error('[billing-fix/apply]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

/* ── GET /admin/live-sessions — sesiones activas en tiempo real ── */
router.get('/live-sessions', authAdmin, async (req, res) => {
  try {
    const result = await db.pool.query(
      `SELECT cbs.id, cbs.destination, cbs.rate_usd, cbs.reserved_usd,
              cbs.created_at, cbs.status, u.username
       FROM call_billing_sessions cbs
       JOIN users u ON u.id = cbs.user_id
       WHERE cbs.status = 'reserved'
       ORDER BY cbs.created_at DESC
       LIMIT 30`
    );
    res.json({ sessions: result.rows || [] });
  } catch (err) {
    res.status(500).json({ sessions: [], error: safeError(err) });
  }
});

// ───────────────────────── Seguridad: IPs de login y bloqueo SIP por IP ─────────────────────────

const IP_RE = /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/;
function validIpv4(v) {
  if (!IP_RE.test(v)) return false;
  const [ip, mask] = v.split('/');
  if (ip.split('.').some((o) => Number(o) > 255)) return false;
  return mask === undefined || Number(mask) <= 32;
}

// Cuentas que entraron desde varias IPs, candidatos a cuenta compartida, más últimos logins y bloqueos SIP
router.get('/security/login-alerts', async (req, res) => {
  const { toMs } = require('../sessions');
  const hours = Math.min(Math.max(parseInt(req.query.hours || '24', 10) || 24, 1), 24 * 30);
  const minIps = Math.min(Math.max(parseInt(req.query.min_ips || '3', 10) || 3, 2), 50);
  const since = Date.now() - hours * 3600000;
  try {
    const ev = await db.pool.query(
      'SELECT id, user_id, username, ip, user_agent, created_at FROM login_events ORDER BY id DESC LIMIT 20000'
    );
    const users = await db.pool.query('SELECT id, username, status, sip_allowed_ip FROM users');
    const byId = new Map(users.rows.map((u) => [Number(u.id), u]));
    const agg = new Map();
    for (const e of ev.rows) {
      const t = toMs(e.created_at);
      if (t < since) continue;
      const uid = Number(e.user_id);
      const u = byId.get(uid);
      if (!u || isAdminUsername(u.username) || isManagerUsername(u.username)) continue;
      let a = agg.get(uid);
      if (!a) { a = { user_id: uid, username: u.username, status: u.status, sip_allowed_ip: u.sip_allowed_ip || null, logins: 0, last_login: t, last_ip: e.ip, ips: new Map() }; agg.set(uid, a); }
      a.logins += 1;
      if (t > a.last_login) { a.last_login = t; a.last_ip = e.ip; }
      const cur = a.ips.get(e.ip) || { ip: e.ip, count: 0, last: 0 };
      cur.count += 1; if (t > cur.last) cur.last = t;
      a.ips.set(e.ip, cur);
    }
    const all = [...agg.values()].map((a) => ({
      user_id: a.user_id, username: a.username, status: a.status, sip_allowed_ip: a.sip_allowed_ip,
      logins: a.logins, distinct_ips: a.ips.size,
      last_login: new Date(a.last_login).toISOString(), last_ip: a.last_ip,
      ips: [...a.ips.values()].sort((x, y) => y.last - x.last).map((i) => ({ ip: i.ip, count: i.count, last: new Date(i.last).toISOString() })),
    }));
    const alerts = all.filter((a) => a.distinct_ips >= minIps).sort((x, y) => y.distinct_ips - x.distinct_ips || y.logins - x.logins);
    const recent = ev.rows.slice(0, 60).map((e) => ({
      username: e.username, ip: e.ip, user_agent: e.user_agent || '', at: new Date(toMs(e.created_at)).toISOString(),
    }));
    const locks = users.rows.filter((u) => u.sip_allowed_ip).map((u) => ({ user_id: Number(u.id), username: u.username, sip_allowed_ip: u.sip_allowed_ip }));
    res.json({ ok: true, hours, min_ips: minIps, alerts, recent, locks });
  } catch (err) {
    console.error('[admin] login-alerts:', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// Fijar (o quitar) la única IP desde la que una cuenta puede registrar/usar su teléfono SIP
router.put('/security/sip-lock', async (req, res) => {
  const userId = parseInt(req.body?.user_id, 10);
  const raw = req.body?.ip == null ? '' : String(req.body.ip).trim();
  if (!userId) return res.status(400).json({ ok: false, error: 'Falta user_id' });
  if (raw && !validIpv4(raw)) return res.status(400).json({ ok: false, error: 'IP no válida. Usa formato 203.0.113.5 (o con máscara 203.0.113.0/24).' });
  try {
    const u = await db.pool.query('SELECT id, username FROM users WHERE id = $1', [userId]);
    if (!u.rows.length) return res.status(404).json({ ok: false, error: 'Usuario no encontrado' });
    await db.pool.query('UPDATE users SET sip_allowed_ip = $1 WHERE id = $2', [raw || null, userId]);
    let asterisk_sync = null;
    try { asterisk_sync = await require('../asteriskSync').syncToAsterisk(); } catch (e) { asterisk_sync = { ok: false, detail: e.message }; }
    res.json({ ok: true, user_id: userId, username: u.rows[0].username, sip_allowed_ip: raw || null, asterisk_sync });
  } catch (err) {
    console.error('[admin] sip-lock:', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

module.exports = router;


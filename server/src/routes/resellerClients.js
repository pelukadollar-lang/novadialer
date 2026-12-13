/**
 * resellerClients.js — Un reseller (usuario con reseller_rate_usd_per_min asignada)
 * puede crear, ver y editar SOLO sus propios clientes (parent_reseller_id = su id).
 *
 * Saldo de clientes: el reseller puede transferirles saldo desde SU PROPIO balance
 * (recargado por él vía OxaPay/Crypto — el dinero llega al merchant OxaPay del admin,
 * igual que cualquier otra recarga). Nunca se crea saldo de la nada: /:id/topup
 * descuenta del balance del reseller y lo suma al del cliente en una transacción atómica.
 * El admin, aparte, sigue pudiendo acreditar saldo libremente (ver /api/csp/customers/:id/topup en admin.js).
 */
const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const db = require('../db');
const { safeError } = require('../config');
const { authUserMiddleware } = require('../middleware/authUser');

const isSqlite = process.env.USE_SQLITE === '1';
function forUpdate() { return isSqlite ? '' : ' FOR UPDATE'; }

router.use(authUserMiddleware);

/** Verifica que el usuario autenticado sea reseller (tenga tarifa asignada); si no, 403 */
async function requireReseller(req, res, next) {
  try {
    const r = await db.pool.query(
      'SELECT reseller_rate_usd_per_min FROM users WHERE id = $1 LIMIT 1',
      [req.user.userId]
    );
    if (!r.rows.length || r.rows[0].reseller_rate_usd_per_min == null) {
      return res.status(403).json({ ok: false, error: 'Solo cuentas reseller pueden gestionar clientes' });
    }
    next();
  } catch (err) {
    console.error('[resellerClients] requireReseller', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
}

router.use(requireReseller);

// GET /api/reseller-clients — lista de clientes creados por este reseller (solo lectura, sin password)
router.get('/', async (req, res) => {
  try {
    const r = await db.pool.query(
      `SELECT id, username, balance_usd, status, created_at
       FROM users
       WHERE parent_reseller_id = $1
       ORDER BY created_at DESC`,
      [req.user.userId]
    );
    res.json({ ok: true, clients: r.rows });
  } catch (err) {
    console.error('[resellerClients GET]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// POST /api/reseller-clients — crea un cliente propio. Nace con balance $0; solo el admin puede acreditarle saldo.
router.post('/', async (req, res) => {
  const rawUsername = String(req.body?.username || '').trim();
  const rawPassword = String(req.body?.password || '').trim();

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
    const exist = await db.pool.query('SELECT id FROM users WHERE LOWER(username) = LOWER($1)', [rawUsername]);
    if (exist.rows.length > 0) {
      return res.status(409).json({ ok: false, error: 'Ese nombre de usuario ya existe' });
    }
    const passwordHash = await bcrypt.hash(rawPassword, 10);
    const result = await db.pool.query(
      `INSERT INTO users (username, password_hash, balance_usd, parent_reseller_id)
       VALUES ($1, $2, 0, $3)
       RETURNING id, username, balance_usd, status, created_at`,
      [rawUsername, passwordHash, req.user.userId]
    );
    res.status(201).json({ ok: true, client: result.rows[0] });
  } catch (err) {
    console.error('[resellerClients POST]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// POST /api/reseller-clients/:id/status — reseller suspende/reactiva SOLO sus propios clientes.
router.post('/:id/status', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const status = String(req.body?.status || '').toLowerCase();
  if (!id) return res.status(400).json({ ok: false, error: 'ID inválido' });
  if (!['active', 'suspended'].includes(status)) {
    return res.status(400).json({ ok: false, error: 'Estado inválido' });
  }
  const skipAuto = status === 'active' ? 1 : 0;
  try {
    const r = await db.pool.query(
      `UPDATE users
       SET status = $1, skip_auto_suspend_no_payment = $4
       WHERE id = $2 AND parent_reseller_id = $3
       RETURNING id, username, balance_usd, status`,
      [status, id, req.user.userId, skipAuto]
    );
    if (!r.rows.length) {
      return res.status(404).json({ ok: false, error: 'Cliente no encontrado o no te pertenece' });
    }
    res.json({ ok: true, client: r.rows[0] });
  } catch (err) {
    console.error('[resellerClients status]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// POST /api/reseller-clients/:id/topup — el reseller transfiere saldo PROPIO a un cliente suyo.
// Descuenta amount_usd del balance del reseller y lo acredita al cliente (transacción atómica).
router.post('/:id/topup', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const amount = Number(req.body?.amount_usd || 0);
  const note = String(req.body?.note || '').trim().slice(0, 255);

  if (!id) return res.status(400).json({ ok: false, error: 'ID inválido' });
  if (!amount || amount <= 0) return res.status(400).json({ ok: false, error: 'Monto inválido' });

  try {
    if (!isSqlite) await db.pool.query('BEGIN');

    const clientRow = await db.pool.query(
      `SELECT id, username, balance_usd FROM users WHERE id = $1 AND parent_reseller_id = $2${forUpdate()}`,
      [id, req.user.userId]
    );
    if (!clientRow.rows.length) {
      if (!isSqlite) await db.pool.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: 'Cliente no encontrado o no te pertenece' });
    }

    const resellerRow = await db.pool.query(
      `SELECT username, COALESCE(balance_usd, 0) AS balance_usd FROM users WHERE id = $1${forUpdate()}`,
      [req.user.userId]
    );
    const resellerBalance = Number(resellerRow.rows[0]?.balance_usd || 0);
    if (resellerBalance < amount) {
      if (!isSqlite) await db.pool.query('ROLLBACK');
      return res.status(400).json({
        ok: false,
        error: `Saldo insuficiente. Tu balance disponible es $${resellerBalance.toFixed(2)}. Recarga primero en Billing.`,
      });
    }

    await db.pool.query('UPDATE users SET balance_usd = balance_usd - $1 WHERE id = $2', [amount, req.user.userId]);
    await db.pool.query('UPDATE users SET balance_usd = COALESCE(balance_usd, 0) + $1 WHERE id = $2', [amount, id]);

    const resellerUsername = resellerRow.rows[0]?.username || 'reseller';
    const clientUsername = clientRow.rows[0].username;

    await db.pool.query(
      `INSERT INTO user_topups (user_id, amount_usd, note) VALUES ($1, $2, $3)`,
      [id, amount, `Recarga de tu proveedor (${resellerUsername})${note ? ': ' + note : ''}`]
    );
    await db.pool.query(
      `INSERT INTO user_topups (user_id, amount_usd, note) VALUES ($1, $2, $3)`,
      [req.user.userId, -amount, `Transferencia a cliente ${clientUsername}${note ? ': ' + note : ''}`]
    );
    // Registrar en `payments` para que el cliente no reciba aviso de 24h ni auto-suspend por falta de pago.
    await db.pool.query(
      `INSERT INTO payments (user_id, amount_usd, method, reference) VALUES ($1, $2, $3, $4)`,
      [id, amount, 'reseller_topup', `De ${resellerUsername}`.slice(0, 255)]
    );

    if (!isSqlite) await db.pool.query('COMMIT');

    const r = await db.pool.query('SELECT id, username, balance_usd, status FROM users WHERE id = $1', [id]);
    const rr = await db.pool.query('SELECT balance_usd FROM users WHERE id = $1', [req.user.userId]);
    res.json({ ok: true, client: r.rows[0], reseller_balance_usd: Number(rr.rows[0]?.balance_usd || 0) });
  } catch (err) {
    if (!isSqlite) { try { await db.pool.query('ROLLBACK'); } catch {} }
    console.error('[resellerClients topup]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// PATCH /api/reseller-clients/:id/balance — el reseller fija el saldo de un cliente suyo a un monto exacto.
// Si el nuevo saldo es mayor, la diferencia se descuenta del balance del reseller.
// Si es menor, la diferencia se devuelve al balance del reseller. Nunca se crea saldo de la nada.
router.patch('/:id/balance', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const raw = req.body?.balance_usd;
  const newBal = Number(raw);
  const note = String(req.body?.note || '').trim().slice(0, 200);

  if (!id) return res.status(400).json({ ok: false, error: 'ID inválido' });
  if (raw === undefined || raw === null || raw === '') {
    return res.status(400).json({ ok: false, error: 'Indica balance_usd (nuevo saldo)' });
  }
  if (!Number.isFinite(newBal) || newBal < 0) {
    return res.status(400).json({ ok: false, error: 'Saldo inválido (debe ser número ≥ 0)' });
  }

  try {
    if (!isSqlite) await db.pool.query('BEGIN');

    const clientRow = await db.pool.query(
      `SELECT id, username, COALESCE(balance_usd, 0) AS balance_usd
       FROM users WHERE id = $1 AND parent_reseller_id = $2${forUpdate()}`,
      [id, req.user.userId]
    );
    if (!clientRow.rows.length) {
      if (!isSqlite) await db.pool.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: 'Cliente no encontrado o no te pertenece' });
    }

    const resellerRow = await db.pool.query(
      `SELECT username, COALESCE(balance_usd, 0) AS balance_usd FROM users WHERE id = $1${forUpdate()}`,
      [req.user.userId]
    );

    const prev = Number(clientRow.rows[0].balance_usd || 0);
    const fixed = Number(newBal.toFixed(4));
    const delta = Number((fixed - prev).toFixed(4));
    const resellerUsername = resellerRow.rows[0]?.username || 'reseller';
    const clientUsername = clientRow.rows[0].username;

    if (delta > 0) {
      const resellerBalance = Number(resellerRow.rows[0]?.balance_usd || 0);
      if (resellerBalance < delta) {
        if (!isSqlite) await db.pool.query('ROLLBACK');
        return res.status(400).json({
          ok: false,
          error: `Saldo insuficiente para subir a $${fixed.toFixed(2)}. Necesitas $${delta.toFixed(2)} y tu balance disponible es $${resellerBalance.toFixed(2)}.`,
        });
      }
      await db.pool.query('UPDATE users SET balance_usd = balance_usd - $1 WHERE id = $2', [delta, req.user.userId]);
    } else if (delta < 0) {
      await db.pool.query('UPDATE users SET balance_usd = COALESCE(balance_usd, 0) + $1 WHERE id = $2', [-delta, req.user.userId]);
    }

    await db.pool.query('UPDATE users SET balance_usd = $1 WHERE id = $2', [fixed, id]);

    if (delta !== 0) {
      await db.pool.query(
        `INSERT INTO user_topups (user_id, amount_usd, note) VALUES ($1, $2, $3)`,
        [id, delta, `Saldo fijado por tu proveedor (${resellerUsername}): $${prev.toFixed(2)} → $${fixed.toFixed(2)}${note ? ' | ' + note : ''}`]
      );
      await db.pool.query(
        `INSERT INTO user_topups (user_id, amount_usd, note) VALUES ($1, $2, $3)`,
        [req.user.userId, -delta, `Ajuste de saldo de cliente ${clientUsername}: $${prev.toFixed(2)} → $${fixed.toFixed(2)}${note ? ' | ' + note : ''}`]
      );
      if (delta > 0) {
        // Igual que el topup: evita aviso de 24h / auto-suspend del cliente.
        await db.pool.query(
          `INSERT INTO payments (user_id, amount_usd, method, reference) VALUES ($1, $2, $3, $4)`,
          [id, delta, 'reseller_balance_set', `De ${resellerUsername}`.slice(0, 255)]
        );
      }
    }

    if (!isSqlite) await db.pool.query('COMMIT');

    const r = await db.pool.query('SELECT id, username, balance_usd, status FROM users WHERE id = $1', [id]);
    const rr = await db.pool.query('SELECT balance_usd FROM users WHERE id = $1', [req.user.userId]);
    res.json({
      ok: true,
      client: r.rows[0],
      previous_balance_usd: prev,
      new_balance_usd: fixed,
      delta_usd: delta,
      reseller_balance_usd: Number(rr.rows[0]?.balance_usd || 0),
    });
  } catch (err) {
    if (!isSqlite) { try { await db.pool.query('ROLLBACK'); } catch {} }
    console.error('[resellerClients balance]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

// PATCH /api/reseller-clients/:id — el reseller edita usuario y/o contraseña de SU cliente.
router.patch('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ ok: false, error: 'ID inválido' });

  const hasUsername = req.body?.username != null && String(req.body.username).trim() !== '';
  const hasPassword = req.body?.password != null && String(req.body.password).trim() !== '';
  const rawUsername = hasUsername ? String(req.body.username).trim() : null;
  const rawPassword = hasPassword ? String(req.body.password).trim() : null;

  if (!hasUsername && !hasPassword) {
    return res.status(400).json({ ok: false, error: 'Indica un nuevo usuario y/o contraseña' });
  }
  if (hasUsername && (rawUsername.length < 2 || rawUsername.length > 64)) {
    return res.status(400).json({ ok: false, error: 'Usuario debe tener entre 2 y 64 caracteres' });
  }
  if (hasPassword && rawPassword.length < 6) {
    return res.status(400).json({ ok: false, error: 'Contraseña debe tener al menos 6 caracteres' });
  }

  try {
    const own = await db.pool.query(
      'SELECT id, username FROM users WHERE id = $1 AND parent_reseller_id = $2',
      [id, req.user.userId]
    );
    if (!own.rows.length) {
      return res.status(404).json({ ok: false, error: 'Cliente no encontrado o no te pertenece' });
    }

    if (hasUsername && rawUsername.toLowerCase() !== String(own.rows[0].username).toLowerCase()) {
      const exist = await db.pool.query('SELECT id FROM users WHERE LOWER(username) = LOWER($1) AND id != $2', [rawUsername, id]);
      if (exist.rows.length > 0) {
        return res.status(409).json({ ok: false, error: 'Ese nombre de usuario ya existe' });
      }
    }

    const sets = [];
    const vals = [];
    let i = 1;
    if (hasUsername) { sets.push(`username = $${i++}`); vals.push(rawUsername); }
    if (hasPassword) {
      const passwordHash = await bcrypt.hash(rawPassword, 10);
      sets.push(`password_hash = $${i++}`);
      vals.push(passwordHash);
    }
    vals.push(id, req.user.userId);

    const r = await db.pool.query(
      `UPDATE users SET ${sets.join(', ')} WHERE id = $${i++} AND parent_reseller_id = $${i}
       RETURNING id, username, balance_usd, status`,
      vals
    );
    if (!r.rows.length) {
      return res.status(404).json({ ok: false, error: 'Cliente no encontrado o no te pertenece' });
    }
    res.json({ ok: true, client: r.rows[0] });
  } catch (err) {
    console.error('[resellerClients PATCH]', err);
    res.status(500).json({ ok: false, error: safeError(err) });
  }
});

module.exports = router;

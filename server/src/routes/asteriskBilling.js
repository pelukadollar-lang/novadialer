const express = require('express');
const router = express.Router();
const db = require('../db');
const { safeError, isAdminUsername } = require('../config');
const {
  isTornilloPlan,
  PLAN_ID: TORNILLO_PLAN_ID,
  tornilloBilledUsd,
  tornilloMaxAffordableSeconds,
  tornilloReserveUsdForMaxSeconds,
  tornilloMaxSecondsForReserve,
} = require('../tornilloPlan');
const { sendLowBalanceAlert } = require('../email');
const { setCallEvent, clearCallEvent } = require('../callEventCache');

function getSecret() {
  return (process.env.NOVADIALER_BILLING_SECRET || '').trim();
}

const crypto = require('crypto');

function mustBeAuthorized(req, res, next) {
  const secret = getSecret();
  const provided = String(req.header('X-NovaDialer-Secret') || '').trim();
  if (!secret) {
    return res.status(401).type('text/plain').send('Unauthorized');
  }
  let match = false;
  try {
    const a = Buffer.from(secret);
    const b = Buffer.from(provided.padEnd(secret.length, '\0').slice(0, secret.length));
    match = provided.length === secret.length && crypto.timingSafeEqual(a, b);
  } catch {
    match = false;
  }
  if (!match) {
    console.warn('[asteriskBilling] 401 Unauthorized (revisa X-NovaDialer-Secret en el VPS = NOVADIALER_BILLING_SECRET en Railway)', {
      path: req.path,
      method: req.method,
      headerLen: provided.length,
      secretLen: secret.length,
    });
    return res.status(401).type('text/plain').send('Unauthorized');
  }
  next();
}

function getRates() {
  const resellerRate = Number(process.env.RESELL_RATE_USD_PER_MIN || '1.00');
  const providerCost = Number(process.env.PROVIDER_COST_USD_PER_MIN || '0.25');
  const displayRate = Number(process.env.DISPLAY_RATE_USD_PER_MIN || '1.00');
  // Cobro por segundo exacto (sin bloques de 30 s). BILLING_BLOCK_SECONDS y MIN_BILL_SECONDS ya no se leen,
  // para que un valor viejo en Railway no reactive el redondeo.
  const blockSeconds = 1;
  const minBillSeconds = 1;
  // Umbral libre (segundos): llamadas contestadas con billsec menor a este valor no se cobran.
  // Default 0 = se cobra desde que el destino contesta (por segundo exacto). Para volver al comportamiento
  // anterior (9 s gratis) define BILLING_FREE_THRESHOLD_SECONDS=9 en Railway.
  const freeThresholdSeconds = parseInt(process.env.BILLING_FREE_THRESHOLD_SECONDS ?? '0', 10);
  return {
    resellerRateUsdPerMin: Number.isFinite(resellerRate) && resellerRate > 0 ? resellerRate : 1.00,
    providerCostUsdPerMin: Number.isFinite(providerCost) && providerCost >= 0 ? providerCost : 0.25,
    displayRateUsdPerMin: Number.isFinite(displayRate) && displayRate > 0 ? displayRate : 1.00,
    blockSeconds,
    minBillSeconds,
    freeThresholdSeconds: Number.isFinite(freeThresholdSeconds) && freeThresholdSeconds >= 0 ? freeThresholdSeconds : 0,
  };
}

function roundUpToBlock(seconds, blockSeconds) {
  if (seconds <= 0) return 0;
  return Math.ceil(seconds / blockSeconds) * blockSeconds;
}

function parseJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  return {};
}

/**
 * Asterisk / MicroSIP envían el peer en varios formatos; sip_devices guarda solo el usuario lógico.
 * - sip:user@realm, user@realm
 * - PJSIP/1001-000abc01 o SIP/1001-... (sufijo de canal Asterisk → quitar para cruzar con BD)
 */
function normalizeSipUsername(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1).trim();
  if (s.toLowerCase().startsWith('sip:')) s = s.slice(4).trim();
  if (/^sip\//i.test(s)) s = s.replace(/^sip\//i, '').trim();
  if (/^pjsip\//i.test(s)) s = s.replace(/^pjsip\//i, '').trim();
  const at = s.indexOf('@');
  if (at !== -1) s = s.slice(0, at).trim();
  // Sufijos de canal Asterisk: -XXXXXXXX (6-12 hex) o -N numérico (p.ej. PJSIP/1001-00000001)
  const dashSuffix = /^(.+)-([0-9a-f]{6,12}|[0-9]+)$/i.exec(s);
  if (dashSuffix) s = dashSuffix[1];
  return s.trim();
}

function parseBalanceUsd(val) {
  if (val == null || val === '') return 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const n = Number(String(val).replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
}

/** FOR UPDATE solo existe en PostgreSQL; SQLite usa modelo single-writer sin row locks. */
const _isSqliteBilling = process.env.USE_SQLITE === '1' || process.env.USE_SQLITE === 'true';
function forUpdate() { return _isSqliteBilling ? '' : ' FOR UPDATE'; }

/**
 * Descuenta del saldo en UNA sola sentencia SQL (atomica). Devuelve lo realmente cobrado (nunca mas que el saldo)
 * y los saldos antes/despues. Reemplaza el patron leer-saldo → calcular → escribir-valor-absoluto, que con
 * llamadas simultaneas de la misma cuenta perdia descuentos (db.pool no mantiene BEGIN/FOR UPDATE entre consultas).
 */
async function debitBalanceAtomic(userId, wantUsd, query) {
  const run = query || db.pool.query.bind(db.pool);
  if (_isSqliteBilling) {
    // SQLite (desarrollo local): un solo proceso, consultas en serie.
    const r = await run('SELECT balance_usd FROM users WHERE id = $1', [userId]);
    const before = Number(r.rows?.[0]?.balance_usd || 0);
    const charged = Number(Math.min(wantUsd, Math.max(before, 0)).toFixed(6));
    const after = Number((before - charged).toFixed(6));
    await run('UPDATE users SET balance_usd = $1 WHERE id = $2', [after, userId]);
    return { before, charged, after };
  }
  const r = await run(
    `WITH prev AS (SELECT balance_usd AS b FROM users WHERE id = $2 FOR UPDATE)
     UPDATE users u
        SET balance_usd = GREATEST(u.balance_usd - $1::numeric, 0)
       FROM prev
      WHERE u.id = $2
      RETURNING prev.b AS before_usd, u.balance_usd AS after_usd`,
    [wantUsd, userId]
  );
  if (!r.rows?.length) return { before: 0, charged: 0, after: 0 };
  const before = Number(r.rows[0].before_usd || 0);
  const after = Number(r.rows[0].after_usd || 0);
  return { before, charged: Number((before - after).toFixed(6)), after };
}

/** Respuesta mínima para scripts Asterisk (evita JSON/proxies que rompan CUT(..., ,1)="OK"). */
function sendBillingPlain(res, text, statusCode = 200) {
  return res
    .status(statusCode)
    .set('Cache-Control', 'no-store')
    .type('text/plain; charset=utf-8')
    .send(String(text));
}

function getRecycleCallIdMinutes() {
  const n = parseInt(process.env.BILLING_RECYCLE_CALL_ID_MINUTES || '15', 10);
  return Number.isFinite(n) && n >= 1 && n <= 1440 ? n : 15;
}

/** Sesiones "reserved" sin finalize: cerrar tras N min (authorize no descontó saldo; no hay reembolso). Default 30 para no ganar carreras con finalize lento. */
function getStaleSessionMinutes() {
  const n = parseInt(process.env.BILLING_STALE_SESSION_MINUTES || '30', 10);
  return Number.isFinite(n) && n >= 1 && n <= 240 ? n : 30;
}

/** Segundos facturables desde Asterisk (evita NaN / JSON roto). */
function parseBillSec(raw) {
  if (raw == null || raw === '') return 0;
  const n = Number(raw);
  if (Number.isFinite(n)) return Math.max(0, Math.floor(n));
  const p = parseInt(String(raw).trim(), 10);
  return Number.isFinite(p) && p >= 0 ? p : 0;
}

/** Algunos troncos / Asterisk devuelven billsec=0 aunque la llamada estuvo contestada (ANSWEREDTIME vacío). */
function isAnsweredDisposition(disp) {
  const d = String(disp || '').trim().toUpperCase();
  return (
    d === 'ANSWERED' ||
    d === 'ANSWER' ||
    d === 'COMPLETE' ||
    d === 'COMPLETED' ||
    d === 'NORMAL_CLEARING'
  );
}

/** Caller ID mostrado en CDR: coincide con Caller Name / Caller Number del panel (sip_devices). */
function formatCallerIdFromDevice(callerName, callerNumber) {
  const name = String(callerName ?? '').trim().replace(/"/g, '');
  const num = String(callerNumber ?? '').trim();
  if (!num && !name) return null;
  if (name && num) return `${name} (${num})`;
  return num || name;
}

/**
 * Segundos a usar para el cobro. Si contestada pero billsec=0, mínimo facturable para no perder cargo.
 */
function effectiveBillSecForCharge(billSec, disp, sessPlan, minBillSeconds) {
  let s = parseBillSec(billSec);
  if (s > 0) return s;
  if (!isAnsweredDisposition(disp)) return 0;
  if (isTornilloPlan(sessPlan)) return 1; // mínimo 1 s facturable
  const mb = Number.isFinite(minBillSeconds) && minBillSeconds > 0 ? minBillSeconds : 1;
  return mb;
}

router.use(express.json({ limit: '32kb' }));

// Siempre loguea (Deploy Logs de Railway): si ves /authorize pero NO /finalize, el VPS no está llamando a finalize.
router.use((req, res, next) => {
  console.log('[asteriskBilling]', req.method, req.path);
  // Mide cuánto tarda el servidor en responder (diagnóstico de llamadas lentas al conectar).
  const t0 = Date.now();
  res.on('finish', () => {
    console.log('[asteriskBilling] tiempo', req.path, `${Date.now() - t0}ms`, 'status', res.statusCode);
  });
  next();
});

/**
 * Asterisk pre-dial authorize:
 * - NO descuenta saldo aquí. Inserta sesión con reserved_usd = tope máximo por ESTA llamada (cap en finalize).
 * - Varios SIP / varias llamadas a la vez: NO restamos otras reservas del saldo; available = balance_usd.
 *   El cobro real y el límite global lo aplica /finalize (min con saldo actual).
 * - /finalize descuenta lo hablado, por segundo exacto (tarifa/60 × seg; Tornillo = $2/min), cap por reserved_usd de la sesión.
 *
 * Rendimiento (camino de conexión de la llamada): este endpoint bloquea el Dial en Asterisk, así que cada
 * viaje a la base de datos suma segundos de espera antes de que suene el destino. Por eso:
 * - UNA sola consulta de lectura trae sesión existente + dispositivo/usuario/saldo + plan trunk.
 * - UN INSERT. Sin BEGIN/COMMIT: authorize no modifica saldo y call_id es UNIQUE, así que el INSERT
 *   es atómico por sí solo (FOR UPDATE no protegía nada aquí).
 * - La limpieza de sesiones viejas ya no corre aquí: la hace el cron de index.js cada 2 min
 *   (cleanupStaleBillingSessions).
 */
router.post('/authorize', mustBeAuthorized, async (req, res) => {
  const { sip_username, destination, call_id } = parseJsonBody(req);
  const sipUser = normalizeSipUsername(sip_username);
  const dest = destination == null ? null : String(destination).trim().slice(0, 64);
  const callId = String(call_id || '').trim().slice(0, 64);

  if (!sipUser || !callId) {
    console.warn('[asteriskBilling authorize] DENY', { reason: 'missing_sip_or_call_id', sipUser: !!sipUser, callId: !!callId });
    return sendBillingPlain(res, 'DENY', 400);
  }

  const { resellerRateUsdPerMin, providerCostUsdPerMin, blockSeconds } = getRates();
  const tStart = Date.now();
  // Conexion dedicada para bloquear la fila del usuario mientras se calcula el saldo libre e inserta la sesion.
  let lockClient = null;

  try {
    // Una sola consulta. Los placeholders van en orden de aparición ($1,$2,$3) para que también
    // funcione con el adaptador SQLite (convierte $n → ? por posición).
    const look = await db.pool.query(
      `SELECT
         s.id AS s_id, s.status AS s_status, s.reserved_usd AS s_reserved_usd,
         s.block_seconds AS s_block_seconds, s.rate_usd_per_min AS s_rate_usd_per_min,
         s.billing_plan AS s_billing_plan, s.finalized_at AS s_finalized_at,
         dv.user_id AS dv_user_id, dv.username AS dv_username, dv.status AS dv_status,
         dv.balance_usd AS dv_balance_usd, dv.reseller_rate_usd_per_min AS dv_reseller_rate,
         dv.trunk_owner_id AS dv_trunk_owner_id,
         (SELECT t.billing_plan FROM sip_trunk_clients t
            WHERE LOWER(TRIM(t.sip_username)) = LOWER(TRIM($1)) AND t.active = 1 LIMIT 1) AS trunk_plan
       FROM (SELECT 1 AS one) o
       LEFT JOIN call_billing_sessions s ON s.call_id = $2
       LEFT JOIN (
         SELECT d.user_id AS user_id, u.username AS username, u.status AS status,
                u.balance_usd AS balance_usd, u.reseller_rate_usd_per_min AS reseller_rate_usd_per_min,
                CASE WHEN u.reseller_trunk_host IS NOT NULL AND u.reseller_trunk_host <> '' THEN u.id
                     WHEN pu.reseller_trunk_host IS NOT NULL AND pu.reseller_trunk_host <> '' THEN pu.id
                     ELSE NULL END AS trunk_owner_id
         FROM sip_devices d
         INNER JOIN users u ON u.id = d.user_id
         LEFT JOIN users pu ON pu.id = u.parent_reseller_id
         WHERE d.status = 1 AND LOWER(TRIM(d.sip_username)) = LOWER(TRIM($3))
         LIMIT 1
       ) dv ON 1 = 1`,
      [sipUser, callId, sipUser]
    );
    const lookupMs = Date.now() - tStart;
    const row = look.rows?.[0] || {};

    // Idempotencia: misma sesión reserved → mismo OK. Sesión finalized antigua → borrar y seguir (evita UNIQUEID/colisiones raras).
    if (row.s_id != null) {
      const st = String(row.s_status || '').trim().toLowerCase();

      if (st === 'reserved') {
        const reserved = Number(row.s_reserved_usd || 0);
        const plan = String(row.s_billing_plan || 'default').trim();
        let maxSeconds = 0;
        if (isTornilloPlan(plan)) {
          maxSeconds = tornilloMaxSecondsForReserve(reserved);
        } else {
          const bs = Number(row.s_block_seconds || blockSeconds);
          const rateUsed = Number(row.s_rate_usd_per_min || resellerRateUsdPerMin);
          const maxBlocks = Math.floor((reserved + 1e-9) / ((rateUsed / 60) * bs));
          maxSeconds = Math.max(0, maxBlocks * bs);
        }
        const minOkSec = Math.max(1, Number(row.s_block_seconds || blockSeconds) || blockSeconds || 30);
        if (maxSeconds > 0) {
          const outSec = Math.max(maxSeconds, minOkSec);
          return sendBillingPlain(res, `OK ${outSec}`);
        }
        console.warn('[asteriskBilling authorize] DENY', { reason: 'existing_session_zero_seconds', callId, sipUser });
        return sendBillingPlain(res, 'DENY');
      }

      let recycled = false;
      if (st === 'finalized') {
        const recycleMin = getRecycleCallIdMinutes();
        const fin = row.s_finalized_at;
        const ageMin = fin == null ? Infinity : (Date.now() - new Date(fin).getTime()) / 60000;
        if (ageMin >= recycleMin) {
          await db.pool.query('DELETE FROM call_billing_sessions WHERE call_id = $1', [callId]);
          recycled = true;
          console.warn('[asteriskBilling authorize] recycled finalized call_billing_sessions row', {
            callId,
            sipUser,
            ageMin: Number(ageMin.toFixed(2)),
            recycleMin,
          });
        }
      }
      if (!recycled) {
        console.warn('[asteriskBilling authorize] DENY', {
          reason: 'call_id_session_conflict',
          callId,
          sipUser,
          status: row.s_status,
        });
        return sendBillingPlain(res, 'DENY');
      }
    }

    // Usuario por sip_username (case-insensitive, trim); cuenta suspendida → no llamar
    let userId = row.dv_user_id;
    let username = row.dv_username;
    let acctStatusRaw = row.dv_status;
    let balanceRaw = row.dv_balance_usd;
    let resellerRateRaw = row.dv_reseller_rate;

    if (userId == null) {
      // Sin sip_devices activo: caer a users.username (camino raro; segunda consulta solo aquí).
      const fb = await db.pool.query(
        `SELECT u.id AS user_id, u.username, u.status, u.balance_usd, u.reseller_rate_usd_per_min
         FROM users u
         WHERE LOWER(TRIM(u.username)) = LOWER(TRIM($1))
         LIMIT 1`,
        [sipUser]
      );
      if (fb.rows.length) {
        console.warn('[asteriskBilling authorize] sin sip_devices activo; usando fila users por username', {
          sipUser,
          userId: fb.rows[0].user_id,
        });
        userId = fb.rows[0].user_id;
        username = fb.rows[0].username;
        acctStatusRaw = fb.rows[0].status;
        balanceRaw = fb.rows[0].balance_usd;
        resellerRateRaw = fb.rows[0].reseller_rate_usd_per_min;
      }
    }
    if (userId == null) {
      console.warn('[asteriskBilling authorize] DENY', { reason: 'no_active_sip_device', sipUser });
      return sendBillingPlain(res, 'DENY');
    }

    const acctStatus = String(acctStatusRaw == null ? '' : acctStatusRaw).trim().toLowerCase();
    if (acctStatus === 'suspended') {
      console.warn('[asteriskBilling authorize] DENY', { reason: 'user_suspended', sipUser, userId });
      return sendBillingPlain(res, 'DENY');
    }

    username = String(username || '').trim();
    const trunkPlan = row.trunk_plan ? String(row.trunk_plan || '').trim() : '';
    // Trunk de salida: misma regla que asteriskSync.js. Si el usuario (o su reseller padre) tiene trunk propio
    // → 'reseller-<id>'; si no → 'novadialer-trunk' (global).
    const trunkOwnerId = row.dv_trunk_owner_id;
    const outboundTrunk = trunkOwnerId != null && String(trunkOwnerId).trim() !== ''
      ? `reseller-${trunkOwnerId}`
      : 'novadialer-trunk';

    // FIX anti-sobreuso: bloquear la fila del usuario (PostgreSQL) y restar las reservas abiertas de otras
    // llamadas simultaneas. Asi N llamadas a la vez no pueden gastar cada una el saldo completo.
    if (!_isSqliteBilling && typeof db.pool.connect === 'function') {
      lockClient = await db.pool.connect();
      await lockClient.query('BEGIN');
      await lockClient.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
    }
    const qa = lockClient ? lockClient.query.bind(lockClient) : db.pool.query.bind(db.pool);
    const freshBal = await qa('SELECT balance_usd FROM users WHERE id = $1', [userId]);
    const openRes = await qa(
      `SELECT COALESCE(SUM(reserved_usd), 0) AS open_reserved FROM call_billing_sessions
       WHERE user_id = $1 AND status = 'reserved'`,
      [userId]
    );
    const balance = parseBalanceUsd(freshBal.rows?.[0]?.balance_usd ?? balanceRaw);
    const openReserved = parseBalanceUsd(openRes.rows?.[0]?.open_reserved);
    const available = Number(Math.max(balance - openReserved, 0).toFixed(6));
    // Tarifa reseller: si el usuario tiene reseller_rate_usd_per_min asignada, se usa esa.
    const resellerRate = resellerRateRaw != null
      ? Number(resellerRateRaw)
      : null;

    let effectiveRate;
    let reservedUsd;
    let maxCallSeconds;
    let billingPlan = 'default';
    let blockSecUsed = blockSeconds;

    // Cuentas admin: nunca plan trunk Tornillo en authorize (mínimo 1 USD/bloque y mismo SIP puede estar en sip_trunk_clients).
    // Tarifa proveedor + plan default = mismas reglas que un cliente con saldo bajo aún pueda abrir al menos un bloque.
    const useTornillo = Boolean(trunkPlan && isTornilloPlan(trunkPlan) && !isAdminUsername(username) && resellerRate == null);
    if (useTornillo) {
      billingPlan = TORNILLO_PLAN_ID;
      maxCallSeconds = tornilloMaxAffordableSeconds(available);
      if (maxCallSeconds < 1) {
        console.warn('[asteriskBilling authorize] DENY', {
          reason: 'tornillo_insufficient_balance',
          sipUser,
          balance,
          available,
          trunkPlan,
        });
        setCallEvent(userId, dest, username, false); // widget: llamada denegada
        return sendBillingPlain(res, 'DENY');
      }
      reservedUsd = Number(tornilloReserveUsdForMaxSeconds(maxCallSeconds).toFixed(6));
      if (reservedUsd > available + 1e-6) {
        console.warn('[asteriskBilling authorize] DENY', { reason: 'tornillo_reserve_exceeds_available', sipUser, available, reservedUsd });
        return sendBillingPlain(res, 'DENY');
      }
      effectiveRate = 2;
    } else {
      // Prioridad: tarifa reseller (por usuario) > admin (costo proveedor) > tarifa general
      effectiveRate = (resellerRate != null && Number.isFinite(resellerRate) && resellerRate > 0)
        ? resellerRate
        : isAdminUsername(username)
          ? providerCostUsdPerMin
          : resellerRateUsdPerMin;
      if (resellerRate != null) billingPlan = 'reseller';
      const chargePerBlock = (effectiveRate / 60) * blockSeconds;
      if (!(chargePerBlock > 0)) {
        console.warn('[asteriskBilling authorize] DENY', { reason: 'invalid_charge_per_block', sipUser });
        return sendBillingPlain(res, 'DENY');
      }
      const maxBlocks = Math.floor((available + 1e-9) / chargePerBlock);
      if (maxBlocks < 1) {
        console.warn('[asteriskBilling authorize] DENY', {
          reason: 'default_insufficient_balance',
          sipUser,
          balance,
          available,
          chargePerBlock,
        });
        setCallEvent(userId, dest, username, false); // widget: llamada denegada por saldo
        return sendBillingPlain(res, 'DENY');
      }
      reservedUsd = Number((maxBlocks * chargePerBlock).toFixed(6));
      maxCallSeconds = maxBlocks * blockSeconds;
    }

    const tInsert = Date.now();
    await qa(
      `INSERT INTO call_billing_sessions
       (call_id, sip_username, user_id, destination, rate_usd_per_min, block_seconds, reserved_usd, status, billing_plan)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'reserved',$8)`,
      [callId, sipUser, userId, dest, effectiveRate, blockSecUsed, reservedUsd, billingPlan]
    );
    if (lockClient) await lockClient.query('COMMIT');
    const insertMs = Date.now() - tInsert;

    setCallEvent(userId, dest, username, true); // widget: llamada autorizada

    const minOkSec = Math.max(1, blockSecUsed || blockSeconds || 30);
    const outSeconds = Math.max(maxCallSeconds, minOkSec);

    console.log('[asteriskBilling authorize] OK', {
      sipUser,
      callId,
      billingPlan,
      maxCallSeconds,
      outSeconds,
      reservedUsd,
      available,
      userId,
      outboundTrunk,
      dbMs: { lookup: lookupMs, insert: insertMs },
    });

    // Formato: "OK <segundos> <trunk>" — el authorize script en el VPS lee el 3er campo como OUTBOUND_TRUNK.
    return sendBillingPlain(res, `OK ${outSeconds} ${outboundTrunk}`);
  } catch (err) {
    console.error('[asteriskBilling authorize]', err);
    return sendBillingPlain(res, 'DENY', 500);
  } finally {
    if (lockClient) {
      // Tras COMMIT el ROLLBACK es inofensivo; en cada DENY/error libera el bloqueo.
      try { await lockClient.query('ROLLBACK'); } catch {}
      lockClient.release();
    }
  }
});

/**
 * Asterisk post-call finalize:
 * - Authorize YA descontó reservedUsd del saldo; aquí devolvemos (reservedUsd - chargedUsd) al balance.
 * - Segundos efectivos: contestada pero billsec=0 (bug Asterisk) → mínimo para cobrar.
 * - Sesión cerrada por STALE_CLEANUP (stale cleanup devolvió reservedUsd): si llega finalize después, solo descuenta chargedUsd.
 *
 * Body esperado:
 * { call_id, sip_username, destination, disposition, billsec }
 */
router.post('/finalize', mustBeAuthorized, async (req, res) => {
  const { call_id, disposition, billsec } = parseJsonBody(req);
  const callId = String(call_id || '').trim().slice(0, 64);
  const disp = String(disposition || '').trim().toUpperCase().slice(0, 40);
  const rawBillSec = parseBillSec(billsec);
  if (!callId) return res.status(400).json({ ok: false, message: 'call_id requerido' });

  const { blockSeconds: defaultBlockSec, minBillSeconds, resellerRateUsdPerMin, freeThresholdSeconds } = getRates();

  console.log('[asteriskBilling finalize] IN', {
    callId,
    disposition_raw: disposition,
    disp,
    billsec_raw: billsec,
    rawBillSec,
    freeThresholdSeconds,
  });

  // Conexion dedicada: BEGIN/COMMIT/FOR UPDATE solo funcionan si todas las consultas usan la MISMA conexion.
  // Con db.pool.query suelto cada consulta podia ir por otra conexion y los bloqueos no protegian nada.
  let client = null;
  try {
    if (!_isSqliteBilling && typeof db.pool.connect === 'function') client = await db.pool.connect();
  } catch (connErr) {
    console.error('[asteriskBilling finalize] sin conexion de BD', connErr.message);
    return res.status(500).json({ ok: false, message: 'db_unavailable' });
  }
  const q = client ? client.query.bind(client) : db.pool.query.bind(db.pool);

  try {
    let recoverFromStale = false;
    await q('BEGIN');
    // Orden de bloqueos: primero users (igual que /authorize), luego call_billing_sessions.
    // Así /authorize no puede hacer supersede mientras finalize cobra; evita deadlock y pérdida de cargo.
    const s0 = await q(
      `SELECT id, user_id, reserved_usd, status, rate_usd_per_min, block_seconds, billing_plan,
              billed_usd, disposition AS last_disposition
       FROM call_billing_sessions WHERE call_id = $1${forUpdate()}`,
      [callId]
    );
    if (!s0.rows.length) {
      await q('ROLLBACK');
      console.warn('[asteriskBilling finalize] 404 sesión no existe (call_id distinto a authorize o ya borrada)', { callId });
      return res.status(404).json({ ok: false, message: 'Sesión no encontrada' });
    }
    const pre = s0.rows[0];
    const sessPlanPre = String(pre.billing_plan == null ? 'default' : pre.billing_plan).trim();
    const chargeSec = effectiveBillSecForCharge(rawBillSec, disp, sessPlanPre, minBillSeconds);

    if (String(pre.status) === 'finalized') {
      const prevBilled = Number(pre.billed_usd || 0);
      const lastDisp = String(pre.last_disposition || '').trim().toUpperCase();
      const wasStaleOrCleanup = lastDisp === 'STALE_CLEANUP' || lastDisp === 'CLEANUP';
      const canRecoverStale = prevBilled === 0 && wasStaleOrCleanup && chargeSec > 0;
      if (!canRecoverStale) {
        await q('COMMIT');
        console.log('[asteriskBilling finalize] idempotent (ya estaba finalized)', {
          callId,
          billed_usd: prevBilled,
          last_disposition: pre.last_disposition,
        });
        return res.json({
          ok: true,
          idempotent: true,
          billed_usd: prevBilled,
          disposition: pre.last_disposition || null,
        });
      }
      recoverFromStale = true;
      console.log('[asteriskBilling finalize] recover_from_stale_cleanup', { callId, chargeSec, rawBillSec, disp });
    }

    const uid = pre.user_id;
    const uLocked = await q(`SELECT balance_usd FROM users WHERE id = $1${forUpdate()}`, [uid]);
    let balance = Number(uLocked.rows?.[0]?.balance_usd || 0);

    const s = await q(
      `SELECT id, user_id, reserved_usd, status, rate_usd_per_min, block_seconds, billing_plan,
              billed_usd, disposition AS last_disposition, sip_username
       FROM call_billing_sessions WHERE call_id = $1${forUpdate()}`,
      [callId]
    );
    if (!s.rows.length) {
      await q('ROLLBACK');
      console.warn('[asteriskBilling finalize] 404 tras lock usuario (sesión eliminida)', { callId });
      return res.status(404).json({ ok: false, message: 'Sesión no encontrada' });
    }
    const sess = s.rows[0];
    if (String(sess.status) === 'finalized' && !recoverFromStale) {
      await q('COMMIT');
      const prevBilled = Number(sess.billed_usd || 0);
      console.log('[asteriskBilling finalize] idempotent (finalized entre locks)', {
        callId,
        billed_usd: prevBilled,
        last_disposition: sess.last_disposition,
      });
      return res.json({
        ok: true,
        idempotent: true,
        billed_usd: prevBilled,
        disposition: sess.last_disposition || null,
      });
    }

    const reservedUsd = Number(sess.reserved_usd || 0);
    let billableSeconds = 0;
    let billedUsd = 0;

    const rateUsed = Number(sess.rate_usd_per_min || resellerRateUsdPerMin);
    const blockSec = Number(sess.block_seconds || defaultBlockSec);
    const chargePerBlock = (rateUsed / 60) * blockSec;
    const sessPlan = String(sess.billing_plan == null ? 'default' : sess.billing_plan).trim();

    // Umbral libre: cualquier llamada con billsec < umbral (incluyendo 0) = sin cargo.
    // billsec=0 puede ser bug Asterisk o error de ruta real — en ambos casos no se cobra.
    const belowFreeThreshold = rawBillSec < freeThresholdSeconds;
    if (belowFreeThreshold) {
      console.log('[asteriskBilling finalize] SIN CARGO — llamada por debajo del umbral libre', {
        callId,
        rawBillSec,
        freeThresholdSeconds,
        disp,
        plan: sessPlan,
      });
    }

    if (!belowFreeThreshold && chargeSec > 0) {
      if (rawBillSec > 0 && disp !== 'ANSWERED' && disp !== 'ANSWER') {
        console.warn('[asteriskBilling finalize] billsec>0 pero disposition no ANSWERED/ANSWER; cobrando por billsec', {
          callId,
          disp,
          rawBillSec,
          plan: sessPlan,
        });
      }
      if (rawBillSec === 0 && isAnsweredDisposition(disp)) {
        console.log('[asteriskBilling finalize] billsec=0 pero contestada → segundos efectivos', {
          callId,
          chargeSec,
          plan: sessPlan,
        });
      }
      if (isTornilloPlan(sessPlan)) {
        billableSeconds = chargeSec;
        billedUsd = Number(tornilloBilledUsd(chargeSec).toFixed(6));
        if (billedUsd > reservedUsd) {
          console.warn('[asteriskBilling finalize] tornillo: billed > reserved (cap)', {
            callId,
            chargeSec,
            billedBeforeCap: billedUsd,
            reservedUsd,
          });
          billedUsd = reservedUsd;
        }
      } else {
        const raw = Math.max(minBillSeconds, chargeSec);
        billableSeconds = roundUpToBlock(raw, blockSec);
        const blocks = Math.ceil(billableSeconds / blockSec);
        billedUsd = Number((blocks * chargePerBlock).toFixed(6));
        if (billedUsd > reservedUsd) billedUsd = reservedUsd;
      }
    }

    // Cobro final: descuento atomico en SQL, capeado por el saldo real en ese instante (ver debitBalanceAtomic).
    const wantUsd = Number(Math.min(billedUsd, reservedUsd).toFixed(6));
    let chargedUsd = 0;
    let newBalance = balance;
    if (wantUsd > 0) {
      const debit = await debitBalanceAtomic(sess.user_id, wantUsd, q);
      balance = debit.before;
      chargedUsd = debit.charged;
      newBalance = debit.after;
    }
    const cappedByBalance = billedUsd > chargedUsd + 1e-9 && balance + 1e-9 < Math.min(billedUsd, reservedUsd);
    if (cappedByBalance) {
      console.warn('[asteriskBilling finalize] COBRO MENOR (saldo insuficiente al finalizar)', {
        callId, userId: sess.user_id,
        balance_before: balance, would_charge: billedUsd, charged: chargedUsd, reservedUsd, plan: sessPlan,
      });
    }

    if (chargedUsd === 0 && reservedUsd > 0 && billedUsd < 1e-9) {
      console.warn('[asteriskBilling finalize] CARGO 0 (revisar billsec/disposition)', {
        callId,
        rawBillSec,
        chargeSec,
        disp,
        reservedUsd,
        plan: sessPlan,
      });
    }

    await q(
      `UPDATE call_billing_sessions
       SET disposition = $1,
           billsec = $2,
           billable_seconds = $3,
           billed_usd = $4,
           status = 'finalized',
           finalized_at = CURRENT_TIMESTAMP
       WHERE call_id = $5`,
      [disp || null, rawBillSec, billableSeconds, chargedUsd, callId]
    );

    // Registrar en tabla calls para que aparezca en el CDR del panel
    const { call_id: rawCallId, sip_username: rawSipUser, destination: rawDest } = parseJsonBody(req);
    // FIX: en PostgreSQL un error dentro de la transaccion la aborta y el COMMIT final la revertiria,
    // perdiendo el cobro ya hecho. SAVEPOINT aisla el INSERT del CDR del cobro.
    if (client) await q('SAVEPOINT calls_insert');
    try {
      const sipForPanel = String(sess.sip_username || '').trim() || normalizeSipUsername(rawSipUser);
      let callerIdPanel = null;
      if (sipForPanel) {
        const cid = await q(
          `SELECT caller_name, caller_number FROM sip_devices
           WHERE user_id = $1 AND status = 1 AND LOWER(TRIM(sip_username)) = LOWER(TRIM($2))
           LIMIT 1`,
          [sess.user_id, sipForPanel]
        );
        if (cid.rows?.length) {
          callerIdPanel = formatCallerIdFromDevice(cid.rows[0].caller_name, cid.rows[0].caller_number);
        }
      }
      const planNote = isTornilloPlan(sessPlan) ? ' Plan trunk tornillo (special).' : '';
      const notesText = belowFreeThreshold
        ? `Sin cargo — ${rawBillSec}s < umbral ${freeThresholdSeconds}s (error de ruta)`
        : billableSeconds > 0
          ? `${billableSeconds}s contestados → $${Number(chargedUsd).toFixed(2)}.${planNote}`
          : 'Sin cargo';
      const billingPlanCall = isTornilloPlan(sessPlan) ? TORNILLO_PLAN_ID : null;
      const destStr = String(rawDest || '').trim() || 'Unknown';
      await q(
        `INSERT INTO calls (user_id, customer, phone, status, notes, duration, credit_used, disposition, sip_username, call_id, billable_seconds, billing_plan, caller_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          sess.user_id,
          destStr,
          destStr,
          chargedUsd > 0 ? 'cerrada' : 'sin cargo',
          notesText.trim(),
          rawBillSec,
          chargedUsd,
          disp || 'UNKNOWN',
          sipForPanel || null,
          callId,
          billableSeconds,
          billingPlanCall,
          callerIdPanel,
        ]
      );
    } catch (insertErr) {
      if (client) { try { await q('ROLLBACK TO SAVEPOINT calls_insert'); } catch {} }
      console.error('[asteriskBilling] Error insertando en calls:', insertErr.message);
    }

    await q('COMMIT');
    clearCallEvent(sess.user_id); // widget: llamada terminada
    console.log('[asteriskBilling finalize] OK', {
      callId,
      userId: sess.user_id,
      disp,
      rawBillSec,
      chargeSec,
      recoverFromStale,
      reservedUsd,
      billed_usd: billedUsd,
      charged_usd: chargedUsd,
      newBalance,
      plan: sessPlan,
    });

    // Alerta de saldo bajo para resellers: solo cuando el balance CRUZA el umbral (de arriba → abajo).
    // Así no se spamea en cada llamada una vez que ya está bajo.
    if (sessPlan === 'reseller' && chargedUsd > 0) {
      try {
        const alertThreshold = Number(process.env.RESELLER_LOW_BALANCE_ALERT_USD || '50');
        if (alertThreshold > 0 && balance >= alertThreshold && newBalance < alertThreshold) {
          const eRow = await q(
            `SELECT u.username, COALESCE(up.email, '') AS email
             FROM users u
             LEFT JOIN user_profiles up ON up.user_id = u.id
             WHERE u.id = $1 LIMIT 1`,
            [sess.user_id]
          );
          const resellerEmail = String(eRow.rows[0]?.email || '').trim();
          const resellerUsername = String(eRow.rows[0]?.username || '').trim();
          if (resellerEmail) {
            sendLowBalanceAlert(resellerEmail, resellerUsername, newBalance, alertThreshold).catch(() => null);
          } else {
            console.warn('[asteriskBilling] Reseller sin email en user_profiles — alerta no enviada', { userId: sess.user_id });
          }
        }
      } catch (alertErr) {
        console.error('[asteriskBilling] error verificando alerta saldo bajo:', alertErr.message);
      }
    }
    const payload = {
      ok: true,
      billed_usd: chargedUsd,
      billable_seconds: billableSeconds,
      reserved_usd: reservedUsd,
      recover_from_stale: recoverFromStale || undefined,
    };
    if (cappedByBalance) {
      payload.reason = 'capped_by_balance';
      payload.balance_at_finalize = balance;
      payload.would_charge_usd = Number(billedUsd.toFixed(6));
    }
    res.json(payload);
  } catch (err) {
    try { await q('ROLLBACK'); } catch {}
    console.error('[asteriskBilling finalize]', err);
    res.status(500).json({ ok: false, message: safeError(err) });
  } finally {
    if (client) client.release();
  }
});

router.post('/cleanup-pending', mustBeAuthorized, async (req, res) => {
  try {
    await db.pool.query('BEGIN');
    const pending = await db.pool.query(
      "SELECT id, user_id, reserved_usd FROM call_billing_sessions WHERE status = 'reserved'"
    );
    let totalReservedCleared = 0;
    for (const sess of (pending.rows || [])) {
      const reserved = Number(sess.reserved_usd || 0);
      await db.pool.query(
        "UPDATE call_billing_sessions SET status = 'finalized', billed_usd = 0, disposition = 'CLEANUP', finalized_at = CURRENT_TIMESTAMP WHERE id = $1",
        [sess.id]
      );
      totalReservedCleared += reserved;
    }
    await db.pool.query('COMMIT');
    res.json({
      ok: true,
      sessions_cleaned: pending.rows.length,
      total_reserved_cleared: Number(totalReservedCleared.toFixed(6)),
    });
  } catch (err) {
    try { await db.pool.query('ROLLBACK'); } catch {}
    console.error('[asteriskBilling cleanup]', err);
    res.status(500).json({ ok: false, message: safeError(err) });
  }
});

/**
 * Cierra sesiones "reserved" más antiguas que staleMinutes (authorize no descontó saldo; no reembolso).
 * Cron en index.js para no depender solo del siguiente /authorize.
 */
async function cleanupStaleBillingSessions() {
  if (!db.pool) return 0;
  const staleMin = getStaleSessionMinutes();
  // SQLite (sql.js): autocommit implícito, sin pool.connect/release ni transacciones explícitas.
  // PostgreSQL: usa BEGIN/COMMIT para consistencia.
  const isSqlite = process.env.USE_SQLITE === '1' || process.env.USE_SQLITE === 'true';
  const intervalExpr = isSqlite
    ? `datetime('now', '-' || $1 || ' minutes')`
    : `CURRENT_TIMESTAMP - ($1::integer * INTERVAL '1 minute')`;
  try {
    if (!isSqlite) await db.pool.query('BEGIN');
    const stale = await db.pool.query(
      `SELECT id, user_id, reserved_usd FROM call_billing_sessions
       WHERE status = 'reserved' AND created_at < ${intervalExpr}`,
      [staleMin]
    );
    const rows = stale.rows || [];
    for (const sess of rows) {
      await db.pool.query(
        "UPDATE call_billing_sessions SET status = 'finalized', billed_usd = 0, disposition = 'STALE_CLEANUP', finalized_at = CURRENT_TIMESTAMP WHERE id = $1",
        [sess.id]
      );
    }
    if (!isSqlite) await db.pool.query('COMMIT');
    if (rows.length) {
      console.log(`[asteriskBilling] Auto-limpieza (cron): ${rows.length} sesiones cerradas (${staleMin} min)`);
    }
    return rows.length;
  } catch (e) {
    if (!isSqlite) { try { await db.pool.query('ROLLBACK'); } catch {} }
    console.error('[asteriskBilling cleanupStaleBillingSessions]', e.message);
    return 0;
  }
}

module.exports = router;
module.exports.cleanupStaleBillingSessions = cleanupStaleBillingSessions;


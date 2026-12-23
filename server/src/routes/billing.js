const express = require('express');
const router = express.Router();
const db = require('../db');
const { isAdminUsername, isManagerUsername, safeError } = require('../config');
const { authUserMiddleware } = require('../middleware/authUser');
const { manualDepositLimiter } = require('../middleware/security');
const { getResellerTierRate } = require('../resellerTiers');
const { getRecentCallEvents } = require('../callEventCache');

router.use(authUserMiddleware);

// Devuelve la IP pública con la que este servidor sale a internet (la que OxaPay ve).
// Úsala en OxaPay → Settings → API → Allowed IPs para que la API no devuelva "invalid key".
router.get('/oxapay/server-ip', async (req, res) => {
  try {
    const r = await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(5000) });
    const data = await r.json().catch(() => ({}));
    const ip = data.ip || null;
    res.json({
      ok: true,
      ip,
      hint: ip ? 'Añade esta IP en OxaPay → Settings → API → Allowed IPs' : 'No se pudo obtener la IP',
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: safeError(err), hint: 'Comprueba que el servidor tenga salida a internet.' });
  }
});

// Crear invoice en OxaPay y devolver payment_url
// Doc: https://docs.oxapay.com/api-reference/payment/generate-invoice
// Header requerido: merchant_api_key (Merchant API Key del panel OxaPay)
// En OxaPay: Settings → API → añade la IP pública de este servidor a IPs permitidas
router.post('/oxapay/invoice', async (req, res) => {
  const { amount_usd } = req.body || {};
  const amount = Number(amount_usd);
  if (!amount || amount <= 0) return res.status(400).json({ ok: false, message: 'amount_usd inválido' });

  // Clientes creados por un reseller: solo el admin puede acreditarles saldo, no ellos mismos.
  try {
    const parentRow = await db.pool.query(
      `SELECT parent_reseller_id FROM users WHERE id = $1 LIMIT 1`,
      [req.user.userId]
    );
    if (parentRow.rows[0]?.parent_reseller_id != null) {
      return res.status(403).json({
        ok: false,
        message: 'Tu cuenta es gestionada por tu proveedor. Contacta a tu proveedor o al administrador para recargar tu saldo.',
      });
    }
  } catch (e) {
    console.error('[billing] error verificando parent_reseller_id:', e.message);
  }

  // Resellers: recarga de $50 a $500 (configurable con RESELLER_MIN_RECHARGE_USD / RESELLER_MAX_RECHARGE_USD)
  try {
    const uRow = await db.pool.query(
      `SELECT reseller_rate_usd_per_min FROM users WHERE id = $1 LIMIT 1`,
      [req.user.userId]
    );
    const isReseller = uRow.rows[0]?.reseller_rate_usd_per_min != null;
    const resellerMin = Number(process.env.RESELLER_MIN_RECHARGE_USD || '50');
    const resellerMax = Number(process.env.RESELLER_MAX_RECHARGE_USD || '500');
    if (isReseller && amount < resellerMin) {
      return res.status(400).json({
        ok: false,
        message: `El monto mínimo de recarga para cuentas reseller es $${resellerMin.toFixed(2)} USD.`,
      });
    }
    if (isReseller && amount > resellerMax) {
      return res.status(400).json({
        ok: false,
        message: `El monto máximo de recarga por operación es $${resellerMax.toFixed(2)} USD.`,
      });
    }
  } catch (e) {
    console.error('[billing] error verificando reseller mínimo:', e.message);
  }

  const apiKey = (process.env.OXAPAY_MERCHANT_API_KEY || '').trim();
  if (!apiKey) return res.status(500).json({ ok: false, message: 'Falta OXAPAY_MERCHANT_API_KEY en el servidor' });

  const returnUrl = (process.env.OXAPAY_RETURN_URL || 'http://localhost:3000').trim();
  const callbackUrl = (process.env.OXAPAY_CALLBACK_URL || 'http://localhost:4000/api/oxapay/callback').trim();
  const sandbox = String(process.env.OXAPAY_SANDBOX || '').toLowerCase() === 'true' || process.env.OXAPAY_SANDBOX === '1';

  // Opciones alineadas con la doc de OxaPay POST /payment/invoice:
  // https://docs.oxapay.com/api-reference/payment/generate-invoice
  const envFlag = (v) => {
    const s = String(v == null ? '' : v).trim().toLowerCase();
    return s === '1' || s === 'true' || s === 'yes';
  };
  const autoWithdrawal = envFlag(process.env.OXAPAY_AUTO_WITHDRAWAL);
  const mixedPayment = envFlag(process.env.OXAPAY_MIXED_PAYMENT);
  const toCurrency = (process.env.OXAPAY_INVOICE_TO_CURRENCY || '').trim();

  try {
    const orderId = `cs_${req.user.userId}_${Date.now()}`;
    const body = {
      amount,
      currency: 'USD',
      lifetime: 120,
      fee_paid_by_payer: 1,
      callback_url: callbackUrl,
      return_url: returnUrl,
      order_id: orderId,
      description: `Glizzy Zaza TopUp $${amount.toFixed(2)}`,
      sandbox,
    };

    // Retiro automático: envía el cobro a la Lista de direcciones en Configuración de OxaPay (requiere dirección configurada).
    if (autoWithdrawal) body.auto_withdrawal = true;
    // Pago mixto: permite completar con otra moneda si falta importe (doc: mixed_payment).
    if (mixedPayment) body.mixed_payment = true;
    // Conversión a USDT tras el pago (doc: to_currency; solo ciertas criptos → USDT).
    if (toCurrency) body.to_currency = toCurrency;

    const resp = await fetch('https://api.oxapay.com/v1/payment/invoice', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'merchant_api_key': apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });

    const json = await resp.json().catch(() => null);
    if (!resp.ok || !json || !json.data?.payment_url || !json.data?.track_id) {
      const msg = json?.message || json?.error?.message || 'Error creando invoice en OxaPay';
      const detail = json?.error ? ` (${json.error.key || ''} ${json.error.type || ''})`.trim() : '';
      console.error('[OxaPay invoice]', resp.status, msg, detail, json?.error || '');
      return res.status(resp.status >= 400 && resp.status < 600 ? resp.status : 502).json({
        ok: false,
        message: msg + detail,
        code: json?.status,
        error_key: json?.error?.key,
      });
    }

    const trackId = json.data.track_id;
    const paymentUrl = json.data.payment_url;

    // Guardar el invoice antes de responder: si OxaPay envía el webhook muy rápido, ya existe la fila.
    await db.pool.query(
      `INSERT INTO oxapay_invoices (user_id, track_id, amount_usd, status, payment_url)
       VALUES ($1,$2,$3,'pending',$4)`,
      [req.user.userId, trackId, amount, paymentUrl]
    );

    res.json({ ok: true, track_id: trackId, payment_url: paymentUrl, expired_at: json.data.expired_at || null });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: safeError(err) });
  }
});

// Balance de llamadas (balance_usd) + balance de lealtad (Payment: X/100). Al llegar a 100/100 se acreditan +10 al balance de llamadas y el de lealtad vuelve a 0/100.
router.get('/balance', async (req, res) => {
  try {
    const r = await db.pool.query(
      `SELECT COALESCE(balance_usd, 0) AS balance_usd,
              COALESCE(total_reloaded_usd, 0) AS total_reloaded_usd,
              COALESCE(loyalty_bonuses_given, 0) AS loyalty_bonuses_given,
              last_loyalty_bonus_at,
              reseller_rate_usd_per_min,
              reseller_background_url,
              parent_reseller_id,
              created_at
       FROM users
       WHERE id = $1`,
      [req.user.userId]
    );
    const row = r.rows[0];
    const balance = Number(row?.balance_usd || 0);
    const totalReloaded = Number(row?.total_reloaded_usd || 0);
    const paymentProgress = Number((totalReloaded % 100).toFixed(2));
    const isAdmin = isAdminUsername(req.user.username);
    const providerCost = Number(process.env.PROVIDER_COST_USD_PER_MIN || '0.25');
    const displayRate = Number(process.env.DISPLAY_RATE_USD_PER_MIN || '0.38');
    const chargeRate = Number(process.env.RESELL_RATE_USD_PER_MIN || '0.60');
    const r2 = (n, fb = 0) => {
      const x = Number(n);
      return Number.isFinite(x) ? Number(x.toFixed(4)) : fb;
    };
    const resellerRateRaw = row?.reseller_rate_usd_per_min;
    // Un encargado puede tener tarifa propia (reseller_rate_usd_per_min) para su cobro, pero ve el panel de encargado, no el de reseller.
    const isReseller = !isAdmin && !isManagerUsername(req.user.username) && resellerRateRaw != null;
    const isSqlite = process.env.USE_SQLITE === '1';

    // Consumo mensual y tier info para resellers
    let monthlyConsumptionUsd = 0;
    let tierInfo = null;
    if (isReseller) {
      const mq = await db.pool.query(
        isSqlite
          ? `SELECT COALESCE(SUM(credit_used), 0) AS m FROM calls WHERE user_id = $1 AND strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now')`
          : `SELECT COALESCE(SUM(credit_used), 0) AS m FROM calls WHERE user_id = $1 AND created_at >= date_trunc('month', CURRENT_TIMESTAMP)`,
        [req.user.userId]
      );
      monthlyConsumptionUsd = Number(mq.rows[0]?.m || 0);
      tierInfo = getResellerTierRate(Number(row?.total_reloaded_usd || 0));
    }

    // Imagen de fondo: propia si es reseller, heredada del reseller padre si es su cliente
    let backgroundUrl = null;
    if (isReseller) {
      backgroundUrl = row?.reseller_background_url || null;
    } else if (row?.parent_reseller_id != null) {
      try {
        const pr = await db.pool.query(
          'SELECT reseller_background_url FROM users WHERE id = $1 LIMIT 1',
          [row.parent_reseller_id]
        );
        backgroundUrl = pr.rows[0]?.reseller_background_url || null;
      } catch (e) {
        console.error('[billing/balance] error obteniendo background del reseller padre:', e.message);
      }
    }

    let firstRechargeDeadline = null;
    let hasFirstRecharge = true;
    if (!isAdmin) {
      const pr = await db.pool.query(
        'SELECT COUNT(*) AS cnt FROM payments WHERE user_id = $1',
        [req.user.userId]
      );
      const payCount = parseInt(pr.rows[0]?.cnt || '0', 10);
      if (payCount === 0) {
        hasFirstRecharge = false;
        const createdAt = row?.created_at ? new Date(row.created_at) : new Date();
        firstRechargeDeadline = new Date(createdAt.getTime() + 24 * 60 * 60 * 1000).toISOString();
      }
    }

    res.json({
      ok: true,
      balance_usd: balance,
      payment_progress: paymentProgress,
      payment_target: 100,
      last_loyalty_bonus_at: row?.last_loyalty_bonus_at || null,
      rate_per_min: isAdmin ? r2(providerCost, 0.25) : (isReseller ? r2(resellerRateRaw) : null),
      is_admin_rate: isAdmin,
      // Solo el admin recibe tarifas internas; el costo de proveedor y la tarifa base nunca se envian a otros usuarios.
      display_rate_usd_per_min: isAdmin ? r2(displayRate, 0.38) : null,
      charge_rate_usd_per_min: isAdmin ? r2(chargeRate, 0.6) : null,
      provider_cost_usd_per_min: isAdmin ? r2(providerCost, 0.25) : null,
      has_first_recharge: hasFirstRecharge,
      first_recharge_deadline: firstRechargeDeadline,
      is_reseller: isReseller,
      reseller_rate_usd_per_min: isReseller ? r2(resellerRateRaw) : null,
      sip_host: (process.env.RESELLER_SIP_HOST || '').trim(),
      sip_port: (process.env.RESELLER_SIP_PORT || '5060').trim(),
      sip_protocol: (process.env.RESELLER_SIP_PROTOCOL || 'UDP').trim().toUpperCase(),
      monthly_consumption_usd: isReseller ? Number(monthlyConsumptionUsd.toFixed(4)) : null,
      monthly_min_usd: isReseller ? Number(process.env.RESELLER_MIN_MONTHLY_USD || 0) : null,
      reseller_tier: isReseller ? tierInfo : null,
      total_reloaded_usd: isReseller ? Number(row?.total_reloaded_usd || 0) : null,
      background_url: backgroundUrl,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: 'Error al calcular balance' });
  }
});

// Listar pagos
router.get('/payments', async (req, res) => {
  try {
    const r = await db.pool.query(
      `SELECT id, amount_usd, method, reference, created_at
       FROM payments WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200`,
      [req.user.userId]
    );
    res.json({ ok: true, payments: r.rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: 'Error al listar pagos' });
  }
});

// Transacciones unificadas: pagos, depósitos manuales (pendientes/confirmados), invoices OxaPay (pendientes/pagados)
router.get('/transactions', async (req, res) => {
  try {
    const uid = req.user.userId;
    const [payments, manual, invoices] = await Promise.all([
      db.pool.query(
        `SELECT amount_usd, method, reference, created_at FROM payments WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200`,
        [uid]
      ),
      db.pool.query(
        `SELECT amount_usd, currency, network, status, created_at FROM pending_manual_deposits WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200`,
        [uid]
      ),
      db.pool.query(
        `SELECT o.amount_usd, o.track_id, o.status, o.created_at,
                EXISTS (SELECT 1 FROM payments p WHERE p.reference = o.track_id) AS balance_credited
         FROM oxapay_invoices o WHERE o.user_id = $1 ORDER BY o.created_at DESC LIMIT 200`,
        [uid]
      ),
    ]);

    const toRow = (createdAt, amount, type, status, reference) => {
      const d = createdAt ? new Date(createdAt) : new Date();
      return {
        date: d.toISOString().slice(0, 10),
        time: d.toTimeString().slice(0, 8),
        amount_usd: Number(amount || 0),
        type,
        status,
        reference: reference || '',
      };
    };

    const rows = [
      ...payments.rows.map((r) => toRow(r.created_at, r.amount_usd, 'Pago', 'Completado', r.reference || r.method)),
      ...manual.rows.map((r) => toRow(r.created_at, r.amount_usd, 'Depósito manual', r.status === 'confirmed' ? 'Confirmado' : 'Pendiente', [r.currency, r.network].filter(Boolean).join(' '))),
      ...invoices.rows.map((r) => {
        const st = String(r.status == null ? '' : r.status).toLowerCase();
        const credited = Boolean(
          r.balance_credited === true ||
            r.balance_credited === 1 ||
            String(r.balance_credited).toLowerCase() === 'true'
        );
        let statusLabel = 'Pendiente de pago';
        if (credited) statusLabel = 'Acreditado al saldo';
        else if (st === 'paying') statusLabel = 'Confirmando pago (blockchain)';
        else if (st === 'paid' || st === 'completed' || st === 'success') {
          statusLabel = 'Pagado en OxaPay — aún no en saldo';
        }
        return toRow(r.created_at, r.amount_usd, 'OxaPay', statusLabel, r.track_id);
      }),
    ].sort((a, b) => {
      const da = a.date + ' ' + a.time;
      const db = b.date + ' ' + b.time;
      return db.localeCompare(da);
    });

    res.json({ ok: true, transactions: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: 'Error al listar transacciones' });
  }
});

// Los clientes NO pueden abonarse saldo con POST /topup. Solo: Admin, OxaPay o depósito manual confirmado.
router.post('/topup', (req, res) => {
  res.status(405).json({
    ok: false,
    message: 'Recarga manual desactivada. Usa Crypto (OxaPay) o indica tu envío en "Recarga manual (cripto)" y espera la confirmación.',
  });
});

// Direcciones de billetera cripto para recarga manual (respaldo si OxaPay falla).
// Variable CRYPTO_WALLETS = JSON array: [{"currency":"BTC","network":"Bitcoin","address":"bc1...","logo":"₿"}, ...]
function getCryptoWallets() {
  try {
    const raw = process.env.CRYPTO_WALLETS;
    if (raw && raw.trim()) {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    }
  } catch (e) {
    console.warn('CRYPTO_WALLETS inválido:', e.message);
  }
  return [
    { currency: 'BTC', network: 'Bitcoin', address: process.env.CRYPTO_BTC_ADDRESS || '', logo: '₿' },
    { currency: 'ETH', network: 'Ethereum', address: process.env.CRYPTO_ETH_ADDRESS || '', logo: 'Ξ' },
    { currency: 'USDT', network: 'TRC20', address: process.env.CRYPTO_USDT_TRC20_ADDRESS || '', logo: '₮' },
  ].filter((w) => w.address);
}

router.get('/crypto-wallets', (req, res) => {
  const wallets = getCryptoWallets();
  res.json({ ok: true, wallets });
});

// El cliente indica que envió X USD por una red + hash de la transacción. Se rastrea en blockchain y se acredita automáticamente al confirmarse.
const MANUAL_DEPOSIT_MAX_USD = 5000;
router.post('/manual-deposit', manualDepositLimiter, async (req, res) => {
  const amount = Number(req.body?.amount_usd || 0);
  const currency = String(req.body?.currency || '').trim().toUpperCase();
  const txHash = String(req.body?.tx_hash || '').trim().slice(0, 255);
  const network = String(req.body?.network || '').trim().slice(0, 60);
  if (!amount || amount <= 0) return res.status(400).json({ ok: false, message: 'Monto inválido' });
  if (amount > MANUAL_DEPOSIT_MAX_USD) return res.status(400).json({ ok: false, message: `El monto máximo por depósito manual es $${MANUAL_DEPOSIT_MAX_USD} USD. Para montos mayores contacta al soporte.` });
  if (!currency) return res.status(400).json({ ok: false, message: 'Indica la moneda/red' });
  if (!txHash) return res.status(400).json({ ok: false, message: 'El hash de la transacción (TX Hash) es obligatorio para rastrear el pago y acreditar automáticamente.' });

  // Clientes creados por un reseller: solo el admin puede acreditarles saldo, no ellos mismos.
  try {
    const parentRow = await db.pool.query(
      `SELECT parent_reseller_id FROM users WHERE id = $1 LIMIT 1`,
      [req.user.userId]
    );
    if (parentRow.rows[0]?.parent_reseller_id != null) {
      return res.status(403).json({
        ok: false,
        message: 'Tu cuenta es gestionada por tu proveedor. Contacta a tu proveedor o al administrador para recargar tu saldo.',
      });
    }
  } catch (e) {
    console.error('[billing] error verificando parent_reseller_id (manual):', e.message);
  }

  // Resellers: recarga de $50 a $500 (configurable con RESELLER_MIN_RECHARGE_USD / RESELLER_MAX_RECHARGE_USD)
  try {
    const uRow = await db.pool.query(
      `SELECT reseller_rate_usd_per_min FROM users WHERE id = $1 LIMIT 1`,
      [req.user.userId]
    );
    const isReseller = uRow.rows[0]?.reseller_rate_usd_per_min != null;
    const resellerMin = Number(process.env.RESELLER_MIN_RECHARGE_USD || '50');
    const resellerMax = Number(process.env.RESELLER_MAX_RECHARGE_USD || '500');
    if (isReseller && amount < resellerMin) {
      return res.status(400).json({
        ok: false,
        message: `El monto mínimo de recarga para cuentas reseller es $${resellerMin.toFixed(2)} USD.`,
      });
    }
    if (isReseller && amount > resellerMax) {
      return res.status(400).json({
        ok: false,
        message: `El monto máximo de recarga por operación es $${resellerMax.toFixed(2)} USD.`,
      });
    }
  } catch (e) {
    console.error('[billing] error verificando reseller mínimo (manual):', e.message);
  }
  try {
    const r = await db.pool.query(
      `INSERT INTO pending_manual_deposits (user_id, amount_usd, currency, network, tx_hash, status)
       VALUES ($1, $2, $3, $4, $5, 'pending')
       RETURNING id, amount_usd, currency, network, created_at`,
      [req.user.userId, amount, currency, network || null, txHash]
    );
    res.status(201).json({ ok: true, deposit: r.rows[0], message: 'Registrado. Rastrearemos la transacción en la red; cuando se confirme se acreditará el monto automáticamente.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: safeError(err) });
  }
});

/* ── GET /billing/phone-lookup?q=NUMBER — identifica empresa por número ──────
 * Flujo:
 *   1. Retorna del cache in-memory si hay hit reciente (24 h)
 *   2. Consulta DuckDuckGo Instant Answer API (gratis, sin API key)
 *   3. Si DuckDuckGo da nombre pero no dominio, intenta Clearbit Autocomplete
 * Resultado: { company: string|null, domain: string|null }
──────────────────────────────────────────────────────────────────────────── */
const _phoneLookupCache = new Map(); // digits → { company, domain, ts }
const PHONE_CACHE_TTL   = 24 * 60 * 60 * 1000; // 24 h

router.get('/phone-lookup', async (req, res) => {
  const digits = String(req.query.q || '').replace(/\D/g, '').slice(0, 20);
  if (digits.length < 7) return res.json({ company: null, domain: null });

  // 1. Cache hit
  const hit = _phoneLookupCache.get(digits);
  if (hit && Date.now() - hit.ts < PHONE_CACHE_TTL) {
    return res.json({ company: hit.company, domain: hit.domain });
  }

  let company = null;
  let domain  = null;

  try {
    // 2. DuckDuckGo Instant Answer (server-side, sin CORS)
    const ddgUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(digits)}&format=json&no_redirect=1&skip_disambig=1&no_html=1`;
    const ddgRes = await fetch(ddgUrl, {
      signal: AbortSignal.timeout(5000),
      headers: { 'User-Agent': 'NovaDialer-PhoneWidget/1.0' },
    });
    const ddg = await ddgRes.json();

    // AbstractSource = nombre de la fuente (empresa/Wikipedia page title)
    if (ddg.AbstractSource && ddg.AbstractSource.trim()) {
      company = ddg.AbstractSource.trim();
    }
    // AbstractURL = URL del artículo → extrae dominio real de la empresa
    if (ddg.AbstractURL && ddg.AbstractURL.trim()) {
      try {
        const u = new URL(ddg.AbstractURL);
        const host = u.hostname.replace(/^www\./, '');
        // Filtra dominios wiki/encyclopedia que no son el sitio real de la empresa
        if (!host.includes('wikipedia') && !host.includes('wikidata') && !host.includes('wikimedia')) {
          domain = host;
        }
      } catch {}
    }
    // Entity → nombre oficial si está disponible
    if (!company && ddg.Entity) company = ddg.Entity;

    // 3. Si tenemos nombre pero no dominio → Clearbit Autocomplete (gratis)
    if (company && !domain) {
      try {
        const cbUrl = `https://autocomplete.clearbit.com/v1/companies/suggest?query=${encodeURIComponent(company)}`;
        const cbRes = await fetch(cbUrl, { signal: AbortSignal.timeout(3000) });
        const cbData = await cbRes.json();
        if (Array.isArray(cbData) && cbData[0]?.domain) {
          domain = cbData[0].domain;
        }
      } catch {}
    }
  } catch (err) {
    console.warn('[phone-lookup] error:', err.message);
  }

  // Guardar en cache (incluso resultados null para evitar re-hits)
  _phoneLookupCache.set(digits, { company, domain, ts: Date.now() });
  res.json({ company, domain });
});

/* ── GET /billing/live — estado de llamadas en tiempo real (SOLO cache) ─────
 *
 * Fuente única de verdad: callEventCache, alimentado por /authorize (OK o DENY)
 * y vaciado por /finalize. Esto garantiza sincronía exacta con el softphone:
 *   • Llamada activa   → Asterisk llamó /authorize OK → entrada en cache
 *   • Llamada terminó  → Asterisk llamó /finalize    → cache limpiado
 *   • Sin balance      → Asterisk llamó /authorize DENY → entrada 30 s → lock screen
 *
 * NO se consulta call_billing_sessions: así se evitan sesiones "reserved" stale
 * que nunca se finalizaron y aparecerían como llamadas activas falsas en el widget.
 *
 * Admin → ve todos los usuarios en cache
 * Usuario regular → ve solo sus propias entradas
──────────────────────────────────────────────────────────────────────────── */
router.get('/live', (req, res) => {
  try {
    const isAdmin = isAdminUsername(req.user.username);
    const userId  = String(req.user.userId);

    const allEvents = getRecentCallEvents(); // purga expirados automáticamente

    const sessions = allEvents
      .filter(ev => ev.userId === userId)
      .map(ev => ({
        id:           ev.id,
        destination:  ev.destination,
        rate_usd:     0,
        reserved_usd: 0,
        created_at:   ev.createdAt,
        status:       ev.authorized ? 'reserved' : 'calling',
        username:     ev.username,
      }));

    res.json({ sessions });
  } catch (err) {
    res.status(500).json({ sessions: [], error: safeError(err) });
  }
});

/* ── GET /billing/logo-url?domain=53.com — URL del logo más confiable ────────
 *
 * Estrategia:
 *   1. Cache in-memory 24h — respuesta instantánea en segunda llamada
 *   2. Promise.any() sobre 7 HEAD requests en paralelo:
 *        • apple-touch-icon.png (estándar iOS — 180x180, alta calidad)
 *        • Clearbit Logo API
 *        • favicon-192x192.png (Android Chrome estándar)
 *   3. Fallback final: gstatic faviconV2 (Google siempre devuelve algo)
 *
 * Sin auth requerida para las imágenes (son públicas) pero el endpoint sí
 * requiere token JWT (via authUserMiddleware) para evitar abuso.
──────────────────────────────────────────────────────────────────────────── */
const _logoDomainCache = new Map(); // domain → { url: string, ts: number }
const LOGO_URL_TTL     = 24 * 60 * 60 * 1000; // 24 h

router.get('/logo-url', async (req, res) => {
  const rawDomain = String(req.query.domain || '');
  // Solo caracteres válidos para un hostname
  const domain = rawDomain.replace(/[^a-zA-Z0-9.\-]/g, '').toLowerCase().slice(0, 100);
  if (!domain || !domain.includes('.')) return res.json({ url: null });

  // 1. Cache hit — respuesta instantánea
  const hit = _logoDomainCache.get(domain);
  if (hit && Date.now() - hit.ts < LOGO_URL_TTL) {
    return res.json({ url: hit.url });
  }

  // Helper: HEAD request → devuelve url si es una imagen válida, throw si no
  const tryHead = async (url) => {
    const r = await fetch(url, {
      method:   'HEAD',
      signal:   AbortSignal.timeout(3500),
      redirect: 'follow',
      headers:  { 'User-Agent': 'Mozilla/5.0 (compatible; NovaDialer/1.0)' },
    });
    const ct = r.headers.get('content-type') || '';
    // Aceptar png/jpeg/gif/webp/svg — rechazar .ico (muy pequeños) y errores
    if (r.ok && ct.startsWith('image/') && !ct.includes('x-icon') && !ct.includes('vnd.microsoft')) {
      return url;
    }
    throw new Error('not a usable image');
  };

  // 2. Candidatos en paralelo — gana el primero que responda con imagen válida
  const candidates = [
    // apple-touch-icon: iOS home screen icon, tipicamente 180x180 PNG de alta calidad
    `https://www.${domain}/apple-touch-icon.png`,
    `https://${domain}/apple-touch-icon.png`,
    `https://www.${domain}/apple-touch-icon-precomposed.png`,
    `https://${domain}/apple-touch-icon-precomposed.png`,
    // Clearbit: logos vectoriales de alta calidad para empresas conocidas
    `https://logo.clearbit.com/${domain}`,
    // Android Chrome standard — 192x192
    `https://www.${domain}/favicon-192x192.png`,
    `https://${domain}/favicon-192x192.png`,
    // Android 196px variant
    `https://${domain}/favicon-196x196.png`,
  ];

  let found = await Promise.any(candidates.map(u => tryHead(u))).catch(() => null);

  // 3. Fallback garantizado: Google gstatic siempre devuelve algo (usa Chrome's favicon DB)
  if (!found) {
    found = `https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://${domain}&size=256`;
  }

  _logoDomainCache.set(domain, { url: found, ts: Date.now() });
  res.json({ url: found });
});

module.exports = router;


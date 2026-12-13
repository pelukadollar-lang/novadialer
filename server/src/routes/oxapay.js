const express = require('express');
const router = express.Router();
const db = require('../db');
const { creditOxapayTrack } = require('../oxapayCredit');
const { safeError } = require('../config');
const crypto = require('crypto');

const WEBHOOK_SECRET = (process.env.OXAPAY_WEBHOOK_SECRET || '').trim();
const MERCHANT_API_KEY = (process.env.OXAPAY_MERCHANT_API_KEY || '').trim();
const isProd = process.env.NODE_ENV === 'production';

if (isProd && !WEBHOOK_SECRET && !MERCHANT_API_KEY) {
  console.error('[SECURITY] CRÍTICO: ni OXAPAY_MERCHANT_API_KEY ni OXAPAY_WEBHOOK_SECRET. El webhook no puede validar firmas.');
}

/**
 * OxaPay firma el callback con HMAC-SHA512 del body RAW usando MERCHANT_API_KEY (header "HMAC").
 * Ver: https://docs.oxapay.com/webhook
 * Opcional: X-Webhook-Secret si configuraste un secreto adicional (no lo envía OxaPay por defecto).
 */
function verifyOxapayCallback(req) {
  const hmacHeader = String(req.headers.hmac || req.headers.HMAC || '').trim();

  if (MERCHANT_API_KEY && req.rawBody && Buffer.isBuffer(req.rawBody) && hmacHeader) {
    const calculated = crypto.createHmac('sha512', MERCHANT_API_KEY).update(req.rawBody).digest('hex');
    try {
      const a = Buffer.from(String(calculated).toLowerCase(), 'hex');
      const b = Buffer.from(String(hmacHeader).toLowerCase(), 'hex');
      if (a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b)) {
        return true;
      }
    } catch {
      /* hex inválido */
    }
  }

  if (WEBHOOK_SECRET) {
    const provided = String(req.headers['x-webhook-secret'] || req.body?.webhook_secret || '').trim();
    const expected = Buffer.from(WEBHOOK_SECRET);
    const actual = Buffer.from(provided.padEnd(WEBHOOK_SECRET.length, '\0').slice(0, WEBHOOK_SECRET.length));
    const match = provided.length === WEBHOOK_SECRET.length && crypto.timingSafeEqual(expected, actual);
    if (match) return true;
  }

  return false;
}

/** Estados de pago confirmado (doc OxaPay: segundo IPN con status "Paid"). */
function isPaidStatus(statusRaw) {
  const status = String(statusRaw || '').toLowerCase().trim();
  return status === 'paid' || status === 'completed' || status === 'success';
}

/**
 * Callback/webhook de OxaPay.
 * Debe responder HTTP 200 con cuerpo "ok" para que OxaPay no reintente (doc oficial).
 */
router.post('/callback', async (req, res) => {
  if (!verifyOxapayCallback(req)) {
    if (isProd) {
      console.warn('[OxaPay callback] 403: HMAC inválido o falta MERCHANT_API_KEY / header HMAC, o X-Webhook-Secret no coincide.');
      return res.status(403).json({ ok: false, message: 'Webhook no autorizado' });
    }
    console.warn('[OxaPay callback] DEV: aceptando sin verificación HMAC (NODE_ENV!=production)');
  }

  const body = req.body || {};

  // Payouts: mismo endpoint pero no son recargas NovaDialer
  const type = String(body.type || '').toLowerCase();
  if (type === 'payout') {
    return res.status(200).type('text/plain').send('ok');
  }

  const trackId = body.track_id || body.trackId || body.track;
  const status = String(body.status || body.payment_status || body.state || 'unknown').toLowerCase();

  if (!trackId) {
    return res.status(400).json({ ok: false, message: 'Falta track_id' });
  }

  try {
    const paid = isPaidStatus(body.status || body.payment_status || body.state || '');

    await db.pool.query(
      `UPDATE oxapay_invoices SET status = $1, paid_at = CASE WHEN $2 THEN CURRENT_TIMESTAMP ELSE paid_at END
       WHERE track_id = $3`,
      [status, paid, String(trackId)]
    );

    if (paid) {
      const cr = await creditOxapayTrack(String(trackId), { markPaid: false });
      if (!cr.ok && cr.code !== 'already_credited') {
        console.error('[OxaPay callback] creditOxapayTrack', String(trackId), cr.message || cr.code);
      } else if (cr.ok) {
        console.log('[OxaPay callback] Saldo acreditado', { trackId: String(trackId), code: cr.code, userId: cr.userId });
      }
    }

    res.status(200).type('text/plain').send('ok');
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: safeError(err) });
  }
});

module.exports = router;

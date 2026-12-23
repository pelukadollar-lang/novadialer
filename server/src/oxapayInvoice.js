/**
 * Crear una factura OxaPay para recargar saldo. Lo usan la web (routes/billing.js)
 * y el bot de Telegram, para no duplicar la lógica (límites de reseller, llamada a OxaPay, guardado en BD).
 */
const db = require('./db');

async function createOxapayInvoice(userId, amountUsd) {
  const amount = Number(amountUsd);
  if (!amount || amount <= 0) return { ok: false, message: 'Monto inválido' };

  try {
    const parentRow = await db.pool.query('SELECT parent_reseller_id FROM users WHERE id = $1 LIMIT 1', [userId]);
    if (parentRow.rows[0]?.parent_reseller_id != null) {
      return { ok: false, message: 'Tu cuenta es gestionada por tu proveedor. Contacta a tu proveedor o al administrador para recargar tu saldo.' };
    }
  } catch (e) { console.error('[oxapayInvoice] parent_reseller_id:', e.message); }

  try {
    const uRow = await db.pool.query('SELECT reseller_rate_usd_per_min FROM users WHERE id = $1 LIMIT 1', [userId]);
    const isReseller = uRow.rows[0]?.reseller_rate_usd_per_min != null;
    const resellerMin = Number(process.env.RESELLER_MIN_RECHARGE_USD || '50');
    const resellerMax = Number(process.env.RESELLER_MAX_RECHARGE_USD || '500');
    if (isReseller && amount < resellerMin) return { ok: false, message: `El monto mínimo de recarga para cuentas reseller es $${resellerMin.toFixed(2)} USD.` };
    if (isReseller && amount > resellerMax) return { ok: false, message: `El monto máximo de recarga por operación es $${resellerMax.toFixed(2)} USD.` };
  } catch (e) { console.error('[oxapayInvoice] reseller check:', e.message); }

  const apiKey = (process.env.OXAPAY_MERCHANT_API_KEY || '').trim();
  if (!apiKey) return { ok: false, message: 'Falta OXAPAY_MERCHANT_API_KEY en el servidor' };

  const returnUrl = (process.env.OXAPAY_RETURN_URL || 'http://localhost:3000').trim();
  const callbackUrl = (process.env.OXAPAY_CALLBACK_URL || 'http://localhost:4000/api/oxapay/callback').trim();
  const sandbox = String(process.env.OXAPAY_SANDBOX || '').toLowerCase() === 'true' || process.env.OXAPAY_SANDBOX === '1';
  const envFlag = (v) => ['1', 'true', 'yes'].includes(String(v == null ? '' : v).trim().toLowerCase());
  const autoWithdrawal = envFlag(process.env.OXAPAY_AUTO_WITHDRAWAL);
  const mixedPayment = envFlag(process.env.OXAPAY_MIXED_PAYMENT);
  const toCurrency = (process.env.OXAPAY_INVOICE_TO_CURRENCY || '').trim();

  try {
    const orderId = `cs_${userId}_${Date.now()}`;
    const body = {
      amount, currency: 'USD', lifetime: 120, fee_paid_by_payer: 1,
      callback_url: callbackUrl, return_url: returnUrl, order_id: orderId,
      description: `Glizzy Zaza TopUp $${amount.toFixed(2)}`, sandbox,
    };
    if (autoWithdrawal) body.auto_withdrawal = true;
    if (mixedPayment) body.mixed_payment = true;
    if (toCurrency) body.to_currency = toCurrency;

    const resp = await fetch('https://api.oxapay.com/v1/payment/invoice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'merchant_api_key': apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const json = await resp.json().catch(() => null);
    if (!resp.ok || !json || !json.data?.payment_url || !json.data?.track_id) {
      const msg = json?.message || json?.error?.message || 'Error creando invoice en OxaPay';
      return { ok: false, message: msg };
    }
    const trackId = json.data.track_id;
    const paymentUrl = json.data.payment_url;
    await db.pool.query(
      `INSERT INTO oxapay_invoices (user_id, track_id, amount_usd, status, payment_url) VALUES ($1,$2,$3,'pending',$4)`,
      [userId, trackId, amount, paymentUrl]
    );
    return { ok: true, track_id: trackId, payment_url: paymentUrl, expired_at: json.data.expired_at || null };
  } catch (err) {
    console.error('[oxapayInvoice]', err.message);
    return { ok: false, message: 'Error de conexión con OxaPay' };
  }
}

module.exports = { createOxapayInvoice };

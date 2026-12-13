/**
 * Envío de correo (recuperar contraseña) vía SMTP (Gmail, Outlook, etc.).
 * Variables: SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, EMAIL_FROM, FRONTEND_URL
 */
const nodemailer = require('nodemailer');

const FRONTEND_URL = (process.env.FRONTEND_URL || process.env.ALLOWED_ORIGIN || 'https://www.novadialer.us').replace(/\/$/, '');
const FROM = process.env.EMAIL_FROM || process.env.SMTP_USER || 'noreply@novadialer.us';

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;
  const host = process.env.SMTP_HOST;
  const port = parseInt(process.env.SMTP_PORT || '587', 10);
  const secure = process.env.SMTP_SECURE === 'true' || process.env.SMTP_SECURE === '1';
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!host || !user || !pass) {
    return null;
  }
  transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
    connectionTimeout: 30000,
    greetingTimeout: 30000,
    requireTLS: port === 587,
  });
  return transporter;
}

async function sendPasswordResetEmail(to, resetToken, userName = '') {
  const trans = getTransporter();
  if (!trans) {
    console.warn('[email] SMTP no configurado (SMTP_HOST, SMTP_USER, SMTP_PASS).');
    return { sent: false, error: 'Servidor de correo no configurado' };
  }
  const resetLink = `${FRONTEND_URL}/reset-password?token=${encodeURIComponent(resetToken)}`;
  const subject = 'NovaDialer – Restablecer tu contraseña';
  const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Restablecer contraseña</title></head>
<body style="font-family: system-ui, sans-serif; line-height: 1.5; color: #1f2937; max-width: 520px; margin: 0 auto; padding: 24px;">
  <div style="margin-bottom: 24px;">
    <strong style="color: #CE1126;">Nova</strong><strong style="color: #1e3a5f;">Dialer</strong>
  </div>
  <h2 style="color: #111; font-size: 1.25rem;">Restablecer contraseña</h2>
  <p>${userName ? `Hola, ${userName}.` : 'Hola.'}</p>
  <p>Has solicitado restablecer la contraseña de tu cuenta en NovaDialer. Haz clic en el enlace siguiente para elegir una nueva contraseña (válido durante 1 hora):</p>
  <p style="margin: 20px 0;">
    <a href="${resetLink}" style="display: inline-block; padding: 12px 24px; background: #CE1126; color: #fff; text-decoration: none; border-radius: 6px; font-weight: 600;">Restablecer contraseña</a>
  </p>
  <p style="font-size: 0.875rem; color: #6b7280;">Si no solicitaste este cambio, ignora este correo. Tu contraseña no se modificará.</p>
  <p style="font-size: 0.875rem; color: #9ca3af; margin-top: 32px;">NovaDialer Dialer</p>
</body>
</html>`;
  const text = `Restablecer contraseña en NovaDialer\n\nEnlace (válido 1 hora):\n${resetLink}\n\nSi no solicitaste este cambio, ignora este correo.`;
  try {
    await trans.sendMail({ from: FROM, to, subject, text, html });
    return { sent: true };
  } catch (err) {
    console.error('[email] Error enviando correo:', err.message);
    return { sent: false, error: err.message };
  }
}

/**
 * Alerta de saldo bajo para resellers.
 * Se dispara cuando el balance cae por debajo del umbral RESELLER_LOW_BALANCE_ALERT_USD.
 */
async function sendLowBalanceAlert(to, userName, currentBalance, threshold) {
  const trans = getTransporter();
  if (!trans) {
    console.warn('[email] SMTP no configurado — no se envió alerta de saldo bajo.');
    return { sent: false };
  }
  const bal = Number(currentBalance || 0).toFixed(2);
  const thr = Number(threshold || 0).toFixed(2);
  const subject = `⚠️ NovaDialer — Saldo bajo: $${bal} USD`;
  const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Saldo bajo</title></head>
<body style="font-family: system-ui, sans-serif; line-height: 1.5; color: #1f2937; max-width: 520px; margin: 0 auto; padding: 24px;">
  <div style="margin-bottom: 24px;">
    <strong style="color: #CE1126;">Nova</strong><strong style="color: #1e3a5f;">Dialer</strong>
  </div>
  <h2 style="color: #b91c1c; font-size: 1.25rem;">⚠️ Saldo bajo — acción requerida</h2>
  <p>${userName ? `Hola, <strong>${userName}</strong>.` : 'Hola.'}</p>
  <p>Tu saldo de llamadas ha caído por debajo de <strong>$${thr} USD</strong>.</p>
  <p style="font-size: 1.1rem; font-weight: 700; color: #b91c1c;">Saldo actual: $${bal} USD</p>
  <p>Cuando el saldo llegue a <strong>$0.00</strong> las llamadas de tus clientes serán rechazadas automáticamente. Recarga ahora para evitar interrupciones del servicio.</p>
  <p style="margin: 24px 0;">
    <a href="${FRONTEND_URL}" style="display: inline-block; padding: 12px 24px; background: #CE1126; color: #fff; text-decoration: none; border-radius: 6px; font-weight: 600;">Recargar ahora →</a>
  </p>
  <p style="font-size: 0.875rem; color: #9ca3af; margin-top: 32px;">NovaDialer Dialer — Notificación automática</p>
</body>
</html>`;
  const text = `Saldo bajo en NovaDialer\n\nHola${userName ? `, ${userName}` : ''}.\n\nTu saldo actual es $${bal} USD, por debajo del umbral de $${thr} USD.\nRecarga en: ${FRONTEND_URL}`;
  try {
    await trans.sendMail({ from: FROM, to, subject, text, html });
    console.log(`[email] Alerta saldo bajo enviada a ${to} (balance=$${bal})`);
    return { sent: true };
  } catch (err) {
    console.error('[email] Error enviando alerta saldo bajo:', err.message);
    return { sent: false, error: err.message };
  }
}

module.exports = { sendPasswordResetEmail, sendLowBalanceAlert, getTransporter };

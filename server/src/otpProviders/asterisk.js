/**
 * otpProviders/asterisk.js
 *
 * Proveedor OTP que origina llamadas via el agente sync del VPS (HTTP).
 * Railway llama al agente en ASTERISK_SYNC_URL/otp-call con el secret,
 * y el agente se conecta a AMI localmente (127.0.0.1:5038).
 *
 * Variables de entorno requeridas (Railway):
 *   OTP_PROVIDER=asterisk
 *   ASTERISK_SYNC_URL=http://...:9999/sync   (ya existe)
 *   ASTERISK_SYNC_SECRET=...                  (ya existe)
 *   ASTERISK_OTP_TRUNK=reseller-490
 *   ASTERISK_OTP_CALLERID=1286
 *   ASTERISK_AMI_USER=novadialer_otp
 *   ASTERISK_AMI_SECRET=Novadialer2024otp!
 *   OTP_WEBHOOK_BASE_URL=https://www.novadialer.us
 */

'use strict';

function cfg(key, def = '') {
  return (process.env[key] || def).trim();
}

function getOtpCallUrl() {
  const base = cfg('ASTERISK_SYNC_URL').replace(/\/sync.*$/, '');
  return `${base}/otp-call`;
}

function getOtpHangupUrl() {
  const base = cfg('ASTERISK_SYNC_URL').replace(/\/sync.*$/, '');
  return `${base}/otp-hangup`;
}

// ─── Mapa callId para hangup ──────────────────────────────────────────────────
const callMap = new Map();

// ─── API del proveedor ────────────────────────────────────────────────────────

async function makeCall({ to, from, voiceUrl, statusUrl, voiceMsg }) {
  const url     = getOtpCallUrl();
  const secret  = cfg('ASTERISK_SYNC_SECRET');
  const trunk   = cfg('ASTERISK_OTP_TRUNK',   'reseller-490');
  const callerId= cfg('ASTERISK_OTP_CALLERID', '1286');
  const amiUser = cfg('ASTERISK_AMI_USER',    'novadialer_otp');
  const amiSecret= cfg('ASTERISK_AMI_SECRET', '');

  if (!secret) throw new Error('ASTERISK_SYNC_SECRET no configurado en Railway.');
  if (!url || url === '/otp-call') throw new Error('ASTERISK_SYNC_URL no configurado en Railway.');

  const payload = JSON.stringify({ secret, to, trunk, callerId, voiceUrl, statusUrl, amiUser, amiSecret, voiceMsg });

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
    signal: AbortSignal.timeout(12000),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status} desde agente OTP`);
  }

  const callId = data.callId || `otp-${Date.now()}`;
  callMap.set(callId, { to, trunk });
  console.log(`[otp/asterisk] Originate OK → ${to} via ${trunk} | callId=${callId}`);
  return { callId };
}

async function hangupCall(callId) {
  const info = callMap.get(callId);
  callMap.delete(callId);
  if (!callId) return;

  const secret   = cfg('ASTERISK_SYNC_SECRET');
  const amiUser  = cfg('ASTERISK_AMI_USER',  'novadialer_otp');
  const amiSecret= cfg('ASTERISK_AMI_SECRET', '');
  if (!secret) { console.warn('[otp/asterisk] hangupCall: ASTERISK_SYNC_SECRET no configurado, no se puede colgar.'); return; }

  try {
    const res = await fetch(getOtpHangupUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, callId, amiUser, amiSecret }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json().catch(() => ({}));
    console.log(`[otp/asterisk] Hangup → callId=${callId}${info ? ' (' + info.to + ')' : ''} | ok=${data.ok} | hung=${data.hung} ${data.note || ''}`);
  } catch (err) {
    console.error('[otp/asterisk] Error al colgar:', err.message);
  }
}

// ─── Respuestas de voz ────────────────────────────────────────────────────────
// En modo AMI+dialplan el dialplan maneja la voz localmente.
// El webhook /gather recibe los dígitos y responde con texto plano "verified" o "retry".

function buildVoiceResponse() {
  return { contentType: 'text/plain', body: '' };
}
function buildRetryResponse() {
  return { contentType: 'text/plain', body: '' };
}
function buildSuccessResponse() {
  return { contentType: 'text/plain', body: 'verified' };
}
function buildFailResponse() {
  return { contentType: 'text/plain', body: 'failed' };
}

function extractDigits(body) {
  return String(body?.digits || body?.Digits || '').trim();
}

function extractCallStatus(body) {
  return String(body?.callStatus || body?.DialStatus || '').trim().toLowerCase();
}

module.exports = {
  makeCall,
  hangupCall,
  buildVoiceResponse,
  buildRetryResponse,
  buildSuccessResponse,
  buildFailResponse,
  extractDigits,
  extractCallStatus,
};

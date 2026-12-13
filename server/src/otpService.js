/**
 * otpService.js — Servicio OTP agnóstico al proveedor.
 *
 * El proveedor real se selecciona con OTP_PROVIDER en Railway:
 *   OTP_PROVIDER = twilio | vonage | plivo | asterisk
 *
 * Flujo:
 *   1. Agente inicia OTP desde el panel → se genera código de 6 dígitos
 *   2. El código se muestra al agente en pantalla
 *   3. El proveedor llama al número del cliente
 *   4. El cliente escucha "ingrese su código de X dígitos + #"
 *   5. El agente le dice el código → cliente lo marca en su teléfono
 *   6. Sistema valida → verified ✅ / failed ❌
 *   7. Panel actualiza estado en tiempo real (polling 800ms)
 */

const { getProvider, getFromNumber } = require('./otpProviders/index');
const { getOtpVoiceMessage } = require('./appSettings');

// ─── Configuración ───────────────────────────────────────────────────────────
const OTP_DIGITS      = parseInt(process.env.OTP_DIGITS       || '6',   10);
const OTP_TTL_MS      = parseInt(process.env.OTP_TTL_SECONDS  || '300', 10) * 1000;
const OTP_MAX_RETRIES = parseInt(process.env.OTP_MAX_RETRIES  || '3',   10);
const OTP_LANGUAGE    = (process.env.OTP_LANGUAGE || 'es-MX').trim();
// Reintentos de MARCADO (no contestó / ocupado) — distinto de OTP_MAX_RETRIES (código incorrecto)
const OTP_MAX_CALL_ATTEMPTS = parseInt(process.env.OTP_MAX_CALL_ATTEMPTS || '3', 10);
const OTP_REDIAL_DELAY_MS   = parseInt(process.env.OTP_REDIAL_DELAY_MS   || '3000', 10);

// ─── Store en memoria ────────────────────────────────────────────────────────
const sessions = new Map();

// ─── Helpers ─────────────────────────────────────────────────────────────────
function generateCode() {
  const max = Math.pow(10, OTP_DIGITS);
  const min = Math.pow(10, OTP_DIGITS - 1);
  return String(Math.floor(min + Math.random() * (max - min)));
}

function isExpired(sess) { return Date.now() > sess.expiresAt; }
function isTerminal(s)   { return ['verified','failed','expired','cancelled','error','hangup'].includes(s); }

// Estados intermedios "en vivo" que no son terminales y no deben pisar un estado más avanzado
const LIVE_ORDER = ['calling', 'ringing', 'answered', 'waiting_code', 'thinking', 'retrying'];
function liveRank(s) { const i = LIVE_ORDER.indexOf(s); return i === -1 ? -1 : i; }

function getSession(phone) {
  const sess = sessions.get(phone);
  if (!sess) return null;
  if (isExpired(sess) && sess.status === 'waiting_code') {
    sess.status = 'expired';
    sessions.set(phone, sess);
  }
  return sess;
}

function getWebhookBase() {
  return (process.env.OTP_WEBHOOK_BASE_URL || process.env.FRONTEND_URL || '').replace(/\/$/, '').trim();
}

// ─── API pública ─────────────────────────────────────────────────────────────

async function send(phone, agentId) {
  const existing = getSession(phone);
  if (existing && !isTerminal(existing.status)) {
    return { ok: false, status: 409, message: 'Ya hay una verificación activa para este número.', currentStatus: existing.status };
  }

  const provider = getProvider();
  if (!provider) {
    return { ok: false, status: 503, message: 'OTP_PROVIDER no configurado en Railway. Valores válidos: twilio, vonage, plivo, asterisk.' };
  }

  const from = getFromNumber();
  if (!from) {
    return { ok: false, status: 503, message: 'Número de origen no configurado. Revisa TWILIO_PHONE_NUMBER / VONAGE_PHONE_NUMBER / PLIVO_PHONE_NUMBER / ASTERISK_OTP_CALLERID en Railway.' };
  }

  const base = getWebhookBase();
  if (!base) {
    return { ok: false, status: 503, message: 'OTP_WEBHOOK_BASE_URL no configurado. Necesario para que el proveedor envíe los dígitos al servidor.' };
  }

  const code     = generateCode();
  const voiceUrl = `${base}/api/otp/webhook/voice?phone=${encodeURIComponent(phone)}`;
  const statusUrl= `${base}/api/otp/webhook/status?phone=${encodeURIComponent(phone)}`;

  sessions.set(phone, {
    code,
    callId:         null,
    status:         'calling',
    retries:        0,
    callAttempt:    1,
    failReason:     null,
    partialDigits:  '',
    lastEventAt:    Date.now(),
    createdAt:      Date.now(),
    expiresAt:      Date.now() + OTP_TTL_MS,
    agentId:        agentId || null,
  });

  try {
    const voiceMsg = await getOtpVoiceMessage();
    const result = await provider.makeCall({ to: phone, from, voiceUrl, statusUrl, voiceMsg });
    const sess   = sessions.get(phone);
    if (sess) { sess.callId = result.callId; sessions.set(phone, sess); }
    console.log(`[otpService] ✅ Llamada iniciada → ${phone} | callId=${result.callId} | agente=${agentId}`);
    return { ok: true, callId: result.callId, code, message: 'Llamada iniciada.' };
  } catch (err) {
    sessions.delete(phone);
    console.error('[otpService] Error al llamar:', err.message);
    return { ok: false, status: 502, message: `Error al realizar la llamada: ${err.message}` };
  }
}

async function cancel(phone) {
  const sess = getSession(phone);
  if (!sess) return { ok: true, message: 'No había sesión activa.' };
  sess.status = 'cancelled';
  sessions.set(phone, sess);
  if (sess.callId) {
    const provider = getProvider();
    if (provider) await provider.hangupCall(sess.callId).catch(() => null);
  }
  return { ok: true, message: 'Verificación cancelada.' };
}

function status(phone) {
  const sess = getSession(phone);
  if (!sess) return { ok: true, status: 'idle' };
  return {
    ok:              true,
    status:          sess.status,
    callId:          sess.callId,
    expiresAt:       sess.expiresAt,
    partialDigits:   sess.partialDigits || '',
    digitsTotal:     OTP_DIGITS,
    retries:         sess.retries || 0,
    retriesLeft:     Math.max(OTP_MAX_RETRIES - (sess.retries || 0), 0),
    callAttempt:     sess.callAttempt || 1,
    maxCallAttempts: OTP_MAX_CALL_ATTEMPTS,
    failReason:      sess.failReason || null,
    lastEventAt:     sess.lastEventAt || null,
    ...(sess.status === 'verified' ? { verified: true } : {}),
  };
}

/** Vuelve a marcar el mismo número (no contestó / ocupado / colgó sin código), manteniendo el mismo código OTP. */
async function redial(phone) {
  const sess = getSession(phone);
  if (!sess || isTerminal(sess.status)) return;

  const provider = getProvider();
  const from     = getFromNumber();
  const base     = getWebhookBase();
  if (!provider || !from || !base) {
    sess.status = 'failed';
    sess.failReason = 'config';
    sessions.set(phone, sess);
    return;
  }

  const voiceUrl  = `${base}/api/otp/webhook/voice?phone=${encodeURIComponent(phone)}`;
  const statusUrl = `${base}/api/otp/webhook/status?phone=${encodeURIComponent(phone)}`;

  sess.status        = 'calling';
  sess.partialDigits = '';
  sess.lastEventAt   = Date.now();
  sessions.set(phone, sess);

  try {
    const voiceMsg = await getOtpVoiceMessage();
    const result   = await provider.makeCall({ to: phone, from, voiceUrl, statusUrl, voiceMsg });
    const s2 = sessions.get(phone);
    if (s2) { s2.callId = result.callId; sessions.set(phone, s2); }
    console.log(`[otpService] 🔁 Reintento ${sess.callAttempt}/${OTP_MAX_CALL_ATTEMPTS} → ${phone} | callId=${result.callId}`);
  } catch (err) {
    console.error('[otpService] Error en reintento de marcado:', err.message);
    const s2 = sessions.get(phone);
    if (s2) { s2.status = 'failed'; s2.failReason = 'redial-error'; sessions.set(phone, s2); }
  }
}

/** Actualiza el estado "en vivo" de la llamada sin pisar un estado más avanzado o terminal */
function setLiveStatus(phone, newStatus) {
  const sess = getSession(phone);
  if (!sess || isTerminal(sess.status)) return;
  const curRank = liveRank(sess.status);
  const newRank = liveRank(newStatus);
  // Solo avanza o se queda igual; nunca retrocede (ej: no vuelve a "ringing" tras "answered")
  if (newRank === -1) return;
  if (curRank !== -1 && newRank < curRank && newStatus !== 'retrying') return;
  sess.status = newStatus;
  sess.lastEventAt = Date.now();
  sessions.set(phone, sess);
}

/** Reporta un dígito marcado en tiempo real (antes de completar los 6).
 *  BLINDAJE: acepta el aviso si es más largo que el actual (cliente marcó más),
 *  o si es más corto pero llegó DESPUÉS en tiempo real (reintento tras código incorrecto).
 *  Nunca descarta un aviso más reciente por el hecho de ser más corto.
 */
function processDigitProgress(phone, partial) {
  const sess = getSession(phone);
  if (!sess || isTerminal(sess.status)) return;
  const next    = String(partial || '').replace(/\D/g, '').slice(0, OTP_DIGITS);
  const current = sess.partialDigits || '';

  // Descartar solo si el estado actual ya contiene este aviso como prefijo
  // (aviso duplicado o llegó tarde tras uno más completo del MISMO intento).
  // Pero si la sesión está en "retrying", el cliente empezó a marcar de nuevo
  // desde 0 → siempre aceptar.
  if (sess.status !== 'retrying' && current.startsWith(next) && current.length >= next.length) return;

  sess.partialDigits = next;
  sess.lastEventAt = Date.now();
  if (['answered', 'calling', 'ringing', 'retrying'].includes(sess.status)) {
    sess.status = 'waiting_code';
  }
  sessions.set(phone, sess);
}

/** Procesa dígitos recibidos del proveedor (webhook gather) */
function processDigits(phone, digits) {
  const provider = getProvider();
  const sess     = getSession(phone);
  const lang     = OTP_LANGUAGE;

  if (!sess || isTerminal(sess.status)) {
    return provider ? provider.buildFailResponse({ lang }) : { contentType: 'text/plain', body: 'ERROR' };
  }
  if (isExpired(sess)) {
    sess.status = 'expired';
    sessions.set(phone, sess);
    return provider.buildFailResponse({ lang });
  }

  const base      = getWebhookBase();
  const gatherUrl = `${base}/api/otp/webhook/gather?phone=${encodeURIComponent(phone)}`;

  // Momento de validación: el agente ve "verificando..." mientras se compara el código
  sess.status = 'thinking';
  sess.partialDigits = digits;
  sess.lastEventAt = Date.now();
  sessions.set(phone, sess);

  if (digits === sess.code) {
    sess.status = 'verified';
    sessions.set(phone, sess);
    console.log(`[otpService] ✅ Verificado → ${phone}`);
    return provider.buildSuccessResponse({ lang });
  }

  sess.retries += 1;
  const retriesLeft = OTP_MAX_RETRIES - sess.retries;
  if (retriesLeft <= 0) {
    sess.status = 'failed';
    sessions.set(phone, sess);
    console.log(`[otpService] ❌ Fallido (intentos agotados) → ${phone}`);
    return provider.buildFailResponse({ lang });
  }

  sess.status = 'retrying';
  sess.partialDigits = '';
  sessions.set(phone, sess);
  console.log(`[otpService] ⚠️ Código incorrecto → ${phone} (intentos restantes: ${retriesLeft})`);
  return provider.buildRetryResponse({ gatherUrl, digits: OTP_DIGITS, lang, retriesLeft });
}

/** Procesa eventos de estado de la llamada del proveedor (incluye eventos AMI en vivo) */
function processCallStatus(phone, rawStatus) {
  const sess = getSession(phone);
  if (!sess) return;
  const s = String(rawStatus || '').toLowerCase();

  if (['no-answer', 'no_answer', 'busy', 'unanswered'].includes(s)) {
    if (isTerminal(sess.status)) return;
    const attempt = sess.callAttempt || 1;
    if (attempt < OTP_MAX_CALL_ATTEMPTS) {
      sess.callAttempt = attempt + 1;
      sess.lastEventAt = Date.now();
      sessions.set(phone, sess);
      console.log(`[otpService] 📵 No contestó (intento ${attempt}/${OTP_MAX_CALL_ATTEMPTS}) → ${phone}. Reintentando en ${OTP_REDIAL_DELAY_MS}ms...`);
      setTimeout(() => { redial(phone).catch(() => null); }, OTP_REDIAL_DELAY_MS);
    } else {
      sess.status = 'failed';
      sess.failReason = 'no-answer';
      sess.lastEventAt = Date.now();
      sessions.set(phone, sess);
      console.log(`[otpService] ❌ Sin respuesta tras ${OTP_MAX_CALL_ATTEMPTS} intentos → ${phone}`);
    }
    return;
  }
  if (s === 'failed' || s === 'error') {
    if (!isTerminal(sess.status)) { sess.status = 'error'; sess.lastEventAt = Date.now(); sessions.set(phone, sess); }
    return;
  }
  if (s === 'hangup' || s === 'completed' || s === 'bye') {
    if (isTerminal(sess.status)) return;
    // Si colgó (ej: buzón de voz que no acepta DTMF) sin que el cliente llegara a marcar código,
    // se trata igual que "no contestó": reintenta el marcado en vez de dar por fallido de inmediato.
    const neverEnteredCode = !sess.partialDigits && sess.status !== 'thinking' && sess.status !== 'retrying';
    const attempt = sess.callAttempt || 1;
    if (neverEnteredCode && attempt < OTP_MAX_CALL_ATTEMPTS) {
      sess.callAttempt = attempt + 1;
      sess.lastEventAt = Date.now();
      sessions.set(phone, sess);
      console.log(`[otpService] 📴 Colgó sin ingresar código (intento ${attempt}/${OTP_MAX_CALL_ATTEMPTS}) → ${phone}. Reintentando en ${OTP_REDIAL_DELAY_MS}ms...`);
      setTimeout(() => { redial(phone).catch(() => null); }, OTP_REDIAL_DELAY_MS);
    } else {
      sess.status = 'hangup';
      sess.failReason = neverEnteredCode ? 'hangup-no-code' : (sess.failReason || null);
      sess.lastEventAt = Date.now();
      sessions.set(phone, sess);
    }
    return;
  }
  if (s === 'ringing' || s === 'ring') {
    setLiveStatus(phone, 'ringing');
    return;
  }
  if (['answered', 'answer', 'in-progress', 'active'].includes(s)) {
    setLiveStatus(phone, 'answered');
    return;
  }
}

/** Genera el TwiML/NCCO inicial (webhook voice) */
function getVoiceResponse(phone) {
  const provider  = getProvider();
  const base      = getWebhookBase();
  const gatherUrl = `${base}/api/otp/webhook/gather?phone=${encodeURIComponent(phone)}`;
  if (!provider) return { contentType: 'text/plain', body: '' };
  return provider.buildVoiceResponse({ gatherUrl, digits: OTP_DIGITS, lang: OTP_LANGUAGE });
}

/** Extrae dígitos del body del webhook según el proveedor activo */
function extractDigitsFromBody(body) {
  const provider = getProvider();
  if (!provider) return '';
  return provider.extractDigits(body);
}

/** Extrae estado de llamada del body del webhook */
function extractCallStatusFromBody(body) {
  const provider = getProvider();
  if (!provider) return '';
  return provider.extractCallStatus(body);
}

// ─── Limpieza automática ─────────────────────────────────────────────────────
setInterval(() => {
  const now = Date.now();
  let cleaned = 0;
  for (const [phone, sess] of sessions.entries()) {
    const age = now - (sess.createdAt || 0);
    if (isTerminal(sess.status) && age > 10 * 60 * 1000) { sessions.delete(phone); cleaned++; }
    else if (age > 20 * 60 * 1000) { sessions.delete(phone); cleaned++; }
  }
  if (cleaned) console.log(`[otpService] Limpieza: ${cleaned} sesiones eliminadas`);
}, 5 * 60 * 1000);

/** Fuerza manualmente el estado de una sesión activa desde el panel del agente */
function overrideStatus(phone, result) {
  const sess = getSession(phone);
  if (!sess || isTerminal(sess.status)) return false;
  sess.status = result; // 'verified' | 'failed'
  if (result === 'verified') sess.verified = true;
  sess.lastEventAt = Date.now();
  sessions.set(phone, sess);
  return true;
}

module.exports = { send, cancel, status, overrideStatus, processDigits, processCallStatus, processDigitProgress, getVoiceResponse, extractDigitsFromBody, extractCallStatusFromBody };

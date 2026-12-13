/**
 * Proveedor OTP: Plivo
 * Variables requeridas:
 *   PLIVO_AUTH_ID
 *   PLIVO_AUTH_TOKEN
 *   PLIVO_PHONE_NUMBER
 *
 * Plivo usa XML similar a TwiML.
 * Documentación: https://www.plivo.com/docs/voice
 */
let _client = null;
function client() {
  if (_client) return _client;
  const authId    = (process.env.PLIVO_AUTH_ID    || '').trim();
  const authToken = (process.env.PLIVO_AUTH_TOKEN || '').trim();
  if (!authId || !authToken) throw new Error('PLIVO_AUTH_ID y PLIVO_AUTH_TOKEN son requeridos.');
  const plivo = require('plivo');
  _client = new plivo.Client(authId, authToken);
  return _client;
}

async function makeCall({ to, from, voiceUrl, statusUrl }) {
  const c    = client();
  const resp = await c.calls.create(
    from.replace('+', ''),
    to.replace('+', ''),
    voiceUrl,
    { method: 'POST', callStatusCallbackUrl: statusUrl }
  );
  return { callId: resp.requestUuid || resp.request_uuid || 'unknown' };
}

async function hangupCall(callId) {
  try { await client().calls.hangup(callId); } catch {}
}

function buildVoiceResponse({ gatherUrl, digits, lang }) {
  return {
    contentType: 'text/xml',
    body: `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <GetDigits action="${gatherUrl}" method="POST" numDigits="${digits}" timeout="15" finishOnKey="#">
    <Speak language="${lang}">Bienvenido. Por favor ingrese su código de verificación de ${digits} dígitos seguido de la tecla numeral.</Speak>
  </GetDigits>
  <Speak language="${lang}">No recibimos su código. Por favor inténtelo de nuevo más tarde.</Speak>
  <Hangup/>
</Response>`,
  };
}

function buildRetryResponse({ gatherUrl, digits, lang, retriesLeft }) {
  return {
    contentType: 'text/xml',
    body: `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <GetDigits action="${gatherUrl}" method="POST" numDigits="${digits}" timeout="15" finishOnKey="#">
    <Speak language="${lang}">Código incorrecto. Le quedan ${retriesLeft} intento${retriesLeft !== 1 ? 's' : ''}. Ingrese su código seguido de numeral.</Speak>
  </GetDigits>
  <Hangup/>
</Response>`,
  };
}

function buildSuccessResponse({ lang }) {
  return {
    contentType: 'text/xml',
    body: `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Speak language="${lang}">Verificación exitosa. Gracias.</Speak>
  <Hangup/>
</Response>`,
  };
}

function buildFailResponse({ lang }) {
  return {
    contentType: 'text/xml',
    body: `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Speak language="${lang}">Verificación fallida. Por favor contacte a soporte.</Speak>
  <Hangup/>
</Response>`,
  };
}

function extractDigits(body) {
  return String(body?.Digits || body?.digits || '').trim();
}

function extractCallStatus(body) {
  return String(body?.CallStatus || body?.call_status || '').toLowerCase();
}

module.exports = { makeCall, hangupCall, buildVoiceResponse, buildRetryResponse, buildSuccessResponse, buildFailResponse, extractDigits, extractCallStatus };

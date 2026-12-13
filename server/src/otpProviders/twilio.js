/**
 * Proveedor OTP: Twilio
 * Variables requeridas:
 *   TWILIO_ACCOUNT_SID
 *   TWILIO_AUTH_TOKEN
 *   TWILIO_PHONE_NUMBER
 */
let _client = null;
function client() {
  if (_client) return _client;
  const sid   = (process.env.TWILIO_ACCOUNT_SID || '').trim();
  const token = (process.env.TWILIO_AUTH_TOKEN  || '').trim();
  if (!sid || !token) throw new Error('TWILIO_ACCOUNT_SID y TWILIO_AUTH_TOKEN son requeridos.');
  const twilio = require('twilio');
  _client = twilio(sid, token);
  return _client;
}

async function makeCall({ to, from, voiceUrl, statusUrl }) {
  const c    = client();
  const call = await c.calls.create({
    to,
    from,
    url:                  voiceUrl,
    method:               'POST',
    statusCallback:       statusUrl,
    statusCallbackMethod: 'POST',
    statusCallbackEvent:  ['answered', 'completed', 'no-answer', 'busy', 'failed'],
    timeout:              30,
  });
  return { callId: call.sid };
}

async function hangupCall(callId) {
  try { await client().calls(callId).update({ status: 'completed' }); } catch {}
}

/** TwiML: pide el código al inicio de la llamada */
function buildVoiceResponse({ gatherUrl, digits, lang }) {
  return {
    contentType: 'text/xml',
    body: `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather action="${gatherUrl}" method="POST" numDigits="${digits}" timeout="15" finishOnKey="#">
    <Say language="${lang}" voice="Polly.Mia-Neural">
      Bienvenido. Por favor ingrese su código de verificación de ${digits} dígitos seguido de la tecla numeral.
    </Say>
  </Gather>
  <Say language="${lang}" voice="Polly.Mia-Neural">No recibimos su código. Por favor inténtelo de nuevo más tarde.</Say>
  <Hangup/>
</Response>`,
  };
}

/** TwiML: reintentos por código incorrecto */
function buildRetryResponse({ gatherUrl, digits, lang, retriesLeft }) {
  return {
    contentType: 'text/xml',
    body: `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather action="${gatherUrl}" method="POST" numDigits="${digits}" timeout="15" finishOnKey="#">
    <Say language="${lang}" voice="Polly.Mia-Neural">
      Código incorrecto. Le quedan ${retriesLeft} intento${retriesLeft !== 1 ? 's' : ''}. Ingrese su código seguido de numeral.
    </Say>
  </Gather>
  <Hangup/>
</Response>`,
  };
}

function buildSuccessResponse({ lang }) {
  return {
    contentType: 'text/xml',
    body: `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say language="${lang}" voice="Polly.Mia-Neural">Verificación exitosa. Gracias.</Say>
  <Hangup/>
</Response>`,
  };
}

function buildFailResponse({ lang }) {
  return {
    contentType: 'text/xml',
    body: `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say language="${lang}" voice="Polly.Mia-Neural">Verificación fallida. Por favor contacte a soporte.</Say>
  <Hangup/>
</Response>`,
  };
}

/** Extrae dígitos del cuerpo del webhook */
function extractDigits(body) {
  return String(body?.Digits || '').trim();
}

/** Extrae el estado de la llamada del webhook de estado */
function extractCallStatus(body) {
  return String(body?.CallStatus || '').toLowerCase();
}

module.exports = { makeCall, hangupCall, buildVoiceResponse, buildRetryResponse, buildSuccessResponse, buildFailResponse, extractDigits, extractCallStatus };

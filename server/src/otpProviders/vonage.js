/**
 * Proveedor OTP: Vonage (ex Nexmo)
 * Variables requeridas:
 *   VONAGE_API_KEY
 *   VONAGE_API_SECRET
 *   VONAGE_PHONE_NUMBER   — número desde el que llama
 *
 * Vonage usa NCCO (JSON) en lugar de TwiML (XML).
 * Documentación: https://developer.vonage.com/en/voice/voice-api/overview
 */
let _vonage = null;
function client() {
  if (_vonage) return _vonage;
  const apiKey    = (process.env.VONAGE_API_KEY    || '').trim();
  const apiSecret = (process.env.VONAGE_API_SECRET || '').trim();
  if (!apiKey || !apiSecret) throw new Error('VONAGE_API_KEY y VONAGE_API_SECRET son requeridos.');
  const Vonage = require('@vonage/server-sdk');
  _vonage = new Vonage.Vonage({ apiKey, apiSecret });
  return _vonage;
}

async function makeCall({ to, from, voiceUrl, statusUrl }) {
  const v = client();
  return new Promise((resolve, reject) => {
    v.calls.create({
      to:           [{ type: 'phone', number: to.replace('+', '') }],
      from:         { type: 'phone', number: from.replace('+', '') },
      answer_url:   [voiceUrl],
      answer_method: 'POST',
      event_url:    [statusUrl],
      event_method: 'POST',
    }, (err, result) => {
      if (err) return reject(new Error(err.message || JSON.stringify(err)));
      resolve({ callId: result?.uuid || result?.id || 'unknown' });
    });
  });
}

async function hangupCall(callId) {
  try {
    const v = client();
    await new Promise((res, rej) => {
      v.calls.update(callId, { action: 'hangup' }, (err) => err ? rej(err) : res());
    });
  } catch {}
}

/** NCCO: pide el código al inicio de la llamada */
function buildVoiceResponse({ gatherUrl, digits, lang }) {
  const ncco = [
    {
      action:    'talk',
      text:      `Bienvenido. Por favor ingrese su código de verificación de ${digits} dígitos seguido de la tecla numeral.`,
      language:  lang,
      bargeIn:   false,
    },
    {
      action:        'input',
      type:          ['dtmf'],
      dtmf:          { maxDigits: digits, submitOnHash: true, timeOut: 15 },
      eventUrl:      [gatherUrl],
      eventMethod:   'POST',
    },
  ];
  return { contentType: 'application/json', body: JSON.stringify(ncco) };
}

function buildRetryResponse({ gatherUrl, digits, lang, retriesLeft }) {
  const ncco = [
    {
      action:  'talk',
      text:    `Código incorrecto. Le quedan ${retriesLeft} intento${retriesLeft !== 1 ? 's' : ''}. Ingrese su código seguido de numeral.`,
      language: lang,
    },
    {
      action:      'input',
      type:        ['dtmf'],
      dtmf:        { maxDigits: digits, submitOnHash: true, timeOut: 15 },
      eventUrl:    [gatherUrl],
      eventMethod: 'POST',
    },
  ];
  return { contentType: 'application/json', body: JSON.stringify(ncco) };
}

function buildSuccessResponse({ lang }) {
  return {
    contentType: 'application/json',
    body: JSON.stringify([{ action: 'talk', text: 'Verificación exitosa. Gracias.', language: lang }]),
  };
}

function buildFailResponse({ lang }) {
  return {
    contentType: 'application/json',
    body: JSON.stringify([{ action: 'talk', text: 'Verificación fallida. Por favor contacte a soporte.', language: lang }]),
  };
}

function extractDigits(body) {
  // Vonage envía { dtmf: { digits: "123456" } }
  return String(body?.dtmf?.digits || body?.Digits || '').trim();
}

function extractCallStatus(body) {
  return String(body?.status || body?.CallStatus || '').toLowerCase();
}

module.exports = { makeCall, hangupCall, buildVoiceResponse, buildRetryResponse, buildSuccessResponse, buildFailResponse, extractDigits, extractCallStatus };

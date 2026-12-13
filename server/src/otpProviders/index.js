/**
 * Cargador de proveedor OTP.
 *
 * Selecciona el proveedor según OTP_PROVIDER en Railway.
 * Valores soportados: twilio | vonage | plivo | asterisk
 *
 * Si OTP_PROVIDER no está configurado → error claro en los logs.
 * El dialer sigue funcionando; solo el panel OTP devuelve 503.
 *
 * Para agregar un proveedor nuevo:
 *   1. Crea server/src/otpProviders/miprovedor.js
 *   2. Implementa: makeCall, hangupCall, buildVoiceResponse,
 *      buildRetryResponse, buildSuccessResponse, buildFailResponse,
 *      extractDigits, extractCallStatus
 *   3. Agrega el case aquí abajo
 *   4. Pon OTP_PROVIDER=miprovedor en Railway
 */

let _provider = null;

function getProvider() {
  if (_provider) return _provider;

  const name = (process.env.OTP_PROVIDER || '').trim().toLowerCase();

  if (!name) {
    console.warn('[otpProviders] OTP_PROVIDER no configurado. El panel OTP estará disponible pero las llamadas devolverán error 503 hasta que lo configures.');
    return null;
  }

  try {
    switch (name) {
      case 'twilio':   _provider = require('./twilio');   break;
      case 'vonage':   _provider = require('./vonage');   break;
      case 'plivo':    _provider = require('./plivo');    break;
      case 'asterisk': _provider = require('./asterisk'); break;
      default:
        console.error(`[otpProviders] Proveedor desconocido: "${name}". Valores válidos: twilio, vonage, plivo, asterisk`);
        return null;
    }
    console.log(`[otpProviders] Proveedor cargado: ${name}`);
    return _provider;
  } catch (err) {
    console.error(`[otpProviders] Error cargando proveedor "${name}":`, err.message);
    return null;
  }
}

/** Número desde el que se realizan las llamadas — depende del proveedor */
function getFromNumber() {
  const p = (process.env.OTP_PROVIDER || '').trim().toLowerCase();
  if (p === 'vonage')   return (process.env.VONAGE_PHONE_NUMBER  || '').trim();
  if (p === 'plivo')    return (process.env.PLIVO_PHONE_NUMBER   || '').trim();
  if (p === 'asterisk') return (process.env.ASTERISK_OTP_CALLERID || '1286').trim();
  return (process.env.TWILIO_PHONE_NUMBER || '').trim(); // twilio o default
}

module.exports = { getProvider, getFromNumber };

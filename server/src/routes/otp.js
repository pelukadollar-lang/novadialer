/**
 * OTP Capture — Rutas.
 *
 * Rutas autenticadas (JWT):
 *   POST /api/otp/send           → inicia llamada
 *   POST /api/otp/cancel         → cancela verificación activa
 *   GET  /api/otp/status/:phone  → estado actual (polling del panel cada 3s)
 *
 * Webhooks del proveedor (sin JWT — Twilio/Vonage/Plivo los llaman):
 *   POST /api/otp/webhook/voice   → respuesta de voz al contestar
 *   POST /api/otp/webhook/gather  → dígitos marcados por el usuario
 *   POST /api/otp/webhook/status  → eventos de estado de la llamada
 */
const express = require('express');
const router  = express.Router();
const { authUserMiddleware } = require('../middleware/authUser');
const otp = require('../otpService');

function isValidE164(phone) {
  return typeof phone === 'string' && /^\+\d{7,15}$/.test(phone.trim());
}

// ─── Rutas autenticadas ──────────────────────────────────────────────────────

router.post('/send', authUserMiddleware, async (req, res) => {
  const phone = String(req.body?.phone || '').trim();
  if (!phone)            return res.status(400).json({ ok: false, message: 'El campo phone es requerido (formato E.164, ej: +50212345678).' });
  if (!isValidE164(phone)) return res.status(400).json({ ok: false, message: 'Formato inválido. Usa E.164: +[código país][número] — ej: +50212345678' });

  const result = await otp.send(phone, req.user?.username);
  if (!result.ok) return res.status(result.status || 400).json({ ok: false, message: result.message, currentStatus: result.currentStatus });
  return res.json({ ok: true, success: true, callId: result.callId, code: result.code, message: result.message });
});

router.post('/cancel', authUserMiddleware, async (req, res) => {
  const phone = String(req.body?.phone || '').trim();
  if (!phone) return res.status(400).json({ ok: false, message: 'El campo phone es requerido.' });
  return res.json(await otp.cancel(phone));
});

/** Override manual: agente puede forzar verified o failed desde el panel */
router.post('/override', authUserMiddleware, (req, res) => {
  const phone  = String(req.body?.phone  || '').trim();
  const result = String(req.body?.result || '').trim(); // 'verified' | 'failed'
  if (!phone)  return res.status(400).json({ ok: false, message: 'Phone requerido.' });
  if (!['verified','failed'].includes(result))
    return res.status(400).json({ ok: false, message: 'result debe ser "verified" o "failed".' });
  const ok = otp.overrideStatus(phone, result);
  return res.json({ ok, message: ok ? `Estado forzado a ${result}` : 'No hay sesión activa para ese número.' });
});

router.get('/status/:phone', authUserMiddleware, (req, res) => {
  const phone = decodeURIComponent(req.params.phone || '').trim();
  if (!phone) return res.status(400).json({ ok: false, message: 'Phone requerido.' });
  return res.json(otp.status(phone));
});

// ─── Webhooks del proveedor (públicos — Twilio/Vonage/Plivo) ─────────────────
// Acepta tanto JSON como form-urlencoded (cada proveedor envía distinto)
const parseBody = [express.json({ limit: '16kb' }), express.urlencoded({ extended: false, limit: '16kb' })];

/** Voice: se ejecuta cuando el usuario contesta */
router.post('/webhook/voice', parseBody, (req, res) => {
  const phone = String(req.query.phone || req.body?.To || req.body?.to || '').trim();
  console.log('[otp/webhook/voice] llamada contestada →', phone);
  const response = otp.getVoiceResponse(phone);
  res.type(response.contentType).send(response.body);
});

/** Gather: recibe los dígitos que el usuario marcó.
 *  BLINDAJE: responde 200 OK inmediatamente para que Asterisk/AGI nunca haga timeout
 *  y pierda los dígitos. El procesamiento real ocurre después de responder.
 */
router.post('/webhook/gather', parseBody, (req, res) => {
  // Capturar todo ANTES de que el stream se cierre
  const phone  = String(req.query.phone || '').trim();
  const digits = otp.extractDigitsFromBody(req.body);
  console.log('[otp/webhook/gather]', { phone, digits: digits || '(vacío)', ip: req.ip });

  // Responder inmediatamente — Asterisk no espera más y no reintenta si tarda
  const response = otp.processDigits(phone, digits);
  res.type(response.contentType).send(response.body);
});

/** Status: eventos de estado (contestó, no contestó, ocupado, colgó, etc.) */
router.post('/webhook/status', parseBody, (req, res) => {
  const phone      = String(req.query.phone || '').trim();
  const callStatus = otp.extractCallStatusFromBody(req.body) || String(req.body?.status || req.query.status || '').trim();
  console.log('[otp/webhook/status]', { phone, callStatus });
  otp.processCallStatus(phone, callStatus);
  res.sendStatus(204);
});

/** Digit progress: reporta cada dígito marcado en tiempo real (antes de completar todos los dígitos).
 *  BLINDAJE: responde 204 inmediatamente, luego procesa.
 */
router.post('/webhook/digit-progress', parseBody, (req, res) => {
  const phone   = String(req.query.phone || '').trim();
  const partial = String(req.body?.partial || req.query.partial || '').trim();
  // Responder inmediatamente para no bloquear al caller (AGI/dialplan)
  res.sendStatus(204);
  console.log('[otp/webhook/digit-progress]', { phone, partial });
  otp.processDigitProgress(phone, partial);
});

module.exports = router;

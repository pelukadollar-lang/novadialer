/**
 * Medidas de seguridad para NovaDialer: rate limit, cabeceras, validación de entorno.
 * Ayuda a proteger frente a ataques de competencia (brute force, DDoS, etc.).
 */
const rateLimit = require('express-rate-limit');

const isProd = process.env.NODE_ENV === 'production';

// --- Rate limit general: limita peticiones por IP para toda la API (anti-DDoS) ---
const apiLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minuto
  max: isProd ? 500 : 1000, // producción: 500 req/min por IP (subido para soportar carga de PDFs/miniaturas)
  message: { ok: false, message: 'Too many requests.' },
  standardHeaders: true,
  legacyHeaders: false,
  // Asterisk solo entiende texto plano "OK …" / "DENY". Un 429 JSON rompe el dialplan y suele sonar auth-incorrect.
  // /api/asterisk-billing ya va protegido con X-NovaDialer-Secret.
  skip: (req) => {
    const u = req.originalUrl || req.url || '';
    return u.startsWith('/api/asterisk-billing');
  },
});

// --- Rate limit para auth: login, registro y recuperar contraseña ---
// Límite muy permisivo — solo bloquea ataques masivos automatizados (500 req/15min por IP)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isProd ? 500 : 1000,
  message: { ok: false, message: 'Demasiadas peticiones. Espera un momento.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// --- Rate limit para webhook OxaPay (callback): evita abuso ---
const oxapayCallbackLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 30,
  message: { ok: false, message: 'Rate limit' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Admin: límite más estricto para proteger datos sensibles
const adminLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: isProd ? 40 : 100,
  message: { ok: false, error: 'Demasiadas peticiones. Espera un momento.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Cambio de contraseña: anti-brute-force (5 intentos / 15 min por IP)
const changePasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isProd ? 5 : 20,
  message: { ok: false, error: 'Demasiados intentos. Espera 15 minutos.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Depósitos manuales cripto: evita spam de envío de TX hashes falsos (10 / 15 min por IP)
const manualDepositLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isProd ? 10 : 50,
  message: { ok: false, error: 'Demasiados intentos de depósito. Espera 15 minutos.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// =============================================================================
// LOCKOUT POR USERNAME: bloquea cuentas después de N intentos fallidos de login
// (complementa el rate limit por IP — protege contra ataques distribuidos)
// =============================================================================
const _loginAttempts = new Map(); // { username_lower: { count, lockedUntil } }
const LOGIN_MAX_ATTEMPTS  = isProd ? 30 : 50;  // intentos antes de lockout (permisivo para clientes reales)
const LOGIN_LOCKOUT_MS    = isProd ? 5 * 60 * 1000 : 60 * 1000; // 5 min prod / 1 min dev
const LOGIN_WINDOW_MS     = 15 * 60 * 1000;    // ventana de tiempo para contar intentos

// Limpieza periódica para evitar fuga de memoria (cada 10 min)
setInterval(() => {
  const now = Date.now();
  for (const [key, val] of _loginAttempts.entries()) {
    if (val.lockedUntil < now && val.lastAttempt < now - LOGIN_WINDOW_MS) {
      _loginAttempts.delete(key);
    }
  }
}, 10 * 60 * 1000);

/**
 * Devuelve { locked: true, remainingMs } si la cuenta está bloqueada, o { locked: false }.
 */
function checkAccountLockout(username) {
  const key = String(username || '').trim().toLowerCase();
  if (!key) return { locked: false };
  const rec = _loginAttempts.get(key);
  if (!rec) return { locked: false };
  const now = Date.now();
  if (rec.lockedUntil > now) {
    return { locked: true, remainingMs: rec.lockedUntil - now };
  }
  return { locked: false };
}

/**
 * Registra un intento fallido. Si supera LOGIN_MAX_ATTEMPTS activa lockout.
 * Devuelve { nowLocked: true } si el intento actual activó el bloqueo.
 */
function recordFailedLogin(username) {
  const key = String(username || '').trim().toLowerCase();
  if (!key) return { nowLocked: false };
  const now = Date.now();
  const rec = _loginAttempts.get(key) || { count: 0, lockedUntil: 0, lastAttempt: 0 };
  // Reiniciar contador si la ventana de tiempo ya expiró
  if (rec.lastAttempt < now - LOGIN_WINDOW_MS && rec.lockedUntil < now) {
    rec.count = 0;
  }
  rec.count += 1;
  rec.lastAttempt = now;
  if (rec.count >= LOGIN_MAX_ATTEMPTS) {
    rec.lockedUntil = now + LOGIN_LOCKOUT_MS;
    _loginAttempts.set(key, rec);
    console.warn('[security] Cuenta bloqueada por intentos fallidos:', { username: key, count: rec.count });
    return { nowLocked: true };
  }
  _loginAttempts.set(key, rec);
  return { nowLocked: false, attemptsLeft: LOGIN_MAX_ATTEMPTS - rec.count };
}

/** Limpia el contador al hacer login exitoso. */
function resetLoginAttempts(username) {
  const key = String(username || '').trim().toLowerCase();
  if (key) _loginAttempts.delete(key);
}


// =============================================================================
// LOGIN POR CÓDIGO DE 5 DÍGITOS (candado): solo 100.000 combinaciones, así que el freno es estricto
// =============================================================================
const codeLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isProd ? 20 : 200,
  message: { ok: false, message: 'Demasiados intentos. Espera 15 minutos.', error: 'CODE_RATE_LIMIT' },
  standardHeaders: true,
  legacyHeaders: false,
});
const _codeFails = new Map(); // ip -> { count, lockedUntil, last }
const CODE_MAX_FAILS = isProd ? 6 : 50;
const CODE_LOCK_MS = isProd ? 30 * 60 * 1000 : 30 * 1000;
const CODE_WINDOW_MS = 30 * 60 * 1000;
let _globalCodeFails = [];
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of _codeFails.entries()) if (v.lockedUntil < now && v.last < now - CODE_WINDOW_MS) _codeFails.delete(k);
  _globalCodeFails = _globalCodeFails.filter((t) => t > now - 10 * 60 * 1000);
}, 5 * 60 * 1000);
function checkCodeLock(ip) {
  const rec = _codeFails.get(ip);
  const now = Date.now();
  if (rec && rec.lockedUntil > now) return { locked: true, remainingMs: rec.lockedUntil - now };
  return { locked: false };
}
function recordCodeFail(ip) {
  const now = Date.now();
  const rec = _codeFails.get(ip) || { count: 0, lockedUntil: 0, last: 0 };
  if (rec.last < now - CODE_WINDOW_MS && rec.lockedUntil < now) rec.count = 0;
  rec.count += 1; rec.last = now;
  if (rec.count >= CODE_MAX_FAILS) { rec.lockedUntil = now + CODE_LOCK_MS; rec.count = 0; console.warn('[security] IP bloqueada por códigos fallidos:', ip); }
  _codeFails.set(ip, rec);
  _globalCodeFails.push(now);
}
function resetCodeFails(ip) { _codeFails.delete(ip); }
function codeFailCount(ip) { const r = _codeFails.get(ip); return r && r.last > Date.now() - CODE_WINDOW_MS ? r.count : 0; }
/** Retardo extra si todo el sistema recibe muchos códigos fallidos (ataque distribuido). */
function globalCodePenaltyMs() {
  const n = _globalCodeFails.length;
  return n > 300 ? 3000 : n > 100 ? 1500 : 0;
}

// =============================================================================
// VALIDACIÓN DE CONTRASEÑA: complejidad mínima
// =============================================================================
/**
 * Valida la contraseña según la política de NovaDialer.
 * Devuelve null si es válida, o un string con el error.
 */
function validatePasswordStrength(password) {
  const p = String(password || '');
  if (p.length < 8)   return 'La contraseña debe tener al menos 8 caracteres.';
  if (p.length > 128) return 'La contraseña no puede superar los 128 caracteres.';
  if (!/[0-9]/.test(p))                   return 'La contraseña debe incluir al menos un número.';
  if (!/[a-zA-Z]/.test(p))               return 'La contraseña debe incluir al menos una letra.';
  // Contraseñas comunes bloqueadas
  const common = ['12345678', 'password', 'password1', 'qwerty123', '11111111', '00000000', 'iloveyou1'];
  if (common.includes(p.toLowerCase()))  return 'Contraseña demasiado común. Elige una más segura.';
  return null;
}

// =============================================================================
// BAN TEMPORAL DE IPs QUE ESCANEAN RUTAS SENSIBLES
// =============================================================================
const _scannerIps = new Map(); // { ip: { hits, bannedUntil } }
const SCANNER_BAN_HITS = isProd ? 3 : 999;  // hits en rutas sensibles antes del ban
const SCANNER_BAN_MS   = isProd ? 60 * 60 * 1000 : 0; // 1 hora de ban en prod

// Limpieza cada 30 min
setInterval(() => {
  const now = Date.now();
  for (const [ip, val] of _scannerIps.entries()) {
    if (val.bannedUntil < now && val.hits < SCANNER_BAN_HITS) {
      _scannerIps.delete(ip);
    }
  }
}, 30 * 60 * 1000);

/**
 * Middleware: registra la IP que intentó acceder a una ruta bloqueada.
 * Si supera el umbral, devuelve 429 en TODAS sus peticiones futuras por 1 hora.
 */
function recordScannerHit(ip, path) {
  if (!ip || !isProd) return;
  const rec = _scannerIps.get(ip) || { hits: 0, bannedUntil: 0, paths: [] };
  rec.hits += 1;
  if (path) {
    rec.paths = rec.paths || [];
    rec.paths.push(path);
    console.warn('[security] Ruta bloqueada accedida:', { ip, path, intento: rec.hits });
  }
  if (rec.hits >= SCANNER_BAN_HITS) {
    rec.bannedUntil = Date.now() + SCANNER_BAN_MS;
    console.warn('[security] IP BANEADA — rutas intentadas:', { ip, hits: rec.hits, rutas: rec.paths });
  }
  _scannerIps.set(ip, rec);
}

/**
 * Middleware express: bloquea IPs baneadas por escaneo.
 * Usar ANTES de todas las rutas.
 */
function scannerBanMiddleware(req, res, next) {
  if (!isProd) return next();
  const ip = req.ip || req.socket?.remoteAddress || '';
  const rec = _scannerIps.get(ip);
  if (rec && rec.bannedUntil > Date.now()) {
    return res.status(429).json({ ok: false, message: 'Too many requests.' });
  }
  next();
}

const JWT_MIN_LENGTH = Math.max(32, parseInt(process.env.JWT_SECRET_MIN_LENGTH || '32', 10) || 32);

/**
 * En producción: JWT fuerte obligatorio o el proceso no arranca (evita takeover por secreto por defecto).
 * Emergencia solo: SKIP_JWT_HARDENING=1 (no usar salvo depuración).
 */
function checkJwtSecret() {
  const secret = process.env.JWT_SECRET || '';
  const defaultSecret = 'cambiar-en-produccion';
  if (!isProd) return;
  if (process.env.SKIP_JWT_HARDENING === '1') {
    console.warn('[SECURITY] SKIP_JWT_HARDENING=1 — JWT no endurecido; solo para depuración local.');
    return;
  }
  if (!secret || secret === defaultSecret) {
    console.error('[SECURITY] ABORT: En producción JWT_SECRET debe estar definido y ser distinto de "cambiar-en-produccion".');
    console.error('[SECURITY] Genera uno largo (openssl rand -hex 32) y ponlo en Railway.');
    process.exit(1);
  }
  if (secret.length < JWT_MIN_LENGTH) {
    console.error('[SECURITY] ABORT: JWT_SECRET debe tener al menos', JWT_MIN_LENGTH, 'caracteres en producción (tiene', secret.length, ').');
    console.error('[SECURITY] O define JWT_SECRET_MIN_LENGTH menor solo si sabes lo que haces.');
    process.exit(1);
  }
}

module.exports = {
  apiLimiter,
  authLimiter,
  adminLimiter,
  oxapayCallbackLimiter,
  changePasswordLimiter,
  manualDepositLimiter,
  checkJwtSecret,
  isProd,
  // Lockout por username
  checkAccountLockout,
  recordFailedLogin,
  resetLoginAttempts,
  // Login por código de 5 dígitos
  codeLoginLimiter,
  checkCodeLock,
  recordCodeFail,
  resetCodeFails,
  codeFailCount,
  globalCodePenaltyMs,
  // Validación de contraseña
  validatePasswordStrength,
  // Scanner ban
  recordScannerHit,
  scannerBanMiddleware,
};

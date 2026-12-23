const express = require('express');
const router = express.Router();
const db = require('../db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { JWT_SECRET, JWT_EXPIRES_IN, isAdminUsername, isManagerUsername, safeError } = require('../config');
const { checkAccountLockout, recordFailedLogin, resetLoginAttempts, validatePasswordStrength, codeLoginLimiter, checkCodeLock, recordCodeFail, resetCodeFails, codeFailCount, globalCodePenaltyMs } = require('../middleware/security');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
const { sendPasswordResetEmail } = require('../email');
const { startSession } = require('../sessions');

const RESET_TOKEN_EXPIRY_MS = 60 * 60 * 1000; // 1 hora

const BACKUP_CODE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%&*';
const BACKUP_CODE_LENGTH = 25;

function generateBackupCode() {
  const bytes = crypto.randomBytes(BACKUP_CODE_LENGTH);
  let code = '';
  for (let i = 0; i < BACKUP_CODE_LENGTH; i++) {
    code += BACKUP_CODE_CHARS[bytes[i] % BACKUP_CODE_CHARS.length];
  }
  return code;
}


/* ── Código de acceso de 6 dígitos (las ruedas del candado) ──
   Solo se guarda un HMAC (access_code_lookup); el código en claro se muestra UNA vez al generarlo. */
function accessCodeLookup(code) {
  const pepper = process.env.ACCESS_CODE_PEPPER || JWT_SECRET;
  return crypto.createHmac('sha256', String(pepper)).update('access-code:' + String(code)).digest('hex');
}
function isUniqueViolation(err) {
  return err && (err.code === '23505' || (err.message && String(err.message).includes('UNIQUE constraint failed')));
}
/** Genera un código libre (único entre usuarios) y lo asigna. Devuelve el código en claro. */
async function assignAccessCode(userId) {
  for (let i = 0; i < 40; i++) {
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    try {
      await db.pool.query('UPDATE users SET access_code_lookup = $1 WHERE id = $2', [accessCodeLookup(code), userId]);
      return code;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new Error('No se pudo generar un código libre');
}
function tokenFromReq(req) {
  const h = req.headers['authorization'] || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!t) return null;
  try { return jwt.verify(t, JWT_SECRET); } catch { return null; }
}
/** hCaptcha (solo si HCAPTCHA_SECRET está configurado). Devuelve null si OK o un mensaje de error. */
async function checkCaptcha(req) {
  const secret = process.env.HCAPTCHA_SECRET;
  if (!secret) return null;
  const captchaToken = String(req.body?.captchaToken || '').trim();
  if (!captchaToken) return 'Verificación de seguridad requerida.';
  try {
    const r = await fetch('https://hcaptcha.com/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: captchaToken }).toString(),
    });
    const d = await r.json();
    if (!d.success) return 'Verificación de seguridad inválida. Inténtalo de nuevo.';
  } catch (e) {
    console.warn('[auth] hCaptcha API error (se permite continuar):', e.message);
  }
  return null;
}

function normalizeUsername(val) {
  return String(val || '').trim();
}

// Registro: solo admins con JWT válido pueden crear cuentas (registro público desactivado)
router.post('/register', async (req, res) => {
  // Verificar que quien llama sea un admin autenticado
  const authHeader = req.headers['authorization'] || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) {
    return res.status(403).json({ ok: false, message: 'Registro público desactivado. Contacta al administrador.', error: 'Registro no disponible' });
  }
  let callerUsername = null;
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    callerUsername = decoded.username || decoded.user || null;
  } catch {
    return res.status(403).json({ ok: false, message: 'Token inválido.', error: 'Registro no disponible' });
  }
  if (!isAdminUsername(callerUsername)) {
    return res.status(403).json({ ok: false, message: 'Registro público desactivado. Contacta al administrador.', error: 'Registro no disponible' });
  }
  const rawUsername = normalizeUsername(req.body?.username);
  const rawPassword = String(req.body?.password || '').trim();
  if (!rawUsername || !rawPassword) {
    return res.status(400).json({ ok: false, message: 'Faltan datos', error: 'Faltan usuario o contraseña' });
  }
  if (rawUsername.length < 2) {
    return res.status(400).json({ ok: false, message: 'Usuario muy corto', error: 'El usuario debe tener al menos 2 caracteres' });
  }
  if (rawUsername.length > 64) {
    return res.status(400).json({ ok: false, message: 'Usuario demasiado largo', error: 'Máximo 64 caracteres' });
  }
  const pwError = validatePasswordStrength(rawPassword);
  if (pwError) {
    return res.status(400).json({ ok: false, message: pwError, error: pwError });
  }
  try {
    // Comprobar si ya existe (insensible a mayúsculas) para devolver error claro
    const exist = await db.pool.query(
      'SELECT id FROM users WHERE LOWER(username) = LOWER($1)',
      [rawUsername]
    );
    if (exist.rows.length > 0) {
      return res.status(409).json({ ok: false, message: 'Usuario ya existe', error: 'Ese nombre de usuario ya está registrado' });
    }
    const passwordHash = await bcrypt.hash(rawPassword, 10);
    const result = await db.pool.query(
      'INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id, username, created_at',
      [rawUsername, passwordHash]
    );
    const userId = result.rows[0].id;
    const backupCode = generateBackupCode();
    try {
      const backupCodeHash = await bcrypt.hash(backupCode, 10);
      await db.pool.query('UPDATE users SET backup_code_hash = $1 WHERE id = $2', [backupCodeHash, userId]);
    } catch (updateErr) {
      console.error('No se pudo guardar backup_code_hash (¿columna backup_code_hash existe en users?):', updateErr.message);
    }
    let accessCode = null;
    try { accessCode = await assignAccessCode(userId); } catch (e) { console.error('No se pudo asignar access code:', e.message); }
    try { await require('./sipdevices').ensureDefaultDevice(userId); } catch (e) { console.error('No se pudo crear el dispositivo SIP predeterminado:', e.message); }
    res.status(201).json({
      ok: true,
      user: result.rows[0],
      message: 'Usuario creado',
      backupCode,
      accessCode,
    });
  } catch (err) {
    const isDuplicateUser =
      err.code === '23505' ||
      (err.message && String(err.message).includes('UNIQUE constraint failed'));
    if (isDuplicateUser) {
      return res.status(409).json({ ok: false, message: 'Usuario ya existe', error: 'Ese nombre de usuario ya está registrado' });
    }
    console.error(err);
    res.status(500).json({ ok: false, message: 'Error en el servidor', error: safeError(err) });
  }
});

// Login: usuario y contraseña con trim; búsqueda insensible a mayúsculas
router.post('/login', async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const password = String(req.body?.password || '').trim();
  if (!username || !password) {
    return res.status(400).json({ ok: false, message: 'Faltan datos', error: 'Faltan usuario o contraseña' });
  }

  /* ── Verificar hCaptcha (solo si HCAPTCHA_SECRET está configurado) ── */
  const hcaptchaSecret = process.env.HCAPTCHA_SECRET;
  if (hcaptchaSecret) {
    const captchaToken = String(req.body?.captchaToken || '').trim();
    if (!captchaToken) {
      return res.status(400).json({ ok: false, error: 'Verificación de seguridad requerida.' });
    }
    try {
      const verifyRes = await fetch('https://hcaptcha.com/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: hcaptchaSecret, response: captchaToken }).toString(),
      });
      const verifyData = await verifyRes.json();
      if (!verifyData.success) {
        console.warn('[auth] hCaptcha falló:', verifyData['error-codes']);
        return res.status(400).json({ ok: false, error: 'Verificación de seguridad inválida. Inténtalo de nuevo.' });
      }
    } catch (e) {
      console.warn('[auth] hCaptcha API error (se permite continuar):', e.message);
      // No bloquear login si la API de hCaptcha falla
    }
  }

  // Lockout por username: bloquea la cuenta tras demasiados intentos fallidos
  const lockout = checkAccountLockout(username);
  if (lockout.locked) {
    const minLeft = Math.ceil(lockout.remainingMs / 60000);
    return res.status(429).json({
      ok: false,
      message: `Cuenta bloqueada temporalmente. Intenta de nuevo en ${minLeft} minuto${minLeft !== 1 ? 's' : ''}.`,
      error: 'ACCOUNT_LOCKED',
    });
  }

  try {
    const result = await db.pool.query(
      'SELECT id, username, password_hash, status, access_code_lookup FROM users WHERE LOWER(username) = LOWER($1)',
      [username]
    );
    if (result.rows.length === 0) {
      recordFailedLogin(username);
      await sleep(400 + Math.floor(Math.random() * 500));
      return res.status(401).json({ ok: false, message: 'Credenciales inválidas', error: 'Usuario o contraseña incorrectos' });
    }
    const user = result.rows[0];
    const hash = user.password_hash;
    if (!hash || typeof hash !== 'string') {
      return res.status(500).json({ ok: false, message: 'Error en la cuenta', error: 'Contacta al soporte para restablecer tu contraseña' });
    }
    const match = await bcrypt.compare(password, hash);
    if (!match) {
      recordFailedLogin(username);
      await sleep(400 + Math.floor(Math.random() * 500));
      return res.status(401).json({ ok: false, message: 'Credenciales inválidas', error: 'Usuario o contraseña incorrectos' });
    }
    const st = String(user.status == null ? '' : user.status).trim().toLowerCase();
    if (st === 'suspended') {
      return res.status(403).json({
        ok: false,
        message: 'Tu cuenta está suspendida',
        error: 'Contacta al administrador para reactivarla',
        code: 'SUSPENDED',
      });
    }
    // Login exitoso: limpiar contador de intentos fallidos
    resetLoginAttempts(username);
    const sid = await startSession(req, user);
    const token = jwt.sign(
      { userId: user.id, username: user.username, ...(sid ? { sid } : {}) },
      JWT_SECRET,
      { expiresIn: JWT_EXPIRES_IN || '7d' }
    );
    // Si la cuenta aún no tiene código de candado, se genera ahora y se muestra una sola vez
    let accessCodeNew = null;
    if (!user.access_code_lookup) {
      try { accessCodeNew = await assignAccessCode(user.id); } catch (e) { console.error('No se pudo asignar access code:', e.message); }
    }
    res.json({
      ok: true,
      token,
      user: { id: user.id, username: user.username, isAdmin: isAdminUsername(user.username), isManager: isManagerUsername(user.username) },
      message: 'OK',
      accessCodeNew,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: 'Error en el servidor', error: safeError(err) });
  }
});

// Login con las 5 ruedas (solo el código identifica la cuenta)
// Bloqueo por cuenta (usuario + código): evita adivinar el código de una cuenta concreta.
const _acctFails = new Map();
const ACCT_MAX = process.env.NODE_ENV === 'production' ? 5 : 50;
const ACCT_LOCK_MS = process.env.NODE_ENV === 'production' ? 15 * 60 * 1000 : 30 * 1000;
function acctLocked(key) {
  const e = _acctFails.get(key);
  if (e && e.until && e.until > Date.now()) return e.until - Date.now();
  if (e && e.until && e.until <= Date.now()) _acctFails.delete(key);
  return 0;
}
function acctFailCount(key) { const e = _acctFails.get(key); return e ? e.n : 0; }
function acctFail(key) {
  const e = _acctFails.get(key) || { n: 0, until: 0 };
  e.n += 1;
  if (e.n >= ACCT_MAX) { e.until = Date.now() + ACCT_LOCK_MS; e.n = 0; }
  _acctFails.set(key, e);
}

router.post('/login-code', codeLoginLimiter, async (req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const code = String(req.body?.code || '').trim();
  const username = String(req.body?.username || '').trim().slice(0, 64);
  const BAD = { ok: false, error: 'BAD_CODE', message: 'Credenciales incorrectas' };
  const lock = checkCodeLock(ip);
  if (lock.locked) {
    const minLeft = Math.ceil(lock.remainingMs / 60000);
    return res.status(429).json({ ok: false, error: 'CODE_LOCKED', message: `Demasiados intentos. Intenta de nuevo en ${minLeft} minuto${minLeft !== 1 ? 's' : ''}.` });
  }
  if (!username || !/^\d{6}$/.test(code)) {
    return res.status(400).json(BAD);
  }
  const key = username.toLowerCase();
  const left = acctLocked(key);
  if (left > 0) {
    const minLeft = Math.ceil(left / 60000);
    return res.status(429).json({ ok: false, error: 'CODE_LOCKED', message: `Cuenta bloqueada temporalmente. Intenta de nuevo en ${minLeft} minuto${minLeft !== 1 ? 's' : ''}.` });
  }
  // El captcha solo se exige tras 2+ fallos recientes (por IP o por cuenta): el acceso normal va directo.
  if (codeFailCount(ip) >= 2 || acctFailCount(key) >= 2) {
    const capErr = await checkCaptcha(req);
    if (capErr) return res.status(400).json({ ok: false, error: 'CAPTCHA_REQUIRED', message: capErr });
  }
  try {
    const r = await db.pool.query('SELECT id, username, status, access_code_lookup FROM users WHERE LOWER(username) = LOWER($1)', [username]);
    const user = r.rows[0];
    const given = Buffer.from(accessCodeLookup(code));
    const stored = Buffer.from(String(user?.access_code_lookup || accessCodeLookup('x' + code)));
    const ok = !!user && given.length === stored.length && crypto.timingSafeEqual(given, stored);
    if (!ok) {
      recordCodeFail(ip);
      acctFail(key);
      await sleep(500 + Math.floor(Math.random() * 400) + globalCodePenaltyMs());
      return res.status(401).json(BAD);
    }
    const st = String(user.status == null ? '' : user.status).trim().toLowerCase();
    if (st === 'suspended') {
      return res.status(403).json({ ok: false, error: 'Contacta al administrador para reactivarla', message: 'Tu cuenta está suspendida', code: 'SUSPENDED' });
    }
    resetCodeFails(ip);
    _acctFails.delete(key);
    const sid = await startSession(req, user);
    const token = jwt.sign({ userId: user.id, username: user.username, ...(sid ? { sid } : {}) }, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN || '7d' });
    res.json({
      ok: true,
      token,
      user: { id: user.id, username: user.username, isAdmin: isAdminUsername(user.username), isManager: isManagerUsername(user.username) },
      message: 'OK',
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: 'Error en el servidor', error: safeError(err) });
  }
});

// Cambiar/regenerar código: el propio usuario (con su contraseña) o un admin (para cualquier usuario por username)
router.post('/access-code/regenerate', async (req, res) => {
  const caller = tokenFromReq(req);
  if (!caller) return res.status(401).json({ ok: false, message: 'No autenticado' });
  const callerName = caller.username || caller.user || null;
  try {
    const targetName = normalizeUsername(req.body?.username);
    let targetId = caller.userId;
    if (targetName && targetName.toLowerCase() !== String(callerName || '').toLowerCase()) {
      if (!isAdminUsername(callerName)) return res.status(403).json({ ok: false, message: 'Solo un administrador puede hacerlo' });
      const t = await db.pool.query('SELECT id FROM users WHERE LOWER(username) = LOWER($1)', [targetName]);
      if (!t.rows.length) return res.status(404).json({ ok: false, message: 'Usuario no encontrado' });
      targetId = t.rows[0].id;
    } else {
      const password = String(req.body?.password || '').trim();
      const me = await db.pool.query('SELECT password_hash FROM users WHERE id = $1', [targetId]);
      if (!me.rows.length || !password || !(await bcrypt.compare(password, me.rows[0].password_hash))) {
        await sleep(400);
        return res.status(401).json({ ok: false, message: 'Contraseña incorrecta' });
      }
    }
    const accessCode = await assignAccessCode(targetId);
    res.json({ ok: true, accessCode, message: 'Código generado. Guárdalo: no se vuelve a mostrar.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: safeError(err) });
  }
});

// Recuperar contraseña por correo: siempre responde 200 para no revelar si el email existe (anti-enumeración)
router.post('/forgot-password', async (req, res) => {
  const emailRaw = String(req.body?.email || '').trim();
  const GENERIC_OK = 'Si existe una cuenta con ese correo, recibirás un enlace para restablecer tu contraseña.';
  if (!emailRaw) {
    return res.status(400).json({ ok: false, message: 'Indica tu correo electrónico' });
  }
  if (emailRaw.length > 254) {
    return res.status(400).json({ ok: false, message: 'Correo no válido' });
  }
  try {
    const isPg = !(process.env.USE_SQLITE === '1' || process.env.USE_SQLITE === 'true');
    const emailNorm = emailRaw.toLowerCase();
    const r = await db.pool.query(
      `SELECT p.user_id, p.email, u.username
       FROM user_profiles p
       INNER JOIN users u ON u.id = p.user_id
       WHERE LOWER(TRIM(p.email)) = $1 AND p.email IS NOT NULL AND TRIM(p.email) != ''`,
      [emailNorm]
    );
    if (r.rows.length === 0) {
      return res.status(200).json({ ok: true, message: GENERIC_OK });
    }
    const row = r.rows[0];
    const userId = row.user_id;
    const toEmail = row.email;
    const userName = row.username || '';

    // Limpiar tokens expirados previos de este usuario (evita acumulación infinita)
    await db.pool.query(
      'DELETE FROM password_reset_tokens WHERE user_id = $1',
      [userId]
    ).catch(() => {});

    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + RESET_TOKEN_EXPIRY_MS);
    if (isPg) {
      await db.pool.query(
        'INSERT INTO password_reset_tokens (user_id, token, expires_at) VALUES ($1, $2, $3)',
        [userId, token, expiresAt]
      );
    } else {
      await db.pool.query(
        'INSERT INTO password_reset_tokens (user_id, token, expires_at) VALUES ($1, $2, $3)',
        [userId, token, expiresAt.toISOString()]
      );
    }

    const { sent, error: mailError } = await sendPasswordResetEmail(toEmail, token, userName);
    if (!sent) {
      // Log interno SIN revelar al cliente que el correo existe (anti-enumeración).
      // El fallo de envío no debe distinguirse del caso "email no encontrado".
      console.error('[forgot-password] No se pudo enviar el correo:', mailError);
    }

    res.json({ ok: true, message: GENERIC_OK });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: safeError(err) });
  }
});

// Recuperar con código de respaldo (de un solo uso). Devuelve resetToken para que el cliente pida nueva contraseña.
router.post('/verify-backup-code', async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const backupCode = String(req.body?.backupCode || req.body?.backup_code || '').trim();
  if (!username || !backupCode) {
    return res.status(400).json({ ok: false, message: 'Faltan usuario y código de respaldo' });
  }
  if (backupCode.length !== BACKUP_CODE_LENGTH) {
    return res.status(400).json({ ok: false, message: 'El código debe tener 25 caracteres' });
  }
  try {
    const r = await db.pool.query(
      'SELECT id, backup_code_hash FROM users WHERE LOWER(username) = LOWER($1)',
      [username]
    );
    if (r.rows.length === 0) {
      return res.status(400).json({ ok: false, message: 'Usuario o código de respaldo incorrecto.' });
    }
    const row = r.rows[0];
    if (!row.backup_code_hash) {
      return res.status(400).json({ ok: false, message: 'Usuario o código de respaldo incorrecto.' });
    }
    const valid = await bcrypt.compare(backupCode, row.backup_code_hash);
    if (!valid) {
      return res.status(400).json({ ok: false, message: 'Usuario o código de respaldo incorrecto.' });
    }
    await db.pool.query('UPDATE users SET backup_code_hash = NULL WHERE id = $1', [row.id]);
    // Limpiar tokens anteriores de este usuario antes de crear uno nuevo
    await db.pool.query('DELETE FROM password_reset_tokens WHERE user_id = $1', [row.id]).catch(() => {});
    const resetToken = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + RESET_TOKEN_EXPIRY_MS);
    const isPg = !(process.env.USE_SQLITE === '1' || process.env.USE_SQLITE === 'true');
    if (isPg) {
      await db.pool.query(
        'INSERT INTO password_reset_tokens (user_id, token, expires_at) VALUES ($1, $2, $3)',
        [row.id, resetToken, expiresAt]
      );
    } else {
      await db.pool.query(
        'INSERT INTO password_reset_tokens (user_id, token, expires_at) VALUES ($1, $2, $3)',
        [row.id, resetToken, expiresAt.toISOString()]
      );
    }
    res.json({ ok: true, resetToken, message: 'Código válido. Establece tu nueva contraseña.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: safeError(err) });
  }
});

// Restablecer contraseña con el token recibido (por email o código de respaldo)
router.post('/reset-password', async (req, res) => {
  const token = String(req.body?.token || '').trim();
  const newPassword = String(req.body?.password || '').trim();
  if (!token || !newPassword) {
    return res.status(400).json({ ok: false, message: 'Faltan token o nueva contraseña' });
  }
  if (newPassword.length > 128) {
    return res.status(400).json({ ok: false, message: 'Contraseña demasiado larga' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ ok: false, message: 'La contraseña debe tener al menos 8 caracteres' });
  }
  try {
    const now = new Date();
    const isPg = !(process.env.USE_SQLITE === '1' || process.env.USE_SQLITE === 'true');
    const expCompare = isPg ? now : now.toISOString();
    const r = await db.pool.query(
      'SELECT user_id FROM password_reset_tokens WHERE token = $1 AND expires_at > $2',
      [token, expCompare]
    );
    if (r.rows.length === 0) {
      return res.status(400).json({ ok: false, message: 'Enlace inválido o expirado' });
    }
    const userId = r.rows[0].user_id;
    const passwordHash = await bcrypt.hash(newPassword, 10);
    await db.pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, userId]);
    await db.pool.query('DELETE FROM password_reset_tokens WHERE token = $1', [token]);
    res.json({ ok: true, message: 'Contraseña actualizada. Ya puedes iniciar sesión' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: safeError(err) });
  }
});

/** Al arrancar: si ADMIN_ACCESS_CODE (6 dígitos) está definido, ese es el código del admin (pisa el anterior). Quita la variable después. */
router.seedAdminAccessCode = async function seedAdminAccessCode() {
  const code = String(process.env.ADMIN_ACCESS_CODE || '').trim();
  if (!code) return;
  if (!/^\d{6}$/.test(code)) { console.warn('[auth] ADMIN_ACCESS_CODE ignorado: debe tener exactamente 6 dígitos.'); return; }
  const adminName = String(process.env.ADMIN_USERS || '').split(',')[0].trim();
  if (!adminName || !db.pool) return;
  try {
    const u = await db.pool.query('SELECT id, access_code_lookup FROM users WHERE LOWER(username) = LOWER($1)', [adminName]);
    if (!u.rows.length) {
      // La base está vacía: se crea la cuenta admin (el registro público está desactivado, si no nadie podría entrar nunca).
      const initialPw = String(process.env.ADMIN_INITIAL_PASSWORD || '').trim();
      let pw = initialPw;
      if (initialPw && validatePasswordStrength(initialPw)) {
        console.warn('[auth] ADMIN_INITIAL_PASSWORD ignorada (no cumple la política de contraseñas); se crea con una contraseña aleatoria.');
        pw = '';
      }
      if (!pw) pw = crypto.randomBytes(24).toString('base64');
      const hash = await bcrypt.hash(pw, 10);
      await db.pool.query('INSERT INTO users (username, password_hash) VALUES ($1, $2)', [adminName, hash]);
      console.log(`[auth] Cuenta admin '${adminName}' creada al arrancar (base vacía).`);
      const again = await db.pool.query('SELECT id, access_code_lookup FROM users WHERE LOWER(username) = LOWER($1)', [adminName]);
      if (!again.rows.length) return;
      u.rows.push(again.rows[0]);
    }
    const lookup = accessCodeLookup(code);
    if (u.rows[0].access_code_lookup === lookup) return; // ya está asignado
    await db.pool.query('UPDATE users SET access_code_lookup = $1 WHERE id = $2', [lookup, u.rows[0].id]);
    console.log('[auth] Código de candado del admin asignado desde ADMIN_ACCESS_CODE.');
  } catch (err) {
    console.warn('[auth] No se pudo asignar ADMIN_ACCESS_CODE:', err.message);
  }
};

module.exports = router;

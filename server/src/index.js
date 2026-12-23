/**
 * NovaDialer - Servidor API (tu index original + licencias)
 * PostgreSQL, users (username), calls, licenses. Sirve /public si existe.
 * Incluye medidas de seguridad: rate limit, helmet, CORS opcional.
 */
require('dotenv').config();
const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const db = require('./db');
const { apiLimiter, authLimiter, adminLimiter, oxapayCallbackLimiter, checkJwtSecret, isProd, recordScannerHit, scannerBanMiddleware } = require('./middleware/security');
const { safeError } = require('./config');

// Evitar que excepciones no capturadas o promesas rechazadas tiren el proceso sin log
process.on('uncaughtException', (err) => {
  console.error('uncaughtException:', err);
});
process.on('unhandledRejection', (reason, promise) => {
  console.error('unhandledRejection:', reason);
});

checkJwtSecret();

const app = express();
const PORT = process.env.PORT || 4000;

// IP real detrás de Cloudflare / Railway (rate limit, logs). Ajusta si hay más proxies.
app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS || '1') || 1);

// Gzip/Brotli: comprime JS, CSS, JSON y HTML antes de enviarlos al browser.
// Reduce el bundle del dialer de ~500KB a ~120KB aprox — carga 4x más rápida.
app.use(compression({ level: 6, threshold: 1024 }));

// Ocultar cabecera X-Powered-By (no revelar que es Express/Node)
app.disable('x-powered-by');

// Cabeceras de seguridad (XSS, clickjacking, MIME sniffing, CSP)
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "https://www.youtube.com", "https://www.google.com", "https://js.hcaptcha.com", "https://newassets.hcaptcha.com"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://newassets.hcaptcha.com"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'", "https://hcaptcha.com", "https://*.hcaptcha.com"],
      frameSrc: ["'self'", "https://www.youtube.com", "https://www.youtube-nocookie.com", "https://newassets.hcaptcha.com"],
      objectSrc: ["'none'"],
      workerSrc: ["'self'", "blob:"],
    },
  },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  crossOriginResourcePolicy: { policy: 'same-site' },
  permissionsPolicy: {
    features: {
      camera: [],
      microphone: [],
      geolocation: [],
      payment: [],
    },
  },
}));

// Bloquear rutas sensibles que escáneres buscan — devuelve 404 en vez de index.html
const BLOCKED_PATHS = [
  // Config / secrets
  '/.env', '/.env.local', '/.env.production', '/.env.development',
  '/.git', '/.git/config', '/.gitignore', '/.gitattributes',
  '/config.php', '/config.js', '/config.json', '/configuration.php',
  '/.htaccess', '/web.config', '/.DS_Store', '/.npmrc', '/.yarnrc',
  // PHP / WordPress
  '/phpinfo.php', '/wp-admin', '/wp-login.php', '/wp-config.php',
  '/wp-includes', '/wp-content', '/xmlrpc.php',
  '/adminer.php', '/phpmyadmin', '/pma', '/mysql',
  // Backups / dumps
  '/backup', '/backup.zip', '/backup.sql', '/backup.tar.gz',
  '/dump.sql', '/db.sql', '/database.sql', '/site.zip',
  // Paneles admin genéricos (escaneos automáticos)
  '/admin', '/administrator', '/administration', '/login.php',
  '/panel', '/cpanel', '/webmail',
  // Java / Spring / Node actuator
  '/actuator', '/heapdump', '/trace', '/env',
  // API docs
  '/swagger', '/swagger-ui', '/api-docs', '/openapi', '/graphql',
  // Archivos de proyecto expuestos
  '/package.json', '/package-lock.json', '/yarn.lock',
  '/Dockerfile', '/docker-compose.yml', '/docker-compose.yaml',
  '/README.md', '/readme.md',
  // Otros
  '/crossdomain.xml', '/server-status', '/server-info',
];
// Scanner ban: bloquear IPs que ya acumularon hits en rutas sensibles
app.use(scannerBanMiddleware);

app.use((req, res, next) => {
  const p = req.path.toLowerCase();
  if (BLOCKED_PATHS.some((b) => p === b || p.startsWith(b + '/'))) {
    // Registrar el hit para posible ban (3 hits → 1h ban en prod)
    recordScannerHit(req.ip || '', req.path);
    return res.status(404).json({ ok: false, message: 'Not found' });
  }
  next();
});

// CORS: en producción usa ALLOWED_ORIGIN (coma-separado). Vacío = solo sin cabecera Origin (p. ej. healthchecks); el navegador en el mismo host no depende de CORS.
const allowedOrigins = (process.env.ALLOWED_ORIGIN || '').split(',').map((o) => o.trim()).filter(Boolean);
function buildCorsOptions() {
  if (!isProd) return {};
  if (allowedOrigins.length > 0) {
    return { origin: allowedOrigins, credentials: true };
  }
  console.warn('[SECURITY] ALLOWED_ORIGIN vacío en producción: peticiones cross-origin desde otros dominios quedarán sin Access-Control-Allow-Origin. Pon p. ej. ALLOWED_ORIGIN=https://www.novadialer.us');
  return {
    origin(origin, cb) {
      if (!origin) return cb(null, true);
      cb(null, false);
    },
    credentials: true,
  };
}
app.use(cors(buildCorsOptions()));

// Límite de tamaño del body para evitar payloads enormes.
// rawBody en /api/oxapay/callback: OxaPay firma HMAC-SHA512 del POST crudo (docs.oxapay.com/webhook).
app.use(express.json({
  limit: '512kb',
  verify: (req, res, buf) => {
    if (req.originalUrl && String(req.originalUrl).includes('/api/oxapay/callback')) {
      req.rawBody = buf;
    }
  },
}));

// Rate limit global: protege contra abuso y DDoS por IP
app.use('/api', apiLimiter);

// Healthcheck: después de helmet + apiLimiter (antes el ping saltaba protecciones)
app.get('/api/ping', (req, res) => {
  res.status(200).json({ ok: true, message: 'Glizzy Zaza is running' });
});

// Archivos estáticos desde /public (frontend build del dialer)
const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir, {
  maxAge: process.env.NODE_ENV === 'production' ? '1y' : 0,
  setHeaders: (res, filePath) => {
    const f = filePath.toLowerCase();
    if (f.endsWith('index.html') || f.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    }
  },
}));
// SPA: rutas no-API sirven index.html (para producción con frontend en /public)
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api')) return next();
  const indexFile = path.join(publicDir, 'index.html');
  if (!fs.existsSync(publicDir) || !fs.existsSync(indexFile)) return next();
  const rel = (req.path.startsWith('/') ? req.path.slice(1) : req.path) || '';
  const segments = rel.split(/[/\\]+/).filter(Boolean);
  if (segments.some((s) => s === '..')) return next();
  const p = path.join(publicDir, ...segments);
  const resolvedPublic = path.resolve(publicDir);
  const resolvedP = path.resolve(p);
  if (resolvedP !== resolvedPublic && !resolvedP.startsWith(resolvedPublic + path.sep)) return next();
  fs.stat(resolvedP, (err, stat) => {
    if (!err && stat && stat.isFile()) return next();
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.sendFile(indexFile, (e) => { if (e) next(); });
  });
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'novadialer-server' });
});

// Para verificar qué build está desplegado (abre https://www.novadialer.us/api/build-info)
app.get('/api/build-info', (req, res) => {
  const buildFile = path.join(publicDir, 'build.txt');
  try {
    if (fs.existsSync(buildFile)) {
      const content = fs.readFileSync(buildFile, 'utf8').trim();
      return res.json({ ok: true, build: content, hasPublic: true });
    }
    return res.json({ ok: false, message: 'No existe build.txt', hasPublic: fs.existsSync(publicDir) });
  } catch (e) {
    return res.json({ ok: false, error: safeError(e), hasPublic: fs.existsSync(publicDir) });
  }
});

(async () => {
  // --- INICIAR EL SERVIDOR PRIMERO ---
  const host = process.env.HOST || '0.0.0.0';
  const server = app.listen(PORT, host, () => {
    console.log('API NovaDialer escuchando en http://' + host + ':' + PORT);
    const syncUrl = (process.env.ASTERISK_SYNC_URL || '').trim();
    console.log('[NovaDialer] ASTERISK_SYNC_URL al arranque:', syncUrl ? 'configurada (' + syncUrl.length + ' chars)' : 'NO CONFIGURADA');
  });
  const hdrMs = Math.max(5_000, parseInt(process.env.HTTP_HEADERS_TIMEOUT_MS || '20000', 10) || 20_000);
  const reqMs = Math.max(5_000, parseInt(process.env.HTTP_REQUEST_TIMEOUT_MS || '20000', 10) || 20_000);
  server.headersTimeout = hdrMs;
  server.requestTimeout = reqMs;
  server.timeout = reqMs;

  // --- INICIALIZAR DB DESPUÉS DE QUE EL SERVIDOR ESCUCHE ---
  const maxAttempts = 5;
  const delayMs = 3000;
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await db.init();
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      console.error('Intento', attempt, 'de', maxAttempts, '- Error base de datos:', err.message);
      if (attempt < maxAttempts) {
        console.log('Reintentando en', delayMs / 1000, 'segundos...');
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
  if (lastErr) {
    console.error('Error iniciando la base de datos tras', maxAttempts, 'intentos:', lastErr);
  }

  try {
    await require('./routes/auth').seedAdminAccessCode();
  } catch (err) {
    console.error('[startup] seedAdminAccessCode:', err.message);
  }

  try {
    const cryptoDepositChecker = require('./cryptoDepositChecker');
    cryptoDepositChecker.start();
  } catch (err) {
    console.error('[startup] Error en cryptoDepositChecker:', err.message);
  }

  try {
    require('./telegramBot').start();
  } catch (err) {
    console.error('[startup] Error en telegramBot:', err.message);
  }

  // Cron: suspender usuarios sin primera recarga tras 24h (cada 10 min)
  const isSqliteMode = process.env.USE_SQLITE === '1' || process.env.USE_SQLITE === 'true';
  async function suspendNoRechargeUsers() {
    if (!db.pool) return;
    try {
      // Sintaxis compatible: SQLite usa datetime('now','-24 hours'); PostgreSQL usa NOW() - INTERVAL '24 hours'
      const timeExpr = isSqliteMode
        ? `u.created_at < datetime('now', '-24 hours')`
        : `u.created_at < NOW() - INTERVAL '24 hours'`;
      const r = await db.pool.query(
        `SELECT u.id, u.username, u.created_at
         FROM users u
         WHERE u.status = 'active'
           AND COALESCE(u.skip_auto_suspend_no_payment, 0) = 0
           AND ${timeExpr}
           AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.user_id = u.id)
         LIMIT 50`
      );
      for (const u of (r.rows || [])) {
        const { isAdminUsername } = require('./config');
        if (isAdminUsername(u.username)) continue;
        await db.pool.query(
          "UPDATE users SET status = 'suspended' WHERE id = $1 AND status = 'active'",
          [u.id]
        );
        console.log(`[auto-suspend] Usuario '${u.username}' (id ${u.id}) suspendido: sin recarga en 24h.`);
      }
    } catch (err) {
      console.error('[auto-suspend]', err.message);
    }
  }
  suspendNoRechargeUsers();
  setInterval(suspendNoRechargeUsers, 10 * 60 * 1000);

  // Cerrar sesiones billing sin /finalize (cada 2 min; authorize no descontó saldo)
  const asteriskBillingRouter = require('./routes/asteriskBilling');
  async function runStaleBillingCleanup() {
    if (!db.pool || typeof asteriskBillingRouter.cleanupStaleBillingSessions !== 'function') return;
    try {
      await asteriskBillingRouter.cleanupStaleBillingSessions();
    } catch (e) {
      console.error('[billing-stale]', e.message);
    }
  }
  runStaleBillingCleanup();
  setInterval(runStaleBillingCleanup, 2 * 60 * 1000);

  const routes = [
    ['/api/auth',             () => [authLimiter, require('./routes/auth')]],
    ['/api/users',            () => [require('./routes/users')]],
    ['/api/licenses',         () => [require('./routes/licenses')]],
    ['/api/calls',            () => [require('./routes/calls')]],
    ['/api/products',         () => [require('./routes/products')]],
    ['/api/rates',            () => [require('./routes/rates')]],
    ['/api/billing',          () => [require('./routes/billing')]],
    ['/api/asterisk-billing', () => [require('./routes/asteriskBilling')]],
    ['/api/reports',          () => [require('./routes/reports')]],
    ['/api/settings',         () => [require('./routes/settings')]],
    ['/api/sip-devices',      () => [require('./routes/sipdevices')]],
    ['/api/reseller-clients', () => [require('./routes/resellerClients')]],
    ['/api/oxapay',           () => [oxapayCallbackLimiter, require('./routes/oxapay')]],
    ['/api/csp',              () => [adminLimiter, require('./routes/admin')]],
    ['/api/otp',              () => [require('./routes/otp')]],
    ['/api/pdfs',             () => [require('./routes/pdfs')]],
  ];
  // Herramientas admin (GovDelivery, etc.): desactivadas en producción salvo ENABLE_ADMIN_TOOLS=true
  const toolsEnabled =
    process.env.NODE_ENV !== 'production' || String(process.env.ENABLE_ADMIN_TOOLS || '').trim() === 'true';
  if (toolsEnabled) {
    routes.push(['/api/tools', () => [require('./routes/tools')]]);
  } else {
    console.log('[NovaDialer] /api/tools desactivado en producción. Pon ENABLE_ADMIN_TOOLS=true en Railway solo si lo necesitas.');
  }

  for (const [path, loader] of routes) {
    try {
      app.use(path, ...loader());
    } catch (err) {
      console.error(`[startup] Error cargando ruta ${path}:`, err.message);
    }
  }
})();
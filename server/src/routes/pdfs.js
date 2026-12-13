/**
 * /api/pdfs — Plantillas PDF con sistema de compra ($25 por PDF).
 * - Admin: sube directo a librería pública, aprueba/rechaza envíos de clientes.
 * - Clientes: ven librería pública + preview página 1; pagan $25 para desbloquear.
 *   Sus uploads van a cola PENDIENTE hasta que admin los apruebe.
 */
const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { authUserMiddleware } = require('../middleware/authUser');
const { isAdminUsername } = require('../config');
const db = require('../db');

const UPLOAD_DIR  = path.join(__dirname, '../../uploads/pdfs');          // públicos (aprobados)
const PENDING_DIR = path.join(__dirname, '../../uploads/pdfs-pending');  // esperando aprobación
const PDF_PRICE_USD = 25;

const _isSqlite =
  process.env.USE_SQLITE === '1' ||
  process.env.USE_SQLITE === 'true' ||
  (!process.env.DATABASE_URL && !process.env.DATABASE_PUBLIC_URL);

[UPLOAD_DIR, PENDING_DIR].forEach((d) => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); });

/* ── Crear tabla pdf_purchases si no existe ─────────────────── */
async function ensurePurchasesTable() {
  if (!db.pool) return;
  try {
    if (_isSqlite) {
      await db.pool.query(`
        CREATE TABLE IF NOT EXISTS pdf_purchases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          filename TEXT NOT NULL,
          amount_usd REAL NOT NULL DEFAULT 25,
          purchased_at TEXT DEFAULT (datetime('now')),
          UNIQUE(user_id, filename)
        )
      `);
    } else {
      await db.pool.query(`
        CREATE TABLE IF NOT EXISTS pdf_purchases (
          id SERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id),
          filename TEXT NOT NULL,
          amount_usd NUMERIC(12,4) NOT NULL DEFAULT 25,
          purchased_at TIMESTAMP DEFAULT NOW(),
          UNIQUE(user_id, filename)
        )
      `);
    }
  } catch (e) {
    console.warn('[pdfs] ensurePurchasesTable:', e.message);
  }
}

setImmediate(() => {
  if (db.pool) ensurePurchasesTable().catch(console.error);
  else setTimeout(() => ensurePurchasesTable().catch(console.error), 3000);
});

/* ── Auth requerida para todo ───────────────────────────────── */
router.use(authUserMiddleware);

/* ── Helpers ────────────────────────────────────────────────── */
function adminOnly(req, res, next) {
  if (!req.user || !isAdminUsername(req.user.username))
    return res.status(403).json({ ok: false, message: 'Acceso restringido a administradores' });
  next();
}
function isAdmin(req) { return req.user && isAdminUsername(req.user.username); }

async function getUserPurchases(userId) {
  try {
    const r = await db.pool.query(`SELECT filename FROM pdf_purchases WHERE user_id = $1`, [userId]);
    return new Set(r.rows.map((row) => row.filename));
  } catch { return new Set(); }
}

function listDir(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.pdf'))
    .map((f) => {
      const stat = fs.statSync(path.join(dir, f));
      return { name: f, size: stat.size, uploaded: stat.mtime };
    })
    .sort((a, b) => new Date(b.uploaded) - new Date(a.uploaded));
}

/* ── Multer ─────────────────────────────────────────────────── */
function makeUpload(dest) {
  return multer({
    storage: multer.diskStorage({
      destination: dest,
      filename: (req, file, cb) => {
        const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
        cb(null, `${Date.now()}-${safe}`);
      },
    }),
    limits: { fileSize: 25 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
      if (file.mimetype === 'application/pdf') return cb(null, true);
      cb(new Error('Solo se permiten archivos PDF'));
    },
  });
}

const uploadAdmin   = makeUpload(UPLOAD_DIR);   // admin → directo a público
const uploadClient  = makeUpload(PENDING_DIR);  // cliente → pendiente

/* ── GET /api/pdfs — lista pública (+ pendientes para admin) ── */
router.get('/', async (req, res) => {
  try {
    const admin = isAdmin(req);
    const approved = listDir(UPLOAD_DIR);
    const pending  = admin ? listDir(PENDING_DIR).map((f) => ({ ...f, status: 'pending' })) : [];

    const purchases = admin ? new Set() : await getUserPurchases(req.user.userId);

    const approvedWithStatus = approved.map((f) => ({
      ...f,
      status: 'approved',
      purchased: admin || purchases.has(f.name),
    }));

    res.json({
      ok: true,
      files: [...approvedWithStatus, ...pending],
      isAdmin: admin,
      price_usd: PDF_PRICE_USD,
    });
  } catch (e) {
    res.status(500).json({ ok: false, message: e.message });
  }
});

/* ── POST /api/pdfs — subir PDF ─────────────────────────────── */
// Admin → va directo a la librería pública
router.post('/', (req, res, next) => {
  if (isAdmin(req)) {
    uploadAdmin.single('pdf')(req, res, (err) => {
      if (err) return res.status(400).json({ ok: false, message: err.message });
      if (!req.file) return res.status(400).json({ ok: false, message: 'No se recibió ningún archivo PDF' });
      console.log(`[pdfs] Upload ADMIN: ${req.file.filename} por ${req.user.username}`);
      res.json({ ok: true, name: req.file.filename, message: '✓ PDF publicado en la librería' });
    });
  } else {
    // Cliente → va a cola pendiente
    uploadClient.single('pdf')(req, res, (err) => {
      if (err) return res.status(400).json({ ok: false, message: err.message });
      if (!req.file) return res.status(400).json({ ok: false, message: 'No se recibió ningún archivo PDF' });
      console.log(`[pdfs] Upload CLIENTE pendiente: ${req.file.filename} por ${req.user.username}`);
      res.json({
        ok: true,
        name: req.file.filename,
        pending: true,
        message: '✓ PDF enviado para revisión. Tu bono será acreditado en las próximas 24 horas una vez aprobado. ¡Gracias!',
      });
    });
  }
});

/* ── POST /api/pdfs/:name/approve — aprobar PDF pendiente ────── */
router.post('/:name/approve', adminOnly, (req, res) => {
  try {
    const name = path.basename(req.params.name);
    const src  = path.join(PENDING_DIR, name);
    const dest = path.join(UPLOAD_DIR, name);
    if (!fs.existsSync(src)) return res.status(404).json({ ok: false, message: 'PDF pendiente no encontrado' });
    fs.renameSync(src, dest);
    console.log(`[pdfs] Aprobado: ${name} por ${req.user.username}`);
    res.json({ ok: true, message: '✓ PDF aprobado y publicado' });
  } catch (e) {
    res.status(500).json({ ok: false, message: e.message });
  }
});

/* ── GET /api/pdfs/:name — servir PDF ───────────────────────── */
router.get('/:name', (req, res) => {
  const name = path.basename(req.params.name);
  // Admin puede ver pendientes también
  let file = path.join(UPLOAD_DIR, name);
  if (!fs.existsSync(file) && isAdmin(req)) {
    file = path.join(PENDING_DIR, name);
  }
  if (!fs.existsSync(file)) return res.status(404).json({ ok: false, message: 'Archivo no encontrado' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${name}"`);
  res.sendFile(file);
});

/* ── POST /api/pdfs/:name/purchase — comprar acceso ($25) ────── */
router.post('/:name/purchase', async (req, res) => {
  const name = path.basename(req.params.name);
  const file = path.join(UPLOAD_DIR, name);
  if (!fs.existsSync(file)) return res.status(404).json({ ok: false, message: 'PDF no encontrado' });
  if (isAdmin(req)) return res.json({ ok: true, message: 'Admin tiene acceso gratuito' });

  const userId = req.user.userId;
  try {
    const existing = await db.pool.query(
      `SELECT id FROM pdf_purchases WHERE user_id = $1 AND filename = $2 LIMIT 1`,
      [userId, name]
    );
    if (existing.rows.length > 0) return res.json({ ok: true, already: true, message: 'Ya tienes acceso a este PDF' });

    const balRow = await db.pool.query(`SELECT balance_usd FROM users WHERE id = $1 LIMIT 1`, [userId]);
    const balance = Number(balRow.rows[0]?.balance_usd || 0);
    if (balance < PDF_PRICE_USD) {
      return res.status(402).json({
        ok: false,
        message: `Saldo insuficiente. Necesitas $${PDF_PRICE_USD} USD. Tu saldo: $${balance.toFixed(2)} USD.`,
        balance,
        required: PDF_PRICE_USD,
      });
    }

    await db.pool.query('BEGIN');
    await db.pool.query(`UPDATE users SET balance_usd = balance_usd - $1 WHERE id = $2`, [PDF_PRICE_USD, userId]);
    await db.pool.query(`INSERT INTO pdf_purchases (user_id, filename, amount_usd) VALUES ($1, $2, $3)`, [userId, name, PDF_PRICE_USD]);
    await db.pool.query('COMMIT');

    const newBal = await db.pool.query(`SELECT balance_usd FROM users WHERE id = $1 LIMIT 1`, [userId]);
    res.json({
      ok: true,
      message: `✓ PDF desbloqueado. Se descontaron $${PDF_PRICE_USD} USD de tu balance.`,
      new_balance: Number(newBal.rows[0]?.balance_usd || 0),
    });
  } catch (e) {
    try { await db.pool.query('ROLLBACK'); } catch {}
    res.status(500).json({ ok: false, message: e.message });
  }
});

/* ── DELETE /api/pdfs/:name — eliminar (admin) ───────────────── */
router.delete('/:name', adminOnly, (req, res) => {
  try {
    const name = path.basename(req.params.name);
    // Buscar en ambas carpetas
    for (const dir of [UPLOAD_DIR, PENDING_DIR]) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) { fs.unlinkSync(file); break; }
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, message: e.message });
  }
});

module.exports = router;

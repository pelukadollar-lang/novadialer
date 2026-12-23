/**
 * NovaDialer: PostgreSQL o SQLite (sql.js).
 * Si USE_SQLITE=1 o no hay PostgreSQL, usa SQLite con sql.js (sin compilación nativa en Windows).\n * Guarda el archivo novadialer.db en /server.\n */
const path = require('path');
const fs = require('fs');

const USE_SQLITE = process.env.USE_SQLITE === '1' || process.env.USE_SQLITE === 'true';

const db = { pool: null };
let pool = null;
let sqliteDb = null;

function saveSqlJs(db, dbPath) {
  try {
    const data = db.export();
    fs.writeFileSync(dbPath, Buffer.from(data));
  } catch (e) {
    console.error('Error guardando SQLite:', e.message);
  }
}

function toSqliteSql(sql) {
  return sql.replace(/\$\d+/g, '?');
}

// --- SQLite con sql.js (sin instalar Visual Studio) ---
async function initSqlite() {
  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs();
  const dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'novadialer.db');

  let sqlDb;
  if (fs.existsSync(dbPath)) {
    const buf = fs.readFileSync(dbPath);
    sqlDb = new SQL.Database(buf);
  } else {
    sqlDb = new SQL.Database();
  }

  sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      balance_usd REAL DEFAULT 0,
      status TEXT DEFAULT 'active'
    );
    CREATE TABLE IF NOT EXISTS calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      customer TEXT NOT NULL,
      phone TEXT,
      status TEXT,
      notes TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS licenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      key TEXT UNIQUE NOT NULL,
      plan TEXT NOT NULL,
      active INTEGER DEFAULT 1,
      expires_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      name TEXT NOT NULL,
      category TEXT,
      price_usd REAL DEFAULT 0,
      setup_fee_usd REAL DEFAULT 0,
      status TEXT DEFAULT 'active',
      bill_type TEXT DEFAULT 'subscription',
      bill_days INTEGER DEFAULT 30,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS rates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      prefix TEXT NOT NULL,
      destination TEXT NOT NULL,
      rate_usd REAL NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      amount_usd REAL NOT NULL,
      method TEXT,
      reference TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS oxapay_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      track_id TEXT UNIQUE NOT NULL,
      amount_usd REAL NOT NULL,
      status TEXT DEFAULT 'pending',
      payment_url TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      paid_at TEXT
    );

    CREATE TABLE IF NOT EXISTS sip_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      name TEXT NOT NULL,
      sip_username TEXT,
      sip_server TEXT,
      sip_password TEXT,
      caller_name TEXT,
      caller_number TEXT,
      voicemail INTEGER DEFAULT 1,
      status INTEGER DEFAULT 1,
      modified_at TEXT,
      outbound_trunk TEXT DEFAULT 'mystic',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_profiles (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      account_number TEXT,
      company TEXT,
      first_name TEXT,
      last_name TEXT,
      telephone1 TEXT,
      telephone2 TEXT,
      email TEXT,
      address1 TEXT,
      address2 TEXT,
      city TEXT,
      province_state TEXT,
      zip_postal_code TEXT,
      country TEXT,
      timezone TEXT,
      fax_number TEXT,
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_topups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      amount_usd REAL NOT NULL,
      note TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS pending_manual_deposits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      amount_usd REAL NOT NULL,
      currency TEXT NOT NULL,
      network TEXT,
      tx_hash TEXT,
      status TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT (datetime('now')),
      confirmed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT UNIQUE NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Sesiones de cobro por llamadas (Asterisk → NovaDialer)
    CREATE TABLE IF NOT EXISTS call_billing_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      call_id TEXT UNIQUE NOT NULL,                 -- UNIQUEID de Asterisk
      sip_username TEXT NOT NULL,                   -- extensión/usuario (1001, nicol10, etc.)
      user_id INTEGER NOT NULL REFERENCES users(id),
      destination TEXT,                             -- número marcado (opcional)
      rate_usd_per_min REAL NOT NULL,               -- tarifa al cliente
      block_seconds INTEGER NOT NULL,               -- tamaño del bloque (30)
      reserved_usd REAL NOT NULL,                   -- monto reservado al inicio
      billed_usd REAL DEFAULT 0,                    -- monto final cobrado
      billsec INTEGER DEFAULT 0,                    -- segundos hablados (Asterisk billsec)
      billable_seconds INTEGER DEFAULT 0,           -- segundos facturables (redondeo)
      disposition TEXT,                             -- ANSWERED/FAILED/BUSY...
      status TEXT DEFAULT 'reserved',               -- reserved|finalized|refunded
      created_at TEXT DEFAULT (datetime('now')),
      finalized_at TEXT
    );
  `);

  sqliteDb = sqlDb;
  saveSqlJs(sqlDb, dbPath);
  console.log('Tablas base listas (SQLite sql.js: ' + dbPath + ')');

  // Migraciones suaves (SQLite): si la tabla ya existía, añadimos columnas nuevas si faltan.
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN balance_usd REAL DEFAULT 0`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN status TEXT DEFAULT 'active'`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN total_reloaded_usd REAL DEFAULT 0`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN loyalty_bonuses_given INTEGER DEFAULT 0`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN last_loyalty_bonus_at TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN backup_code_hash TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN access_code_lookup TEXT`); } catch {}
  try { sqliteDb.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_access_code_lookup ON users (access_code_lookup)`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN skip_auto_suspend_no_payment INTEGER DEFAULT 0`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN reseller_rate_usd_per_min REAL`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN parent_reseller_id INTEGER`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN reseller_background_url TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN reseller_trunk_host TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN reseller_trunk_port TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN reseller_trunk_username TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN reseller_trunk_password TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN reseller_trunk_fromuser TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN reseller_trunk_name TEXT`); } catch {}
  // Sesión única + bloqueo SIP por IP + historial de logins
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN active_session TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE users ADD COLUMN sip_allowed_ip TEXT`); } catch {}
  try { sqliteDb.exec(`CREATE TABLE IF NOT EXISTS login_events (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, username TEXT, ip TEXT, user_agent TEXT, created_at TEXT DEFAULT (datetime('now')))`); } catch {}
  try { sqliteDb.exec(`CREATE INDEX IF NOT EXISTS idx_login_events_user ON login_events (user_id, id)`); } catch {}
  // Vínculo de cuenta ↔ Telegram (bot) y códigos de un solo uso para vincular
  try { sqliteDb.exec(`CREATE TABLE IF NOT EXISTS telegram_links (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER UNIQUE NOT NULL, telegram_chat_id TEXT UNIQUE NOT NULL, telegram_username TEXT, linked_at TEXT DEFAULT (datetime('now')))`); } catch {}
  try { sqliteDb.exec(`CREATE TABLE IF NOT EXISTS telegram_link_codes (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER UNIQUE NOT NULL, code_hash TEXT UNIQUE NOT NULL, expires_at TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')))`); } catch {}
  // (SQLite no soporta ADD COLUMN IF NOT EXISTS)
  try { sqliteDb.exec(`ALTER TABLE sip_devices ADD COLUMN caller_name TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE sip_devices ADD COLUMN caller_number TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE sip_devices ADD COLUMN voicemail INTEGER DEFAULT 1`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE sip_devices ADD COLUMN status INTEGER DEFAULT 1`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE sip_devices ADD COLUMN modified_at TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE sip_devices ADD COLUMN outbound_trunk TEXT DEFAULT 'mystic'`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE calls ADD COLUMN duration INTEGER DEFAULT 0`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE calls ADD COLUMN credit_used REAL DEFAULT 0`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE calls ADD COLUMN disposition TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE calls ADD COLUMN sip_username TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE calls ADD COLUMN call_id TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE calls ADD COLUMN billable_seconds INTEGER DEFAULT 0`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE calls ADD COLUMN billing_plan TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE calls ADD COLUMN caller_id TEXT`); } catch {}
  try { sqliteDb.exec(`ALTER TABLE call_billing_sessions ADD COLUMN billing_plan TEXT DEFAULT 'default'`); } catch {}
  try {
    sqliteDb.exec(`
    CREATE TABLE IF NOT EXISTS sip_trunk_clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sip_username TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      allowed_ip TEXT,
      billing_plan TEXT NOT NULL DEFAULT 'tornillo_v1',
      active INTEGER DEFAULT 1,
      notes TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);
  } catch {}
  try {
    sqliteDb.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL
    );
  `);
  } catch {}
  try { sqliteDb.exec(`INSERT OR IGNORE INTO app_settings (setting_key, setting_value) VALUES ('global_outbound_trunk', 'mystic')`); } catch {}
  try { sqliteDb.exec(`CREATE TABLE IF NOT EXISTS pending_manual_deposits (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id), amount_usd REAL NOT NULL, currency TEXT NOT NULL, network TEXT, tx_hash TEXT, status TEXT DEFAULT 'pending', created_at TEXT DEFAULT (datetime('now')), confirmed_at TEXT)`); } catch {}
  try { sqliteDb.exec(`CREATE TABLE IF NOT EXISTS password_reset_tokens (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id), token TEXT UNIQUE NOT NULL, expires_at TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')))`); } catch {}

  // API tipo "pg" para que el resto del código no cambie
  let _inTransaction = false; // rastrear estado BEGIN/COMMIT/ROLLBACK en sql.js

  pool = {
    query: async (sql, params) => {
      const p = Array.isArray(params) ? params : (params ? [params] : []);
      const sqliteSql = toSqliteSql(sql);
      const sqlTrim = sqliteSql.trim().toUpperCase();

      // Control de transacciones: BEGIN / COMMIT / ROLLBACK
      // sql.js soporta transacciones explícitas, pero saveSqlJs no debe llamarse dentro de ellas
      if (sqlTrim === 'BEGIN' || sqlTrim === 'BEGIN TRANSACTION') {
        if (!_inTransaction) {
          sqliteDb.run('BEGIN');
          _inTransaction = true;
        }
        return { rows: [] };
      }
      if (sqlTrim === 'COMMIT') {
        if (_inTransaction) {
          sqliteDb.run('COMMIT');
          _inTransaction = false;
          saveSqlJs(sqliteDb, dbPath);
        }
        return { rows: [] };
      }
      if (sqlTrim === 'ROLLBACK') {
        if (_inTransaction) {
          sqliteDb.run('ROLLBACK');
          _inTransaction = false;
        }
        return { rows: [] };
      }

      // SELECT
      if (/^\s*select/i.test(sqliteSql)) {
        const stmt = sqliteDb.prepare(sqliteSql);
        stmt.bind(p);
        const cols = stmt.getColumnNames();
        const rows = [];
        while (stmt.step()) {
          const vals = stmt.get();
          const o = {};
          cols.forEach((c, i) => (o[c] = vals[i]));
          rows.push(o);
        }
        stmt.free();
        return { rows };
      }

      // INSERT ... RETURNING (casos que usamos)
      if (/^\s*insert/i.test(sqliteSql) && /\breturning\b/i.test(sqliteSql)) {
        const returning = sqliteSql.match(/\breturning\b([\s\S]*)$/i)?.[1]?.trim();
        const withoutReturning = sqliteSql.replace(/\breturning\b[\s\S]*$/i, '').trim();

        const stmt = sqliteDb.prepare(withoutReturning);
        stmt.bind(p);
        stmt.step();
        stmt.free();

        const idRow = sqliteDb.exec('SELECT last_insert_rowid() AS id');
        const newId = idRow?.[0]?.values?.[0]?.[0];

        const cols = (returning || '').split(',').map((s) => s.trim()).filter(Boolean);
        // Si pidieron "id" y "created_at" lo buscamos en la tabla según el INSERT
        const table = withoutReturning.match(/insert\s+into\s+([a-z_]+)/i)?.[1];
        if (table && cols.length) {
          const selectCols = cols.join(', ');
          const rows = (await pool.query(`SELECT ${selectCols} FROM ${table} WHERE id = ?`, [newId])).rows;
          if (!_inTransaction) saveSqlJs(sqliteDb, dbPath);
          return { rows };
        }

        if (!_inTransaction) saveSqlJs(sqliteDb, dbPath);
        return { rows: [{ id: newId }] };
      }

      // Otros INSERT/UPDATE/DELETE sin RETURNING
      const stmt = sqliteDb.prepare(sqliteSql);
      stmt.bind(p);
      stmt.step();
      stmt.free();
      // No guardar a disco dentro de una transacción: se guarda al hacer COMMIT
      if (!_inTransaction) saveSqlJs(sqliteDb, dbPath);
      return { rows: [] };
    },
  };

  // IMPORTANTE: esto es el objeto exportado (no el sqlDb)
  db.pool = pool;

  try {
    const mig = await pool.query(
      `SELECT 1 AS ok FROM app_settings WHERE setting_key = $1 LIMIT 1`,
      ['migration_all_outbound_mystic_v1']
    );
    if (!mig.rows?.length) {
      await pool.query(
        `UPDATE app_settings SET setting_value = 'mystic' WHERE setting_key = 'global_outbound_trunk' AND setting_value = 'suii'`
      );
      await pool.query(`UPDATE sip_devices SET outbound_trunk = 'mystic' WHERE outbound_trunk = 'suii'`);
      await pool.query(
        `INSERT INTO app_settings (setting_key, setting_value) VALUES ('migration_all_outbound_mystic_v1', '1')`
      );
      console.log('[NovaDialer] Migración: troncos SUII → Mystic (una vez).');
      setImmediate(() => {
        try {
          require('./asteriskSync').syncToAsterisk().catch(() => {});
        } catch (_) {}
      });
    }
  } catch (e) {
    console.warn('[NovaDialer] migración outbound mystic:', e.message);
  }

  return pool;
}

// --- PostgreSQL ---
function pgSslFor(connectionString) {
  return connectionString.includes('localhost') ? false : { rejectUnauthorized: process.env.PG_SSL_REJECT_UNAUTHORIZED !== '0' };
}

function pgHostOf(connectionString) {
  try { return new URL(connectionString).host; } catch { return '(url inválida)'; }
}

async function canConnectPg(connectionString) {
  const { Client } = require('pg');
  const client = new Client({ connectionString, ssl: pgSslFor(connectionString), connectionTimeoutMillis: 3000 });
  client.on('error', () => {});
  try {
    await client.connect();
    await client.query('SELECT 1');
    return { ok: true, dns: false };
  } catch (e) {
    console.warn(`[db] no se pudo usar ${pgHostOf(connectionString)}: ${e.message}`);
    return { ok: false, dns: e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN' };
  } finally {
    try { await client.end(); } catch {}
  }
}

/**
 * Railway: DATABASE_URL es la URL interna (postgres.railway.internal): ~1 ms por consulta.
 * DATABASE_PUBLIC_URL pasa por el proxy público: decenas/cientos de ms por consulta y por cada conexión nueva.
 * Antes se usaba siempre la pública. Ahora se prueba primero la interna (3 s máx.) y, si no responde
 * (ENOTFOUND, etc.), se cae a la pública como antes. PG_FORCE_PUBLIC=1 fuerza la pública.
 */
async function pickPgConnectionString() {
  const internal = process.env.DATABASE_URL;
  const pub = process.env.DATABASE_PUBLIC_URL;
  if (process.env.PG_FORCE_PUBLIC !== '1' && internal && pub && internal !== pub) {
    // Al arrancar el contenedor, el DNS interno de Railway puede tardar unos segundos en resolver
    // (ENOTFOUND / EAI_AGAIN). Se reintenta antes de caer a la URL publica.
    const attempts = Math.max(1, parseInt(process.env.PG_INTERNAL_RETRIES || '6', 10));
    for (let i = 1; i <= attempts; i++) {
      const r = await canConnectPg(internal);
      if (r.ok) {
        console.log(`[db] PostgreSQL por URL interna (${pgHostOf(internal)})${i > 1 ? ` tras ${i} intentos` : ''}`);
        return internal;
      }
      if (!r.dns || i === attempts) break;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  const chosen = pub || internal;
  if (chosen) console.log(`[db] PostgreSQL por ${pub ? 'DATABASE_PUBLIC_URL' : 'DATABASE_URL'} (${pgHostOf(chosen)})`);
  return chosen;
}

async function initPg() {
  const { Pool } = require('pg');
  const connectionString = await pickPgConnectionString();
  const poolConfig = {
    max: parseInt(process.env.PG_POOL_MAX || '20', 10),          // máx conexiones simultáneas
    // Antes 30 s: tras medio minuto sin llamadas, el siguiente /authorize pagaba TCP + TLS + login completos
    // antes de la primera consulta. 10 min + latido (abajo) mantienen una conexión caliente.
    idleTimeoutMillis: parseInt(process.env.PG_IDLE_TIMEOUT || '600000', 10),
    connectionTimeoutMillis: parseInt(process.env.PG_CONN_TIMEOUT || '5000', 10), // timeout al conectar
    keepAlive: true,                                              // TCP keepalive: el proxy/NAT no corta conexiones idle
    keepAliveInitialDelayMillis: 10000,
  };
  const p = connectionString
    ? new Pool({ connectionString, ssl: pgSslFor(connectionString), ...poolConfig })
    : new Pool({
        host: process.env.PG_HOST || 'localhost',
        port: parseInt(process.env.PG_PORT || '5432', 10),
        user: process.env.PG_USER || 'novadialer',
        password: process.env.PG_PASSWORD || '',
        database: process.env.PG_DATABASE || 'novadialer_db',
        ...poolConfig,
      });

  // Evitar que errores del pool (conexión perdida, etc.) tiren el proceso
  p.on('error', (err) => {
    console.error('Pool PostgreSQL error (no se cierra el servidor):', err.message);
  });

  await p.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username VARCHAR(64) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      balance_usd NUMERIC(12,4) DEFAULT 0,
      status VARCHAR(30) DEFAULT 'active'
    );
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS calls (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      customer VARCHAR(100) NOT NULL,
      phone VARCHAR(30),
      status VARCHAR(30),
      notes TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS licenses (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key VARCHAR(50) UNIQUE NOT NULL,
      plan VARCHAR(30) NOT NULL,
      active SMALLINT DEFAULT 1,
      expires_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS products (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name VARCHAR(120) NOT NULL,
      category VARCHAR(60),
      price_usd NUMERIC(12,4) DEFAULT 0,
      setup_fee_usd NUMERIC(12,4) DEFAULT 0,
      status VARCHAR(30) DEFAULT 'active',
      bill_type VARCHAR(30) DEFAULT 'subscription',
      bill_days INTEGER DEFAULT 30,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS rates (
      id SERIAL PRIMARY KEY,
      prefix VARCHAR(32) NOT NULL,
      destination VARCHAR(120) NOT NULL,
      rate_usd NUMERIC(12,6) NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      amount_usd NUMERIC(12,4) NOT NULL,
      method VARCHAR(40),
      reference VARCHAR(120),
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS oxapay_invoices (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      track_id VARCHAR(120) UNIQUE NOT NULL,
      amount_usd NUMERIC(12,4) NOT NULL,
      status VARCHAR(30) DEFAULT 'pending',
      payment_url TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      paid_at TIMESTAMP
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS sip_devices (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name VARCHAR(120) NOT NULL,
      sip_username VARCHAR(120),
      sip_server VARCHAR(255),
      sip_password VARCHAR(120),
      caller_name VARCHAR(120),
      caller_number VARCHAR(60),
      voicemail SMALLINT DEFAULT 1,
      status SMALLINT DEFAULT 1,
      modified_at TIMESTAMP,
      outbound_trunk VARCHAR(20) DEFAULT 'mystic',
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  // Migraciones suaves (PostgreSQL) si la tabla ya existía
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS balance_usd NUMERIC(12,4) DEFAULT 0;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS status VARCHAR(30) DEFAULT 'active';`);
  // Lealtad: recargas acumuladas X/100 → +10 USD en balance
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS total_reloaded_usd NUMERIC(12,4) DEFAULT 0;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS loyalty_bonuses_given INTEGER DEFAULT 0;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_loyalty_bonus_at TIMESTAMP;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS backup_code_hash TEXT;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS access_code_lookup TEXT;`);
  await p.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_access_code_lookup ON users (access_code_lookup);`).catch(() => {});
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS skip_auto_suspend_no_payment SMALLINT DEFAULT 0;`);
  // Sesión única + bloqueo SIP por IP + historial de logins
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS active_session VARCHAR(64);`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS sip_allowed_ip VARCHAR(64);`);
  await p.query(`CREATE TABLE IF NOT EXISTS login_events (id SERIAL PRIMARY KEY, user_id INTEGER, username VARCHAR(64), ip VARCHAR(64), user_agent VARCHAR(255), created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_login_events_user ON login_events (user_id, id);`).catch(() => {});
  // Vínculo de cuenta ↔ Telegram (bot) y códigos de un solo uso para vincular
  await p.query(`CREATE TABLE IF NOT EXISTS telegram_links (id SERIAL PRIMARY KEY, user_id INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE, telegram_chat_id VARCHAR(32) UNIQUE NOT NULL, telegram_username VARCHAR(64), linked_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);`);
  await p.query(`CREATE TABLE IF NOT EXISTS telegram_link_codes (id SERIAL PRIMARY KEY, user_id INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE, code_hash VARCHAR(64) UNIQUE NOT NULL, expires_at TIMESTAMP NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);`);
  // Ampliar username de VARCHAR(50) a VARCHAR(64) para usuarios con nombre largo (migración idempotente)
  await p.query(`ALTER TABLE users ALTER COLUMN username TYPE VARCHAR(64);`).catch(() => {});
  await p.query(`ALTER TABLE sip_devices ADD COLUMN IF NOT EXISTS caller_name VARCHAR(120);`);
  await p.query(`ALTER TABLE sip_devices ADD COLUMN IF NOT EXISTS caller_number VARCHAR(60);`);
  await p.query(`ALTER TABLE sip_devices ADD COLUMN IF NOT EXISTS voicemail SMALLINT DEFAULT 1;`);
  await p.query(`ALTER TABLE sip_devices ADD COLUMN IF NOT EXISTS status SMALLINT DEFAULT 1;`);
  await p.query(`ALTER TABLE sip_devices ADD COLUMN IF NOT EXISTS modified_at TIMESTAMP;`);
  await p.query(`ALTER TABLE sip_devices ADD COLUMN IF NOT EXISTS outbound_trunk VARCHAR(20) DEFAULT 'mystic';`);
  await p.query(`ALTER TABLE calls ADD COLUMN IF NOT EXISTS duration INTEGER DEFAULT 0;`);
  await p.query(`ALTER TABLE calls ADD COLUMN IF NOT EXISTS credit_used NUMERIC(12,6) DEFAULT 0;`);
  await p.query(`ALTER TABLE calls ADD COLUMN IF NOT EXISTS disposition VARCHAR(40);`);
  await p.query(`ALTER TABLE calls ADD COLUMN IF NOT EXISTS sip_username VARCHAR(120);`);
  await p.query(`ALTER TABLE calls ADD COLUMN IF NOT EXISTS call_id VARCHAR(64);`);
  await p.query(`ALTER TABLE calls ADD COLUMN IF NOT EXISTS billable_seconds INTEGER DEFAULT 0;`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS user_profiles (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      account_number VARCHAR(40),
      company VARCHAR(120),
      first_name VARCHAR(80),
      last_name VARCHAR(80),
      telephone1 VARCHAR(40),
      telephone2 VARCHAR(40),
      email VARCHAR(120),
      address1 VARCHAR(200),
      address2 VARCHAR(200),
      city VARCHAR(80),
      province_state VARCHAR(80),
      zip_postal_code VARCHAR(20),
      country VARCHAR(80),
      timezone VARCHAR(80),
      fax_number VARCHAR(40),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS user_topups (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      amount_usd NUMERIC(12,4) NOT NULL,
      note TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS pending_manual_deposits (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      amount_usd NUMERIC(12,4) NOT NULL,
      currency VARCHAR(20) NOT NULL,
      network VARCHAR(60),
      tx_hash VARCHAR(255),
      status VARCHAR(30) DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT NOW(),
      confirmed_at TIMESTAMP
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token VARCHAR(128) UNIQUE NOT NULL,
      expires_at TIMESTAMP NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS call_billing_sessions (
      id SERIAL PRIMARY KEY,
      call_id VARCHAR(64) UNIQUE NOT NULL,
      sip_username VARCHAR(120) NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      destination VARCHAR(64),
      rate_usd_per_min NUMERIC(12,6) NOT NULL,
      block_seconds INTEGER NOT NULL,
      reserved_usd NUMERIC(12,6) NOT NULL,
      billed_usd NUMERIC(12,6) DEFAULT 0,
      billsec INTEGER DEFAULT 0,
      billable_seconds INTEGER DEFAULT 0,
      disposition VARCHAR(40),
      status VARCHAR(30) DEFAULT 'reserved',
      created_at TIMESTAMP DEFAULT NOW(),
      finalized_at TIMESTAMP
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS sip_trunk_clients (
      id SERIAL PRIMARY KEY,
      sip_username VARCHAR(120) NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      allowed_ip VARCHAR(64),
      billing_plan VARCHAR(40) NOT NULL DEFAULT 'tornillo_v1',
      active SMALLINT DEFAULT 1,
      notes TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS app_settings (
      setting_key VARCHAR(64) PRIMARY KEY,
      setting_value TEXT NOT NULL
    );
  `);
  await p.query(`
    INSERT INTO app_settings (setting_key, setting_value) VALUES ('global_outbound_trunk', 'mystic')
    ON CONFLICT (setting_key) DO NOTHING;
  `);

  try {
    const mig = await p.query(
      `SELECT 1 AS ok FROM app_settings WHERE setting_key = $1 LIMIT 1`,
      ['migration_all_outbound_mystic_v1']
    );
    if (!mig.rows?.length) {
      await p.query(
        `UPDATE app_settings SET setting_value = 'mystic' WHERE setting_key = 'global_outbound_trunk' AND setting_value = 'suii'`
      );
      await p.query(`UPDATE sip_devices SET outbound_trunk = 'mystic' WHERE outbound_trunk = 'suii'`);
      await p.query(
        `INSERT INTO app_settings (setting_key, setting_value) VALUES ('migration_all_outbound_mystic_v1', '1')`
      );
      console.log('[NovaDialer] Migración: troncos SUII → Mystic (una vez).');
      setImmediate(() => {
        try {
          require('./asteriskSync').syncToAsterisk().catch(() => {});
        } catch (_) {}
      });
    }
  } catch (e) {
    console.warn('[NovaDialer] migración outbound mystic:', e.message);
  }

  await p.query(`ALTER TABLE call_billing_sessions ADD COLUMN IF NOT EXISTS billing_plan VARCHAR(40) DEFAULT 'default';`);
  await p.query(`ALTER TABLE calls ADD COLUMN IF NOT EXISTS billing_plan VARCHAR(40);`);
  await p.query(`ALTER TABLE calls ADD COLUMN IF NOT EXISTS caller_id VARCHAR(80);`);
  // Resellers: tarifa custom por usuario (si tiene valor = es reseller con tarifa propia)
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS reseller_rate_usd_per_min NUMERIC(12,6);`);
  // Sub-clientes de reseller: si tiene valor, este usuario fue creado por un reseller y solo el admin puede acreditarle saldo
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS parent_reseller_id INTEGER REFERENCES users(id);`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_users_parent_reseller_id ON users (parent_reseller_id);`).catch(() => {});
  // Imagen de fondo personalizada por reseller (se hereda a sus clientes)
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS reseller_background_url TEXT;`);
  // Trunk SIP de salida propio por reseller (se hereda a sus clientes). NULL = usa el trunk global (mystic).
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS reseller_trunk_host TEXT;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS reseller_trunk_port TEXT;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS reseller_trunk_username TEXT;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS reseller_trunk_password TEXT;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS reseller_trunk_fromuser TEXT;`);
  await p.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS reseller_trunk_name TEXT;`);

  // Índices para mejorar rendimiento de búsquedas frecuentes
  await p.query(`CREATE INDEX IF NOT EXISTS idx_rates_prefix ON rates (prefix);`).catch(() => {});
  await p.query(`CREATE INDEX IF NOT EXISTS idx_rates_destination ON rates (destination);`).catch(() => {});
  await p.query(`CREATE INDEX IF NOT EXISTS idx_calls_user_id ON calls (user_id);`).catch(() => {});
  await p.query(`CREATE INDEX IF NOT EXISTS idx_calls_created_at ON calls (created_at DESC);`).catch(() => {});
  await p.query(`CREATE INDEX IF NOT EXISTS idx_sip_devices_user_id ON sip_devices (user_id);`).catch(() => {});
  await p.query(`CREATE INDEX IF NOT EXISTS idx_payments_user_id ON payments (user_id);`).catch(() => {});
  await p.query(`CREATE INDEX IF NOT EXISTS idx_oxapay_invoices_track_id ON oxapay_invoices (track_id);`).catch(() => {});
  await p.query(`CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_token ON password_reset_tokens (token);`).catch(() => {});
  await p.query(`CREATE INDEX IF NOT EXISTS idx_call_billing_sessions_call_id ON call_billing_sessions (call_id);`).catch(() => {});
  await p.query(`CREATE INDEX IF NOT EXISTS idx_call_billing_sessions_sip_username ON call_billing_sessions (sip_username);`).catch(() => {});

  console.log('Tablas base listas (PostgreSQL)');

  // Latido: mantiene al menos una conexión viva y caliente para que /authorize (que bloquea el Dial de
  // Asterisk) no tenga que abrir una conexión nueva. PG_HEARTBEAT_MS=0 lo desactiva.
  const heartbeatMs = parseInt(process.env.PG_HEARTBEAT_MS || '15000', 10);
  if (heartbeatMs > 0) {
    const hb = setInterval(() => { p.query('SELECT 1').catch(() => {}); }, heartbeatMs);
    if (typeof hb.unref === 'function') hb.unref();
  }

  pool = p;
  db.pool = pool;
  return pool;
}

async function init() {
  const hasPg = process.env.DATABASE_URL || process.env.DATABASE_PUBLIC_URL;
  if (USE_SQLITE && !hasPg) {
    return await initSqlite();
  }
  if (hasPg) {
    return await initPg();
  }
  try {
    return await initPg();
  } catch (err) {
    console.warn('PostgreSQL no disponible (' + err.message + '). Usando SQLite.');
    return await initSqlite();
  }
}

db.init = init;
module.exports = db;

/**
 * Activa el trunk (whitelist lógica + tornillo_v1) para un usuario SIP.
 * Uso (Railway/local con DATABASE_URL):
 *   cd server && node scripts/ensure-tornillo-trunk.js
 *
 * Opcional:
 *   TRUNK_SEED_SIP=tornillo TRUNK_SEED_IP=204.12.211.147
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const db = require('../src/db');

const SIP_USER = (process.env.TRUNK_SEED_SIP || 'tornillo').trim();
const ALLOWED_IP = (process.env.TRUNK_SEED_IP || '204.12.211.147').trim();

async function main() {
  await db.init();
  if (!db.pool) throw new Error('DB no inicializada');

  const u = await db.pool.query('SELECT id, username FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1', [SIP_USER]);
  if (!u.rows.length) {
    console.error(`[trunk-seed] No existe usuario panel con username "${SIP_USER}".`);
    process.exit(1);
  }
  const userId = u.rows[0].id;

  const d = await db.pool.query(
    `SELECT id FROM sip_devices
     WHERE user_id = $1 AND LOWER(sip_username) = LOWER($2) AND status = 1
     LIMIT 1`,
    [userId, SIP_USER]
  );
  if (!d.rows.length) {
    console.error(
      `[trunk-seed] No hay SIP Device activo con sip_username "${SIP_USER}" para user_id ${userId}. Créalo en el panel primero.`
    );
    process.exit(1);
  }

  const notes = `Auto/seed trunk activo ${new Date().toISOString().slice(0, 10)}`;
  await db.pool.query(
    `INSERT INTO sip_trunk_clients (sip_username, user_id, allowed_ip, billing_plan, active, notes)
     VALUES ($1, $2, $3, 'tornillo_v1', 1, $4)
     ON CONFLICT (sip_username) DO UPDATE SET
       user_id = EXCLUDED.user_id,
       allowed_ip = EXCLUDED.allowed_ip,
       billing_plan = 'tornillo_v1',
       active = 1,
       notes = EXCLUDED.notes`,
    [SIP_USER, userId, ALLOWED_IP || null, notes]
  );

  console.log(`[trunk-seed] OK: "${SIP_USER}" trunk activo, IP ref="${ALLOWED_IP}", plan=tornillo_v1`);
  process.exit(0);
}

main().catch((err) => {
  console.error('[trunk-seed]', err);
  process.exit(1);
});

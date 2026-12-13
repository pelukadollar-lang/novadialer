/**
 * Deja SOLO a los usuarios indicados en estado "active" (pueden llamar) y
 * suspende a TODOS los demás (no pueden llamar: /asterisk-billing/authorize
 * devuelve DENY para cualquier cuenta "suspended").
 *
 * Uso (Railway/local con DATABASE_URL):
 *   cd server && node scripts/set-exclusive-access.js usuario1
 *   cd server && node scripts/set-exclusive-access.js usuario1,usuario2,usuario3
 *
 * Para dar acceso a alguien más después, vuelve a correr el script con la
 * lista actualizada (incluye a los que ya tenían acceso + el nuevo):
 *   node scripts/set-exclusive-access.js usuario1,usuario_nuevo
 *
 * No borra ni toca balances, historial de llamadas ni pagos — solo el campo
 * `status` (active/suspended), igual que el botón de suspender del panel admin.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const db = require('../src/db');

const raw = process.argv[2] || '';
const allowed = raw
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

if (!allowed.length) {
  console.error('Uso: node scripts/set-exclusive-access.js usuario1,usuario2,...');
  process.exit(1);
}

async function main() {
  await db.init();
  if (!db.pool) throw new Error('DB no inicializada');

  // Verifica que existan (avisa de los que no encuentre, no aborta el resto)
  const found = await db.pool.query(
    `SELECT id, username FROM users WHERE LOWER(username) = ANY($1)`,
    [allowed.map((u) => u.toLowerCase())]
  );
  const foundNames = new Set(found.rows.map((r) => r.username.toLowerCase()));
  const missing = allowed.filter((u) => !foundNames.has(u.toLowerCase()));
  if (missing.length) {
    console.warn(`[exclusive-access] AVISO: no existen estos usuarios (se ignoran): ${missing.join(', ')}`);
  }
  if (!found.rows.length) {
    console.error('[exclusive-access] Ninguno de los usuarios indicados existe. Nada que hacer.');
    process.exit(1);
  }

  // 1) Suspende a todos los que NO estén en la lista
  const suspended = await db.pool.query(
    `UPDATE users
     SET status = 'suspended'
     WHERE LOWER(username) <> ALL($1)
       AND status <> 'suspended'
     RETURNING id, username`,
    [allowed.map((u) => u.toLowerCase())]
  );

  // 2) Activa (y evita auto-suspend) a los de la lista
  const activated = await db.pool.query(
    `UPDATE users
     SET status = 'active', skip_auto_suspend_no_payment = 1
     WHERE LOWER(username) = ANY($1)
     RETURNING id, username`,
    [allowed.map((u) => u.toLowerCase())]
  );

  console.log(`[exclusive-access] Suspendidos (${suspended.rows.length}):`, suspended.rows.map((r) => r.username).join(', ') || '(ninguno, ya estaban suspendidos)');
  console.log(`[exclusive-access] Activos ahora (${activated.rows.length}):`, activated.rows.map((r) => r.username).join(', '));
  console.log('[exclusive-access] Listo. Solo los usuarios "Activos ahora" pueden marcar.');
  process.exit(0);
}

main().catch((err) => {
  console.error('[exclusive-access]', err);
  process.exit(1);
});

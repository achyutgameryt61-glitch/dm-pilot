export async function checkDatabaseReadiness(pool) {
  if (!pool || typeof pool.query !== 'function') {
    return { ready: false, reason: 'database_not_configured' };
  }
  try {
    await pool.query('SELECT 1');
    return { ready: true };
  } catch {
    return { ready: false, reason: 'database_unavailable' };
  }
}

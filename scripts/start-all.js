import { spawn } from 'node:child_process';

const children = new Map();
let stopping = false;
let serverExited = false;

function startChild(name, args) {
  const child = spawn(process.execPath, args, {
    env: process.env,
    stdio: 'inherit'
  });
  children.set(name, child);
  child.on('error', (error) => {
    console.error(`DM Pilot ${name} process error:`, error.message);
    if (name === 'server') void shutdown(1);
  });
  child.on('exit', (code, signal) => {
    if (children.get(name) === child) children.delete(name);
    if (stopping) return;
    if (name === 'server') {
      serverExited = true;
      console.error(`DM Pilot web server exited (code=${code}, signal=${signal || 'none'}).`);
      void shutdown(code ?? 1);
      return;
    }
    console.error(`DM Pilot worker exited (code=${code}, signal=${signal || 'none'}); restarting in 5 seconds.`);
    setTimeout(() => {
      if (!stopping && !serverExited) startChild('worker', ['scripts/worker.js']);
    }, 5000);
  });
  return child;
}

async function shutdown(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  const active = [...children.values()];
  const exited = Promise.all(active.map((child) => new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once('exit', resolve);
  })));
  for (const child of active) {
    try { child.kill('SIGTERM'); } catch {}
  }
  const forceKill = setTimeout(() => {
    for (const child of active) {
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill('SIGKILL'); } catch {}
      }
    }
  }, 7000);
  forceKill.unref();
  await exited;
  clearTimeout(forceKill);
  process.exit(exitCode);
}

process.on('SIGTERM', () => void shutdown(0));
process.on('SIGINT', () => void shutdown(0));

console.log('Applying database migrations before starting DM Pilot services.');
const migration = spawn(process.execPath, ['scripts/migrate.js'], {
  env: process.env,
  stdio: 'inherit'
});
migration.on('error', (error) => {
  console.error('DM Pilot database migration process failed to start:', error.message);
  void shutdown(1);
});
migration.on('exit', (code) => {
  if (stopping) return;
  if (code !== 0) {
    console.error(`DM Pilot database migrations failed (code=${code}); services will not start.`);
    void shutdown(code ?? 1);
    return;
  }
  console.log('Database migrations complete. Starting DM Pilot web service and worker.');
  startChild('server', ['server.js']);
  startChild('worker', ['scripts/worker.js']);
});

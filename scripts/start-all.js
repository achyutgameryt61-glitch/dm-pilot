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
    if (name === 'server') shutdown(1);
  });
  child.on('exit', (code, signal) => {
    if (children.get(name) === child) children.delete(name);
    if (stopping) return;
    if (name === 'server') {
      serverExited = true;
      console.error(`DM Pilot web server exited (code=${code}, signal=${signal || 'none'}).`);
      shutdown(code ?? 1);
      return;
    }
    console.error(`DM Pilot worker exited (code=${code}, signal=${signal || 'none'}); restarting in 5 seconds.`);
    setTimeout(() => {
      if (!stopping && !serverExited) startChild('worker', ['scripts/worker.js']);
    }, 5000);
  });
  return child;
}

function shutdown(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children.values()) {
    try { child.kill('SIGTERM'); } catch {}
  }
  const forceExit = setTimeout(() => {
    for (const child of children.values()) {
      try { child.kill('SIGKILL'); } catch {}
    }
    process.exit(exitCode);
  }, 8000);
  forceExit.unref();
  if (children.size === 0) process.exit(exitCode);
  for (const child of children.values()) {
    child.once('exit', () => {
      if ([...children.values()].every((item) => item.exitCode !== null || item.killed)) {
        clearTimeout(forceExit);
        process.exit(exitCode);
      }
    });
  }
}

process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));

console.log('Starting DM Pilot web service and background worker in one Render service.');
startChild('server', ['server.js']);
startChild('worker', ['scripts/worker.js']);

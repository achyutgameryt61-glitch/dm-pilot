import 'dotenv/config';
import { closePool } from '../lib/account-store.js';
import { processNextCustomerEmailRequest } from '../lib/customer-email-requests.js';
import { processNextCustomerEmailOutboxJob } from '../lib/customer-email-outbox.js';
import { getMissingEmailWorkerEnvironment, readBoundedInteger } from '../lib/worker-config.js';

const missing = getMissingEmailWorkerEnvironment();
if (missing.length) {
  throw new Error(`Customer email request/outbox worker cannot start; configure: ${missing.join(', ')}`);
}

const pollMs = readBoundedInteger(process.env.EMAIL_WORKER_POLL_MS, {
  fallback: 2000,
  min: 250,
  max: 5000,
  name: 'EMAIL_WORKER_POLL_MS'
});
let stopping = false;
let busy = false;

async function loop() {
  if (busy || stopping) return;
  busy = true;
  try {
    const requestWorked = await processNextCustomerEmailRequest();
    const deliveryWorked = await processNextCustomerEmailOutboxJob();
    if (!requestWorked && !deliveryWorked) await new Promise((resolve) => setTimeout(resolve, pollMs));
  } catch (error) {
    console.error('Customer email request/outbox worker cycle failed:', error.message);
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  } finally {
    busy = false;
    if (!stopping) setImmediate(loop);
  }
}

async function shutdown() {
  if (stopping) return;
  stopping = true;
  while (busy) await new Promise((resolve) => setTimeout(resolve, 50));
  await closePool();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
console.log('DM Pilot customer email outbox worker started.');
loop();

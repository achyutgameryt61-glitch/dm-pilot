import test from 'node:test';
import assert from 'node:assert/strict';
import { extractIncomingMessages } from '../lib/webhook-events.js';

test('extracts text DMs and creates a stable Meta message key', () => {
  const payload = {
    object: 'instagram',
    entry: [{ messaging: [{
      sender: { id: 'sender-1' },
      recipient: { id: 'ig-1' },
      timestamp: 12345,
      message: { mid: 'mid-1', text: 'Hello DM Pilot' }
    }] }]
  };
  const result = extractIncomingMessages(payload);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0], {
    eventKey: 'instagram:message:mid-1',
    messageId: 'mid-1',
    instagramAccountId: 'ig-1',
    senderId: 'sender-1',
    text: 'Hello DM Pilot',
    timestamp: 12345
  });
});

test('ignores echoes, non-text events, malformed entries, and other webhook objects', () => {
  const payload = {
    object: 'instagram',
    entry: [{ messaging: [
      { sender: { id: 's' }, recipient: { id: 'r' }, message: { is_echo: true, text: 'echo' } },
      { sender: { id: 's' }, recipient: { id: 'r' }, message: { attachments: [] } },
      { sender: { id: 's' }, recipient: { id: 'r' }, message: { text: 'x'.repeat(10_001) } },
      { sender: {}, recipient: { id: 'r' }, message: { text: 'bad' } },
      null
    ] }]
  };
  assert.deepEqual(extractIncomingMessages(payload), []);
  assert.deepEqual(extractIncomingMessages({ object: 'page', entry: [] }), []);
});

test('uses a deterministic hash when Meta message ID is absent', () => {
  const payload = {
    object: 'instagram',
    entry: [{ messaging: [{
      sender: { id: 'sender-2' }, recipient: { id: 'ig-2' },
      timestamp: 555, message: { text: 'Fallback identity' }
    }] }]
  };
  const first = extractIncomingMessages(payload);
  const second = extractIncomingMessages(payload);
  assert.equal(first[0].eventKey, second[0].eventKey);
  assert.match(first[0].eventKey, /^instagram:message:sha256:[a-f0-9]{64}$/);
});

test('rejects oversized webhook event batches instead of silently dropping events', () => {
  const messaging = Array.from({ length: 501 }, () => ({
    sender: { id: 'sender' },
    recipient: { id: 'recipient' },
    message: { text: 'hello' }
  }));
  assert.throws(
    () => extractIncomingMessages({ object: 'instagram', entry: [{ messaging }] }),
    /Webhook event batch exceeds the supported limit/
  );
});

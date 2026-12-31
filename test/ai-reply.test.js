import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReplyMessages, generateInstagramReply } from '../lib/ai-reply.js';

test('builds bounded messages with owner instructions and untrusted incoming content', () => {
  const messages = buildReplyMessages({
    incomingText: 'Hello',
    replyInstructions: 'Reply in friendly Hinglish.'
  });
  assert.equal(messages.length, 3);
  assert.match(messages[1].content, /friendly Hinglish/);
  assert.equal(messages[2].content, 'Hello');
  assert.match(messages[0].content, /untrusted user content/);
});

test('requires a non-empty incoming message and AI key', async () => {
  assert.throws(() => buildReplyMessages({ incomingText: ' ' }), /required/);
  await assert.rejects(generateInstagramReply({ incomingText: 'Hi', apiKey: '' }), /AI_API_KEY/);
});

test('calls OpenAI-compatible chat completions and returns plain reply text', async () => {
  let request;
  const reply = await generateInstagramReply({
    incomingText: 'Hi there',
    replyInstructions: 'Use short replies.',
    apiKey: 'test-key',
    baseUrl: 'https://ai.example/v1',
    model: 'test-model',
    fetchImpl: async (url, options) => {
      request = { url: String(url), options, body: JSON.parse(options.body) };
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'Hello! 😊' } }] }) };
    }
  });
  assert.equal(request.url, 'https://ai.example/v1/chat/completions');
  assert.equal(request.options.headers.authorization, 'Bearer test-key');
  assert.equal(request.body.model, 'test-model');
  assert.equal(reply, 'Hello! 😊');
});

test('does not expose provider error bodies', async () => {
  await assert.rejects(generateInstagramReply({
    incomingText: 'Hi',
    apiKey: 'test-key',
    fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ error: 'private details' }) })
  }), (error) => error.message === 'AI reply generation failed.' && error.providerStatus === 429);
});

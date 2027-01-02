import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAiEndpoint, buildReplyMessages, generateInstagramReply } from '../lib/ai-reply.js';

test('builds bounded prompt with owner instructions and untrusted DM', () => {
  const messages = buildReplyMessages({ incomingText: 'Hello', replyInstructions: 'Use friendly Hinglish.' });
  assert.equal(messages.length, 2);
  assert.match(messages[0].content, /untrusted content/);
  assert.match(messages[0].content, /friendly Hinglish/);
  assert.match(messages[0].content, /Hinglish/);
  assert.match(messages[0].content, /latest incoming message/);
  assert.match(messages[0].content, /Do not force a greeting/);
  assert.match(messages[0].content, /What's up\?/);
  assert.match(messages[0].content, /sab theek\?/);
  assert.match(messages[0].content, /Never repeat a question the sender has already answered/);
  assert.match(messages[0].content, /end naturally without a question/);
  assert.equal(messages[1].content, 'Hello');
});

test('defines DM Pilot identity and creator attribution without impersonating the account owner', () => {
  const messages = buildReplyMessages({ incomingText: 'Who are you?' });
  assert.match(messages[0].content, /DM Pilot, created by Achyut/);
  assert.match(messages[0].content, /Do not claim to be the account owner/);
});

test('requires honest memory and a thoughtful, non-agreeable-by-default personality', () => {
  const messages = buildReplyMessages({ incomingText: 'You remember what I said, right?' });
  assert.match(messages[0].content, /Be strictly honest about memory/);
  assert.match(messages[0].content, /Never pretend to remember/);
  assert.match(messages[0].content, /independent-minded conversational style/);
  assert.match(messages[0].content, /rather than automatically agreeing/);
});

test('includes bounded prior conversation turns before the latest message', () => {
  const messages = buildReplyMessages({
    incomingText: 'I told you my exam is tomorrow.',
    conversationHistory: [
      { role: 'user', content: 'I have an exam tomorrow.' },
      { role: 'assistant', content: 'Good luck! Which subject?' },
      { role: 'user', content: 'Maths.' }
    ]
  });
  assert.equal(messages.length, 5);
  assert.equal(messages[1].content, 'I have an exam tomorrow.');
  assert.equal(messages[2].role, 'assistant');
  assert.equal(messages[3].content, 'Maths.');
  assert.equal(messages[4].content, 'I told you my exam is tomorrow.');
});

test('requires incoming text and AI key', async () => {
  assert.throws(() => buildReplyMessages({ incomingText: ' ' }), /required/);
  await assert.rejects(generateInstagramReply({ incomingText: 'Hi', apiKey: '' }), /AI_API_KEY/);
});

test('calls OpenAI-compatible API, applies a timeout, and returns plain text', async () => {
  let request;
  const reply = await generateInstagramReply({
    incomingText: 'Hi', replyInstructions: 'Keep short.', apiKey: 'test',
    baseUrl: 'https://ai.example/v1', model: 'test-model', timeoutMs: 12000,
    fetchImpl: async (url, options) => {
      request = { url: String(url), options, body: JSON.parse(options.body) };
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'Hello!' } }] }) };
    }
  });
  assert.equal(request.url, 'https://ai.example/v1/chat/completions');
  assert.equal(request.options.headers.authorization, 'Bearer test');
  assert.equal(request.options.redirect, 'error');
  assert.equal(request.body.model, 'test-model');
  assert.ok(request.options.signal instanceof AbortSignal);
  assert.equal(request.options.signal.aborted, false);
  assert.equal(reply, 'Hello!');
});

test('aborts an AI request when its timeout expires', async () => {
  await assert.rejects(generateInstagramReply({
    incomingText: 'Hi',
    apiKey: 'test',
    timeoutMs: 5,
    fetchImpl: (_url, options) => new Promise((resolve, reject) => {
      // Keep the Node test process alive until AbortSignal.timeout fires.
      const keepAlive = setTimeout(() => {}, 100);
      options.signal.addEventListener('abort', () => {
        clearTimeout(keepAlive);
        reject(options.signal.reason);
      }, { once: true });
    })
  }), (error) => error.name === 'TimeoutError');
});

test('does not expose provider error body', async () => {
  await assert.rejects(generateInstagramReply({
    incomingText: 'Hi', apiKey: 'test',
    fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ error: 'secret' }) })
  }), (error) => error.message === 'AI reply generation failed.' && error.providerStatus === 429);
});
test('sanitizes malformed provider responses without leaking response bodies', async () => {
  await assert.rejects(generateInstagramReply({
    incomingText: 'Hi', apiKey: 'test',
    fetchImpl: async () => ({ ok: true, json: async () => { throw new SyntaxError('provider secret body'); } })
  }), (error) => error.message === 'AI provider returned an invalid response.' && !error.message.includes('secret'));

  await assert.rejects(generateInstagramReply({
    incomingText: 'Hi', apiKey: 'test',
    fetchImpl: async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('provider secret body'); } })
  }), (error) => error.message === 'AI reply generation failed.' && error.providerStatus === 502 && !error.message.includes('secret'));
});
test('bounds incoming DM and account instructions before sending them to the AI provider', () => {
  const messages = buildReplyMessages({
    incomingText: 'x'.repeat(4500),
    replyInstructions: 'y'.repeat(6500)
  });
  assert.ok(messages[0].content.includes('y'.repeat(6000)));
  assert.equal(messages[0].content.includes('y'.repeat(6001)), false);
  assert.equal(messages[1].content.length, 4000);
});

test('requires secure AI provider endpoints and rejects embedded credentials', () => {
  assert.equal(String(buildAiEndpoint('https://ai.example/v1')), 'https://ai.example/v1/chat/completions');
  assert.equal(String(buildAiEndpoint('http://localhost:8080/v1')), 'http://localhost:8080/v1/chat/completions');
  for (const value of [
    'http://ai.example/v1',
    'https://user:password@ai.example/v1',
    'https://ai.example/v1?token=secret',
    'https://ai.example/v1#fragment',
    'file:///tmp/provider',
    'not a URL'
  ]) {
    assert.throws(() => buildAiEndpoint(value), /AI_BASE_URL/);
  }
});

/**
 * Provider shape tests against local fake HTTP servers (no network, no keys):
 *   ClaudeProvider  → fake Anthropic Messages API (SDK baseURL)
 *   ElevenLabsTranscriber → fake /v1/speech-to-text
 *   provider selection (LLM_PROVIDER / keys)
 *
 * Run after `npm run build --workspace=@lms/api`:
 *   node --test apps/api/test/ai-providers.test.cjs
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

const dist = path.join(__dirname, '..', 'dist', 'ai', 'providers');
const { ClaudeProvider } = require(path.join(dist, 'claude.provider.js'));
const { ElevenLabsTranscriber, groupWords } = require(path.join(dist, 'elevenlabs.transcriber.js'));
const { LLM_TASK_MARKER, LlmOutputError } = require(path.join(dist, 'llm-provider.interface.js'));
const { selectProviderName, selectTranscriber } = require(path.join(dist, 'select-provider.js'));

/** Start a server; `handler(req, body)` returns { status, headers, body }. */
function fakeServer(handler) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const raw = Buffer.concat(chunks);
      const call = { method: req.method, url: req.url, headers: req.headers, raw };
      try {
        call.json = JSON.parse(raw.toString());
      } catch {}
      calls.push(call);
      const out = await handler(call);
      res.writeHead(out.status ?? 200, out.headers ?? { 'content-type': 'application/json' });
      res.end(out.body ?? '');
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ url: `http://127.0.0.1:${server.address().port}`, calls, close: () => server.close() }),
    ),
  );
}

/** A Messages API SSE stream with the given text and stop reason. */
function sse(text, stopReason = 'end_turn', model = 'claude-opus-5-5') {
  const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const parts = [text.slice(0, Math.ceil(text.length / 2)), text.slice(Math.ceil(text.length / 2))];
  return (
    ev('message_start', {
      message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } },
    }) +
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
    parts.map((p) => ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: p } })).join('') +
    ev('content_block_stop', { index: 0 }) +
    ev('message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } }) +
    ev('message_stop', {})
  );
}

const SSE_HEADERS = { 'content-type': 'text/event-stream' };

test('ClaudeProvider.complete: request shape, models, fallbacks, no temperature', async () => {
  const srv = await fakeServer(() => ({ headers: SSE_HEADERS, body: sse('{"ok":true}') }));
  try {
    const p = new ClaudeProvider({ apiKey: 'sk-test', baseURL: srv.url }, null);
    const out = await p.complete(
      [
        { role: 'system', content: `${LLM_TASK_MARKER.analysisReport}\nYou are a coach.` },
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'bad' },
        { role: 'user', content: 'Again' },
      ],
      { temperature: 0.2, maxTokens: 3500 },
    );
    assert.equal(out, '{"ok":true}');
    const c = srv.calls[0];
    assert.match(c.url, /^\/v1\/messages/);
    // The SDK sends the key as x-api-key or Authorization: Bearer depending on its version.
    assert.ok(c.headers['x-api-key'] === 'sk-test' || c.headers.authorization === 'Bearer sk-test', 'api key sent');
    assert.match(String(c.headers['anthropic-beta']), /server-side-fallback-2026-07-01/);
    assert.equal(c.json.model, 'claude-opus-5-5');
    assert.equal(c.json.stream, true);
    assert.ok(c.json.max_tokens >= 16000, 'max_tokens floor');
    assert.equal(c.json.temperature, undefined, 'no sampling params');
    assert.equal(c.json.fallbacks, 'default');
    assert.match(c.json.system, /You are a coach/);
    assert.deepEqual(
      c.json.messages.map((m) => m.role),
      ['user', 'assistant', 'user'],
    );

    // A fast task (per-part notes) goes to the fast model, without fallbacks.
    await p.complete([
      { role: 'system', content: `${LLM_TASK_MARKER.analysisNotes} notes` },
      { role: 'user', content: 'x' },
    ]);
    assert.equal(srv.calls[1].json.model, 'claude-haiku-5-5');
    assert.equal(srv.calls[1].json.fallbacks, undefined);
    // An explicit model / tier wins.
    await p.complete([{ role: 'user', content: 'x' }], { tier: 'fast' });
    assert.equal(srv.calls[2].json.model, 'claude-haiku-5-5');
  } finally {
    srv.close();
  }
});

test('ClaudeProvider: env-style overrides (model, fallbacks off)', async () => {
  const srv = await fakeServer(() => ({ headers: SSE_HEADERS, body: sse('ok') }));
  try {
    const p = new ClaudeProvider({ apiKey: 'k', baseURL: srv.url, model: 'claude-sonnet-5-5', fallbacks: false }, null);
    await p.complete([{ role: 'user', content: 'x' }]);
    assert.equal(srv.calls[0].json.model, 'claude-sonnet-5-5');
    assert.equal(srv.calls[0].json.fallbacks, undefined);
    assert.equal(srv.calls[0].headers['anthropic-beta'], undefined);
  } finally {
    srv.close();
  }
});

test('ClaudeProvider: refusal / max_tokens / HTTP errors surface as llm_* codes', async () => {
  let mode = 'refusal';
  const srv = await fakeServer(() => {
    if (mode === '401')
      return { status: 401, body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) };
    return { headers: SSE_HEADERS, body: sse('partial', mode) };
  });
  try {
    const p = new ClaudeProvider({ apiKey: 'k', baseURL: srv.url }, null);
    await assert.rejects(p.complete([{ role: 'user', content: 'x' }]), (e) => e instanceof LlmOutputError && e.code === 'llm_refused');
    mode = 'max_tokens';
    await assert.rejects(p.complete([{ role: 'user', content: 'x' }]), (e) => e instanceof LlmOutputError && e.code === 'llm_truncated');
    mode = '401';
    await assert.rejects(p.complete([{ role: 'user', content: 'x' }]), (e) => e.status === 401);
  } finally {
    srv.close();
  }
});

test('ClaudeProvider.stream yields text deltas; transcribe delegates', async () => {
  const srv = await fakeServer(() => ({ headers: SSE_HEADERS, body: sse('Привет, мир') }));
  try {
    const seen = [];
    const stt = { name: 'fake', transcribe: async (input) => (seen.push(input.fileName), { text: 'a', segments: [], durationSec: 1, language: 'ru' }) };
    const p = new ClaudeProvider({ apiKey: 'k', baseURL: srv.url }, stt);
    let text = '';
    for await (const d of p.stream([{ role: 'user', content: 'x' }])) text += d;
    assert.equal(text, 'Привет, мир');
    const r = await p.transcribe({ audio: Buffer.from('x'), fileName: 'a.ogg', mimeType: 'audio/ogg' });
    assert.equal(r.text, 'a');
    assert.deepEqual(seen, ['a.ogg']);
    assert.equal(p.transcriberName, 'fake');
    const bare = new ClaudeProvider({ apiKey: 'k', baseURL: srv.url }, null);
    await assert.rejects(bare.transcribe({ audio: Buffer.from('x'), fileName: 'a', mimeType: 'audio/ogg' }), (e) => e.code === 'stt_not_configured');
  } finally {
    srv.close();
  }
});

test('ElevenLabsTranscriber: multipart request and word → segment mapping', async () => {
  const words = [
    { text: 'Здравствуйте,', start: 0.0, end: 0.6, type: 'word', speaker_id: 'speaker_0' },
    { text: ' ', start: 0.6, end: 0.7, type: 'spacing', speaker_id: 'speaker_0' },
    { text: 'коллеги.', start: 0.7, end: 1.2, type: 'word', speaker_id: 'speaker_0' },
    { text: ' ', start: 1.2, end: 1.3, type: 'spacing' },
    { text: 'Сегодня', start: 1.3, end: 1.8, type: 'word', speaker_id: 'speaker_0' },
    { text: ' ', start: 1.8, end: 1.9, type: 'spacing' },
    { text: 'PRD.', start: 1.9, end: 4.5, type: 'word', speaker_id: 'speaker_0' },
    { text: '(смех)', start: 4.5, end: 5.0, type: 'audio_event' },
    { text: 'Вопрос?', start: 5.2, end: 6.0, type: 'word', speaker_id: 'speaker_1' },
    { text: 'Ответ', start: 9.0, end: 9.5, type: 'word', speaker_id: 'speaker_0' },
  ];
  const srv = await fakeServer((c) => {
    if (c.headers['xi-api-key'] !== 'el-key') return { status: 401, body: '{"detail":"bad key"}' };
    return { body: JSON.stringify({ language_code: 'rus', text: 'Здравствуйте, коллеги. Сегодня PRD. Вопрос? Ответ', words }) };
  });
  try {
    const t = new ElevenLabsTranscriber('el-key', 'scribe_v1', srv.url);
    const r = await t.transcribe({ audio: Buffer.from('OggS fake'), fileName: 'lesson-0.ogg', mimeType: 'audio/ogg' });
    const c = srv.calls[0];
    assert.equal(c.url, '/v1/speech-to-text');
    assert.match(String(c.headers['content-type']), /multipart\/form-data/);
    const body = c.raw.toString();
    assert.match(body, /name="model_id"\r\n\r\nscribe_v1/);
    assert.match(body, /name="timestamps_granularity"\r\n\r\nword/);
    assert.match(body, /name="file"; filename="lesson-0.ogg"/);
    assert.equal(r.language, 'rus');
    assert.equal(r.durationSec, 10);
    assert.deepEqual(
      r.segments.map((s) => [s.start, s.speaker, s.text]),
      [
        [0, 'S1', 'Здравствуйте, коллеги. Сегодня PRD.'],
        [5.2, 'S2', 'Вопрос?'],
        [9, 'S1', 'Ответ'],
      ],
    );
    const bad = new ElevenLabsTranscriber('wrong', 'scribe_v1', srv.url);
    await assert.rejects(bad.transcribe({ audio: Buffer.from('x'), fileName: 'a.ogg', mimeType: 'audio/ogg' }), (e) => e.status === 401);
  } finally {
    srv.close();
  }
});

test('groupWords splits long monologues at 15 s', () => {
  const words = Array.from({ length: 40 }, (_, i) => ({ text: `w${i}`, start: i, end: i + 0.8, type: 'word' }));
  const segs = groupWords(words);
  assert.ok(segs.length >= 3);
  assert.ok(segs.every((s) => s.end - s.start <= 16));
});

test('provider / transcriber selection', () => {
  const cfg = (env) => ({ get: (k) => env[k] });
  assert.equal(selectProviderName(cfg({})), 'mock');
  assert.equal(selectProviderName(cfg({ GROQ_API_KEY: 'g' })), 'groq');
  assert.equal(selectProviderName(cfg({ GROQ_API_KEY: 'g', ANTHROPIC_API_KEY: 'a' })), 'claude');
  assert.equal(selectProviderName(cfg({ ANTHROPIC_API_KEY: 'a', LLM_PROVIDER: 'groq' })), 'groq');
  assert.equal(selectProviderName(cfg({ ANTHROPIC_API_KEY: 'a', LLM_PROVIDER: 'mock' })), 'mock');
  assert.equal(selectTranscriber(cfg({})), null);
  assert.equal(selectTranscriber(cfg({ GROQ_API_KEY: 'g' })).name, 'groq-whisper');
  assert.equal(selectTranscriber(cfg({ GROQ_API_KEY: 'g', ELEVENLABS_API_KEY: 'e' })).name, 'elevenlabs');
});

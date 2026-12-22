'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { CloudAgentSession } = require('../agents/_cloud/client');
const { scanSync } = require('../agents/_runtime/loader');
const { detectTier } = require('../agents/_runtime/ui-host');

const root = path.join(__dirname, '..');
const { manifest } = scanSync(path.join(root, 'agents')).find((a) => a.id === 'magi');

test('MAGI loads as a cloud UI with the same language values as its manifest', () => {
  assert.equal(manifest.execution, 'cloud');
  assert.equal(detectTier(manifest), 2);
  assert.equal(manifest.params[0].required, true);
  const html = fs.readFileSync(path.join(root, 'agents/magi/ui.html'), 'utf8');
  const select = html.split('data-prerun-language>')[1].split('</select>')[0];
  assert.deepEqual([...select.matchAll(/option value="([^"]+)"/g)].map((m) => m[1]), manifest.params[1].options);
});

function sse(data) {
  // Split even UTF-8 characters and CRLF separators across reads.
  const bytes = new TextEncoder().encode(data);
  const stream = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

function fixture(responses) {
  const events = [];
  const calls = [];
  const session = new CloudAgentSession({
    baseUrl: 'https://example.com/', agentId: 'magi', manifest, onEvent: (event) => events.push(event),
  });
  session._fetch = async (method, route, body) => {
    calls.push({ method, route, body });
    return responses.shift();
  };
  return { session, calls, events };
}

test('a user turn can stream a reply and then synthesis on the same session', async () => {
  const { session, calls, events } = fixture([
    sse(': ping\r\n\r\nevent: session_start\r\ndata: {"session_id":"a/b"}\r\n\r\n' +
        'event: speech_delta\r\ndata: {"text":"你好"}\r\n\r\nevent: done\r\ndata: {"reason":"user_turn"}\r\n\r\n'),
    sse('event: reflection\ndata: {"text":"Why?"}\n\nevent: done\ndata: {"reason":"user_turn"}\n\n'),
    sse('event: synthesis_delta\ndata: {"text":"End"}\n\nevent: done\ndata: {"reason":"synthesis"}'),
  ]);
  await session.run({ question: 'Start?' });
  await session.sendMessage({ action: 'user_reply', text: 'More' });
  await session.sendMessage({ action: 'synthesize', text: '' });
  assert.deepEqual(calls.map((c) => c.route), [
    '/magi/sessions', '/magi/sessions/a%2Fb/messages', '/magi/sessions/a%2Fb/messages',
  ]);
  assert.deepEqual(calls[1].body, { action: 'user_reply', text: 'More' });
  assert.deepEqual(events.map((e) => e.message?.kind || e.result?.reason),
    ['session_start', 'speech_delta', 'user_turn', 'reflection', 'user_turn', 'synthesis_delta', 'synthesis']);
  assert.equal(events[1].message.text, '你好');
});

test('an SSE error is terminal and never followed by success', async () => {
  const { session, events } = fixture([sse('event: error\ndata: {"message":"offline"}\n\nevent: done\ndata: {}\n\n')]);
  await session.run({});
  assert.deepEqual(events, [{ type: 'error', agentId: 'magi', message: 'offline' }]);
});

test('a turn with no session ID reports the protocol error', async () => {
  const { session, events } = fixture([sse('event: done\ndata: {"reason":"user_turn"}\n\n')]);
  await session.run({});
  assert.equal(events[0].type, 'error');
  assert.match(events[0].message, /session ID/);
});

test('cancelling a paused JSON session sends DELETE and completes once', async () => {
  const { session, calls, events } = fixture([Response.json({ sessionId: 'one', reason: 'user_turn' })]);
  await session.run({});
  await session.cancel();
  await session.cancel();
  assert.equal(session.abortController.signal.aborted, true);
  assert.deepEqual(calls[1], { method: 'DELETE', route: '/magi/sessions/one', body: undefined });
  assert.equal(events.length, 2);
  assert.equal(events[1].cancelled, true);
});

test('the preload removes only the progress listener for the disposed mount', () => {
  const ipcRenderer = new EventEmitter();
  let api;
  const contextBridge = { exposeInMainWorld: (_name, exposed) => { api = exposed; } };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'preload.js'), 'utf8'), {
    require: () => ({ contextBridge, ipcRenderer }), process: { platform: 'linux' },
  });
  const received = [];
  api.onAgentProgress((_evt) => received.push('shell'));
  const unsubscribe = api.onAgentProgress((_evt) => received.push('MAGI'));
  unsubscribe();
  ipcRenderer.emit('agent:progress', {}, { type: 'done' });
  assert.deepEqual(received, ['shell']);
});

test('a JSON acknowledgement is valid while the original event stream is open', async () => {
  const encode = (s) => new TextEncoder().encode(s);
  let stream;
  const open = new ReadableStream({ start(controller) { stream = controller; } });
  const { session, events } = fixture([
    new Response(open, { headers: { 'Content-Type': 'text/event-stream' } }),
    Response.json({ accepted: true }),
  ]);
  stream.enqueue(encode('event: session\ndata: {"sessionId":"one"}\n\nevent: reflection\ndata: {}\n\n'));
  const running = session.run({});
  await new Promise((resolve) => setImmediate(resolve));
  await session.sendMessage({ action: 'continue' });
  assert.deepEqual(events.map((e) => e.type), ['progress']);
  stream.enqueue(encode('event: done\ndata: {"reason":"synthesis"}\n\n'));
  await running;
  assert.equal(events[1].result.reason, 'synthesis');
});

test('a reply with no stream after user_turn reports an error instead of waiting forever', async () => {
  const { session, events } = fixture([
    Response.json({ sessionId: 'one', reason: 'user_turn' }),
    new Response(null, { status: 204 }),
  ]);
  await session.run({});
  await session.sendMessage({ action: 'continue' });
  assert.equal(events[1].type, 'error');
});

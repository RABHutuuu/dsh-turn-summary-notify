import test from 'node:test';
import assert from 'node:assert/strict';

import { apply, inject } from '../index.js';

function makeContext() {
  const sent = [];
  const handlers = new Map();
  const cleanups = [];
  const ctx = {
    systemNotifications: {
      registerCaller(info) {
        sent.info = info;
        return {
          notify(payload) {
            sent.push(payload);
            return { ok: true, recipients: 1 };
          },
          dispose() {
            sent.disposed = true;
          },
        };
      },
    },
    get(name) {
      return name === 'sessionTitle'
        ? { get: () => ({ title: '给 DSH 加完成通知' }) }
        : undefined;
    },
    on(type, fn) {
      const list = handlers.get(type) ?? [];
      list.push(fn);
      handlers.set(type, list);
    },
    effect(fn) {
      cleanups.push(fn());
    },
    logger: { warn() {} },
  };

  function emitSession(session, event) {
    for (const fn of handlers.get('session/event') ?? []) fn(session, event);
  }

  function dispose() {
    for (const cleanup of cleanups) cleanup();
  }

  return { ctx, sent, emitSession, dispose };
}

function textMessage(text) {
  return { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] };
}

test('the plugin declares the systemNotifications dependency', () => {
  assert.deepEqual(inject, ['systemNotifications']);
});

test('a completed top-level turn notifies with title, task and result', () => {
  const { ctx, sent, emitSession, dispose } = makeContext();
  apply(ctx, {});
  const session = { id: 's1', header: {} };

  emitSession(session, { type: 'turn/start', data: { turn: 5 } });
  emitSession(session, { type: 'user/message', data: textMessage('给 DSH 加一个完成摘要通知') });
  emitSession(session, {
    type: 'assistant/message',
    data: { turn: 5, message: { content: [{ type: 'text', text: '已经装好了，下一轮结束就会弹通知。' }] } },
  });
  emitSession(session, { type: 'turn/end', data: { turn: 5, reason: { kind: 'completed' } } });

  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, '回复完成 · 给 DSH 加完成通知');
  assert.equal(sent[0].body, '工作：给 DSH 加一个完成摘要通知\n结果：已经装好了，下一轮结束就会弹通知。');
  assert.ok(sent.info.id === 'dsh-turn-summary-notify');

  dispose();
  assert.equal(sent.disposed, true);
});

test('subagent sessions, aborted turns and other sessions do not notify', () => {
  const { ctx, sent, emitSession } = makeContext();
  apply(ctx, {});
  const child = { id: 's2', header: { origin: 'subagent' } };
  emitSession(child, { type: 'turn/start', data: { turn: 1 } });
  emitSession(child, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });

  const session = { id: 's3', header: {} };
  emitSession(session, { type: 'turn/start', data: { turn: 1 } });
  emitSession(session, { type: 'user/message', data: textMessage('任务') });
  emitSession(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } });

  assert.equal(sent.length, 0);
});

test('two concurrent sessions each keep their own accumulator', () => {
  const { ctx, sent, emitSession } = makeContext();
  apply(ctx, {});
  const a = { id: 'a', header: {} };
  const b = { id: 'b', header: {} };

  emitSession(a, { type: 'turn/start', data: { turn: 1 } });
  emitSession(b, { type: 'turn/start', data: { turn: 1 } });
  emitSession(a, { type: 'user/message', data: textMessage('A 的任务') });
  emitSession(b, { type: 'user/message', data: textMessage('B 的任务') });
  emitSession(a, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  emitSession(b, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });

  assert.equal(sent.length, 2);
  assert.match(sent[0].body, /A 的任务/);
  assert.match(sent[1].body, /B 的任务/);
});

test('a plugin loaded mid-turn recovers the task from the session log', () => {
  const { ctx, sent, emitSession } = makeContext();
  apply(ctx, {});
  const session = {
    id: 's4',
    header: {},
    snapshotEvents: () => [
      { type: 'turn/start', seq: 10, data: { turn: 3 } },
      { type: 'user/message', seq: 11, data: textMessage('重载前提出的任务') },
      { type: 'assistant/message', seq: 12, data: { turn: 3, message: { content: [{ type: 'text', text: '重载后完成的结果' }] } } },
      { type: 'turn/end', seq: 13, data: { turn: 3, reason: { kind: 'completed' } } },
    ],
  };

  // The reload happened after the user message: only the tail arrives live.
  emitSession(session, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } }, seq: 13 });
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /重载前提出的任务/);
  assert.match(sent[0].body, /重载后完成的结果/);
});

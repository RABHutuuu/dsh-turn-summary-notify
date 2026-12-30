import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_OPTIONS,
  buildNotification,
  clipText,
  createTurnState,
  extractText,
  isSubagent,
  normaliseOptions,
  replayTurnState,
  stepTurnState,
  stripFormatting,
  stripSystemWrappers,
} from '../summary.js';

function textBlock(text) {
  return { type: 'text', text };
}

function userMessage(text, source = 'user') {
  return { role: 'user', source: { kind: source }, content: [textBlock(text)] };
}

test('extractText uses only visible text blocks', () => {
  assert.equal(extractText({
    content: [
      { type: 'reasoning', text: 'private chain' },
      textBlock('答案第一行'),
      { type: 'tool_call', name: 'bash' },
      textBlock('答案第二行'),
    ],
  }), '答案第一行\n答案第二行');
  assert.equal(extractText(undefined), '');
});

test('stepTurnState records the user request, latest answer and tool count', () => {
  let state = stepTurnState(undefined, { type: 'turn/start', data: { turn: 3 } });
  state = stepTurnState(state, { type: 'user/message', data: userMessage('  帮我查一下令牌  ') });
  state = stepTurnState(state, { type: 'assistant/message', data: { turn: 3, message: { content: [textBlock('我先看看。')] } } });
  state = stepTurnState(state, { type: 'tool/call', data: { turn: 3, name: 'bash' } });
  state = stepTurnState(state, { type: 'assistant/message', data: { turn: 3, message: { content: [textBlock('查完了，没有配置。')] } } });

  assert.equal(state.request, '  帮我查一下令牌  ');
  assert.equal(state.result, '查完了，没有配置。');
  assert.equal(state.toolCalls, 1);
});

test('injected user-role messages do not become the task', () => {
  let state = createTurnState(1);
  state = stepTurnState(state, { type: 'user/message', data: userMessage('系统提醒', 'hook') });
  state = stepTurnState(state, { type: 'user/message', data: userMessage('  真正的问题  ') });
  assert.equal(state.request.trim(), '真正的问题');
});

test('system-reminder wrappers are excluded from the request', () => {
  const text = '把插件装好\n<system-reminder>提示已过期</system-reminder>';
  assert.match(stripSystemWrappers(text), /^把插件装好\s*$/);
  let state = createTurnState(1);
  state = stepTurnState(state, { type: 'user/message', data: userMessage(text) });
  const built = buildNotification({ sessionTitle: '测试', request: state.request, result: state.result });
  assert.match(built.body, /工作：把插件装好/);
  assert.doesNotMatch(built.body, /提示已过期/);
});

test('a new turn resets the accumulator', () => {
  let state = createTurnState(1);
  state = stepTurnState(state, { type: 'user/message', data: userMessage('旧任务') });
  state = stepTurnState(state, { type: 'turn/start', data: { turn: 2 } });
  assert.deepEqual(state, createTurnState(2, true));
});

test('replayTurnState rebuilds the turn before a mid-turn plugin reload', () => {
  const events = [
    { type: 'turn/start', seq: 1, data: { turn: 7 } },
    { type: 'user/message', seq: 2, data: userMessage('上一轮') },
    { type: 'turn/end', seq: 3, data: { turn: 7, reason: { kind: 'completed' } } },
    { type: 'turn/start', seq: 4, data: { turn: 8 } },
    { type: 'user/message', seq: 5, data: userMessage('被插件重载时漏掉的请求') },
    { type: 'assistant/message', seq: 6, data: { turn: 8, message: { content: [textBlock('答案')] } } },
    { type: 'tool/call', seq: 7, data: { turn: 8 } },
    { type: 'turn/end', seq: 8, data: { turn: 8, reason: { kind: 'completed' } } },
  ];
  const state = replayTurnState(events, 8, 8);
  assert.equal(state.turn, 8);
  assert.equal(state.request, '被插件重载时漏掉的请求');
  assert.equal(state.result, '答案');
  assert.equal(state.toolCalls, 1);
  assert.equal(replayTurnState(events, 8, 4), null);
});

test('subagent sessions are excluded', () => {
  assert.equal(isSubagent({ header: { origin: 'subagent' } }), true);
  assert.equal(isSubagent({ header: { delegationDepth: 1 } }), true);
  assert.equal(isSubagent({ header: { origin: 'side' } }), false);
  assert.equal(isSubagent({ header: {} }), false);
  assert.equal(isSubagent(undefined), false);
});

test('buildNotification identifies the conversation and clips the summary', () => {
  const built = buildNotification({
    sessionTitle: '  给 DSH 加通知  ',
    request: '帮我做一个插件：\n当工作完成时发通知',
    result: '已经装好了。\n\n**请打开一个会话试一下**',
    options: { maxRequestChars: 20, maxResultChars: 22 },
  });
  assert.equal(built.title, '回复完成 · 给 DSH 加通知');
  assert.match(built.body, /^工作：/);
  assert.match(built.body, /\n结果：/);
  assert.ok(built.body.length <= 2000);
  assert.ok(!built.body.includes('\n\n'));
  assert.ok(!built.body.includes('**'));
});

test('formatting and Unicode clipping keep a bounded display form', () => {
  const text = '## 标题\n\n- [链接](https://example.test)\n- `code`';
  const stripped = stripFormatting(text);
  assert.match(stripped, /标题/);
  assert.match(stripped, /链接/);
  assert.doesNotMatch(stripped, /https:/);
  assert.doesNotMatch(stripped, /`/);
  assert.equal(Array.from(clipText('🎉🎉🎉🎉', 3)).length, 3);
  assert.ok(clipText('🎉🎉🎉🎉', 3).endsWith('…'));
});

test('the config values are clamped to safe display limits', () => {
  assert.deepEqual(normaliseOptions(undefined), DEFAULT_OPTIONS);
  assert.deepEqual(normaliseOptions({ maxRequestChars: 999, maxResultChars: 1 }), {
    maxRequestChars: 180,
    maxResultChars: 20,
    announceOnStart: false,
  });
  const fallback = buildNotification({
    request: '',
    result: '',
    toolCalls: 4,
  });
  assert.match(fallback.body, /4 次工具调用/);
  assert.match(fallback.title, /未命名会话/);
});

test('normaliseOptions treats null, empty, boolean and NaN values as invalid', () => {
  for (const bad of [null, undefined, '', '   ', false, true, NaN, 'abc', {}, []]) {
    assert.deepEqual(
      normaliseOptions({ maxRequestChars: bad, maxResultChars: bad, announceOnStart: bad }),
      { ...DEFAULT_OPTIONS, announceOnStart: bad === true },
    );
  }
  assert.deepEqual(normaliseOptions({ maxRequestChars: '12.9', maxResultChars: ' 30 ', announceOnStart: 'true' }), {
    maxRequestChars: 12,
    maxResultChars: 30,
    announceOnStart: false,
  });
});

test('clipText handles non-positive budgets without returning a lone ellipsis', () => {
  assert.equal(clipText('abc', 0), '');
  assert.equal(clipText('abc', -3), '');
  assert.equal(clipText('abc', 1), '…');
  assert.equal(clipText('abc', 2), 'a…');
  assert.equal(clipText('abc', 3), 'abc');
});

test('stepTurnState ignores tool calls from another turn', () => {
  let state = stepTurnState(undefined, { type: 'turn/start', data: { turn: 3 } });
  state = stepTurnState(state, { type: 'tool/call', data: { turn: 4, callId: 'c1', name: 'bash' } });
  assert.equal(state.toolCalls, 0);
  state = stepTurnState(state, { type: 'tool/call', data: { turn: 3, callId: 'c2', name: 'bash' } });
  assert.equal(state.toolCalls, 1);
});

test('formatting cleanup keeps identifier underscores and handles nested link parentheses', () => {
  assert.equal(stripFormatting('调用 __init__ 和 __main__'), '调用 __init__ 和 __main__');
  assert.equal(stripFormatting('**重点**'), '重点');
  assert.equal(stripFormatting('1. 第一项'), '第一项');
  assert.equal(stripFormatting('[文档](https://example.test/a_(b))'), '文档');
});

test('buildNotification clips at 2000 code points without splitting surrogate pairs', () => {
  const emoji = '😀';
  const built = buildNotification({
    request: emoji.repeat(1000),
    result: emoji.repeat(1000),
    options: { maxRequestChars: 1000, maxResultChars: 1000 },
  });
  assert.equal(Array.from(built.body).length, 2000);
  assert.equal(built.body.isWellFormed(), true);
  assert.ok(built.body.endsWith('…'));
});

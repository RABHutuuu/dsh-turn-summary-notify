/**
 * Pure helpers for turning one DSH turn into a short notification.
 *
 * This file deliberately knows nothing about Cordis or Electron: the Host
 * half owns the event plumbing and calls buildNotification() at turn end.
 */

export const DEFAULT_OPTIONS = Object.freeze({
  maxRequestChars: 56,
  maxResultChars: 150,
  announceOnStart: false,
});

function clampInteger(value, fallback, min, max) {
  if (typeof value !== 'number' && typeof value !== 'string') return fallback;
  if (typeof value === 'string' && value.trim() === '') return fallback;
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(number)));
}

/** Normalize the small JSON config accepted by the bundle row. */
export function normaliseOptions(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return {
    maxRequestChars: clampInteger(source.maxRequestChars, DEFAULT_OPTIONS.maxRequestChars, 10, 180),
    maxResultChars: clampInteger(source.maxResultChars, DEFAULT_OPTIONS.maxResultChars, 20, 600),
    announceOnStart: source.announceOnStart === true,
  };
}

/** Clip to a Unicode-code-point budget, marking the cut with a single ellipsis. */
export function clipText(value, maxChars) {
  if (typeof value !== 'string' || value.length === 0) return '';
  const limit = typeof maxChars === 'number' && Number.isFinite(maxChars) ? Math.floor(maxChars) : 0;
  if (limit <= 0) return '';
  const chars = Array.from(value);
  if (chars.length <= limit) return value;
  return `${chars.slice(0, limit - 1).join('')}…`;
}

/** Collapse all whitespace so a notification is not given arbitrary line breaks. */
export function oneLine(value) {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
}

/**
 * Make model Markdown acceptable as plain notification text.
 * Actual HTML/JS is never interpreted here; this is display-only.
 */
export function stripFormatting(value) {
  if (typeof value !== 'string' || value.length === 0) return '';
  return value
    .replace(/```[\s\S]*?```/gu, ' [代码] ')
    .replace(/`([^`\n]+)`/gu, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, '')
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/gu, '$1')
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/gu, '$1')
    .replace(/^#{1,6}\s+/gmu, '')
    .replace(/^\s*[-*+]\s+/gmu, '')
    .replace(/^\s*\d+[.)]\s+/gmu, '')
    .replace(/^\s*>\s?/gmu, '');
}

/** Remove harness-injected wrapper blocks that may ride in the stored user text. */
export function stripSystemWrappers(value) {
  if (typeof value !== 'string' || value.length === 0) return '';
  return value
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
    .replace(/<acp\b[^>]*>[\s\S]*?<\/acp>/gi, ' ');
}

/**
 * Return only the visible text blocks of an AssistantMessage/UserMessage.
 * Tool-use blocks, reasoning blocks and images do not count as the answer.
 */
export function extractText(message) {
  const content = message?.content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n');
}

/** Delegated/child sessions must not produce one notification each. */
export function isSubagent(session) {
  const header = session?.header;
  if (header?.origin === 'subagent') return true;
  return typeof header?.delegationDepth === 'number' && header.delegationDepth > 0;
}

/** Per-session, in-memory, non-durable accumulator for the current turn. */
export function createTurnState(turn = null, fromStart = false) {
  return {
    turn,
    fromStart,
    request: '',
    result: '',
    toolCalls: 0,
  };
}

/**
 * Apply one `session/event` to a turn accumulator. It mutates the supplied
 * state object; callers own one state per session and discard it at turn end.
 */
export function stepTurnState(previous, event) {
  if (event === null || typeof event !== 'object') return previous;

  if (event.type === 'turn/start') {
    return createTurnState(event.data?.turn ?? null, true);
  }

  if (event.type === 'user/message') {
    const state = previous ?? createTurnState();
    if (!state.request) {
      const message = event.data;
      if (message?.role === 'user' && message?.source?.kind === 'user') {
        const text = stripSystemWrappers(extractText(message));
        if (oneLine(text) !== '') state.request = text;
      }
    }
    return state;
  }

  if (event.type === 'assistant/message') {
    let state = previous;
    const turn = event.data?.turn;
    if (!state) state = createTurnState(turn ?? null);
    else if (state.turn !== null && turn !== undefined && state.turn !== turn) return state;

    const text = extractText(event.data?.message);
    if (oneLine(text) !== '') state.result = text;
    return state;
  }

  if (event.type === 'tool/call') {
    const turn = event.data?.turn;
    let state = previous;
    if (!state) state = createTurnState(turn ?? null);
    else if (state.turn !== null && turn !== undefined && state.turn !== turn) return state;
    state.toolCalls += 1;
    return state;
  }

  return previous;
}

/**
 * Rebuild the summary state of one turn from the session log. A plugin that is
 * (re)loaded mid-turn misses the earlier session/event notifications, so the
 * turn/end handler uses this to recover the original request.
 */
export function replayTurnState(events, turn, endSeq = Infinity) {
  if (!Array.isArray(events) || turn === null || turn === undefined) return null;
  let state = null;
  let inTurn = false;
  for (const event of events) {
    if (event === null || typeof event !== 'object') continue;
    if (typeof event.seq === 'number' && event.seq >= endSeq) break;
    if (event.type === 'turn/start') {
      inTurn = event.data?.turn === turn;
      state = inTurn ? createTurnState(turn) : null;
      continue;
    }
    if (!inTurn) continue;
    if (event.type === 'turn/end') {
      inTurn = false;
      continue;
    }
    state = stepTurnState(state, event);
  }
  return state && state.turn === turn ? state : null;
}

/**
 * Build the title/body pair passed to systemNotifications.notify().
 * `sessionTitle` identifies the conversation, `request` says what the turn
 * was asked to do, and `result` is the beginning of the final answer.
 */
export function buildNotification(input = {}) {
  const options = input.options ?? DEFAULT_OPTIONS;
  const request = clipText(oneLine(stripFormatting(input.request ?? '')), options.maxRequestChars);
  const result = clipText(oneLine(stripFormatting(input.result ?? '')), options.maxResultChars);

  const parts = [];
  if (request) parts.push(`工作：${request}`);
  if (result) parts.push(`结果：${result}`);
  if (parts.length === 0) {
    const tools = Number.isFinite(input.toolCalls) && input.toolCalls > 0 ? `（${input.toolCalls} 次工具调用）` : '';
    parts.push(`本轮回复已完成${tools}。`);
  }

  const titleSource = oneLine(stripFormatting(input.sessionTitle ?? ''))
    || clipText(request, 28)
    || '未命名会话';
  const title = clipText(`回复完成 · ${titleSource}`, 120);
  const body = clipText(parts.join('\n'), 2000);
  return { title, body };
}

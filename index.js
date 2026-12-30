import {
  buildNotification,
  createTurnState,
  isSubagent,
  normaliseOptions,
  replayTurnState,
  stepTurnState,
} from './summary.js';

export const name = 'dsh-turn-summary-notify';
// A host-only companion: the notification channel lives in the base service.

// Wait for dsh-system-notification's public Host service. It owns the
// owner-only SSE channel and the browser Notification call; this plugin only
// decides what to say and when a user-visible turn has completed.
export const inject = ['systemNotifications'];

const CALLER_INFO = Object.freeze({
  id: 'dsh-turn-summary-notify',
  displayName: '完成摘要通知',
  version: '0.1.0',
  description: '回复完成时发送带会话名、本轮任务和回答摘要的系统通知。',
});

function warn(ctx, message) {
  try {
    ctx.logger?.warn?.(`turn-summary-notify: ${message}`);
  } catch {
    // Logging must never break the notification path.
  }
}

function notifySafely(ctx, caller, payload) {
  try {
    const outcome = caller.notify(payload);
    if (!outcome?.ok) {
      warn(ctx, `notification not delivered (${outcome?.reason ?? 'unknown'})`);
    }
  } catch (error) {
    warn(ctx, `cannot send notification: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function titleOf(ctx, session) {
  try {
    const title = ctx.get('sessionTitle')?.get(session)?.title;
    return typeof title === 'string' ? title : '';
  } catch {
    return '';
  }
}

function sessionKeyOf(session) {
  const id = session?.id ?? session?.header?.id;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : '';
}

/**
 * @param {object} ctx - Host plugin context.
 * @param {{ maxRequestChars?: number, maxResultChars?: number, announceOnStart?: boolean }} [config]
 */
export function apply(ctx, config = {}) {
  const options = normaliseOptions(config);
  let caller;
  try {
    caller = ctx.systemNotifications.registerCaller(CALLER_INFO);
  } catch (error) {
    warn(ctx, `cannot register notification caller: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  ctx.effect(() => () => {
    caller.dispose();
  });

  if (options.announceOnStart) {
    notifySafely(ctx, caller, {
      title: '完成摘要通知已启用',
      body: '下一次回复完成时，会显示会话名、本轮任务和一小段回答摘要。',
    });
  }

  // In-memory only: a notification is useful only while its turn is live, so
  // there is nothing worth persisting or replaying after a restart.
  const turns = new Map();
  const MAX_TRACKED_SESSIONS = 200;

  ctx.effect(() => () => {
    turns.clear();
  });

  ctx.on('session/event', (session, event) => {
    if (!session || event === null || typeof event !== 'object') return;
    if (isSubagent(session)) return;

    const key = sessionKeyOf(session);
    if (key === '') return;

    try {
      if (event.type === 'turn/end') {
        let state = turns.get(key);
        turns.delete(key);
        if (event.data?.reason?.kind !== 'completed') return;
        if (state && state.turn !== null && event.data?.turn !== undefined && state.turn !== event.data.turn) return;
        if (!state?.fromStart) {
          try {
            const recovered = replayTurnState(session.snapshotEvents?.(), event.data?.turn, event.seq);
            if (recovered) {
              state = {
                turn: state?.turn ?? recovered.turn,
                fromStart: state?.fromStart || recovered.fromStart,
                request: state?.request || recovered.request,
                result: state?.result || recovered.result,
                toolCalls: Math.max(state?.toolCalls ?? 0, recovered.toolCalls ?? 0),
              };
            }
          } catch (error) {
            warn(ctx, `cannot recover turn summary: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        state ??= createTurnState(event.data?.turn ?? null);

        const { title, body } = buildNotification({
          sessionTitle: titleOf(ctx, session),
          request: state.request,
          result: state.result,
          toolCalls: state.toolCalls,
          options,
        });
        notifySafely(ctx, caller, { title, body });
        return;
      }

      const next = stepTurnState(turns.get(key), event);
      if (next) {
        if (!turns.has(key) && turns.size >= MAX_TRACKED_SESSIONS) {
          const oldest = turns.keys().next().value;
          if (oldest !== undefined) turns.delete(oldest);
        }
        turns.set(key, next);
      }
    } catch (error) {
      warn(ctx, `cannot handle ${event.type ?? 'session event'}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

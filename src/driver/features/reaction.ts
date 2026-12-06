import type { DriverFeature } from '../turn-features';
import type { MainTurnFeatureDeps } from './types';

const REACTION_REFRESH_TIMEOUT_MS = 10_000;

const abortable = async <T>(promise: Promise<T>, signal: AbortSignal): Promise<T> => {
  signal.throwIfAborted();
  let abort: (() => void) | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      abort = () => reject(signal.reason ?? new Error('Operation aborted'));
      promise.then(resolve, reject);
      signal.addEventListener('abort', abort, { once: true });
    });
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
  }
};

const withTimeoutSignal = async <T>(
  signal: AbortSignal,
  timeoutMs: number,
  run: (timeoutSignal: AbortSignal) => Promise<T>,
): Promise<T> => {
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal.reason);
  if (signal.aborted) {
    controller.abort(signal.reason);
  } else {
    signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`Timed out after ${timeoutMs}ms`, 'TimeoutError'));
  }, timeoutMs);
  try {
    return await abortable(run(controller.signal), controller.signal);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
};

export const createReactionFeature = (deps: MainTurnFeatureDeps): DriverFeature => ({
  name: 'reaction',
  prepareCapabilities: async ctx => {
    const { turn, signal } = ctx;
    if (deps.chatConfig.platform !== 'telegram' || !deps.refreshAllowedReactionEmojis) return;
    try {
      // GramJS RPCs do not observe abort while pending; bound the entire refresh wait.
      turn.reactionEmojis = await withTimeoutSignal(
        signal,
        REACTION_REFRESH_TIMEOUT_MS,
        refreshSignal => deps.refreshAllowedReactionEmojis!(deps.chatId, refreshSignal),
      );
    } catch (err) {
      if (signal.aborted) throw err;
      deps.log.withError(err).withFields({ chatId: deps.chatId }).warn('Failed to refresh Telegram reaction emojis');
      turn.reactionEmojis = deps.getAllowedReactionEmojis?.(deps.chatId) ?? [];
    }
  },
});

import { signal } from 'alien-signals';
import { describe, expect, it, vi } from 'vitest';

import { createMainTurnFeatures } from './main';
import { createPromptFeature } from './prompt';
import { createReactionFeature } from './reaction';
import type { MainTurnFeatureDeps } from './types';
import { createTurnContext } from '../turn-features';
import { createDefaultTurnCapabilities, type TurnState } from '../turn-state';

const createLog = (): MainTurnFeatureDeps['log'] => {
  const logger = {
    withFields: vi.fn(() => logger),
    withError: vi.fn(() => logger),
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  return logger as unknown as MainTurnFeatureDeps['log'];
};

const createDeps = (): MainTurnFeatureDeps => ({
  chatId: 'chat',
  getChatName: async () => 'Test Chat',
  chatConfig: {
    platform: 'telegram',
    identityName: 'Edelweiss',
    primaryModel: {
      apiBaseUrl: '',
      apiKey: '',
      model: 'model',
    },
    primaryApiFormat: 'openai-chat',
    systemFiles: [],
    interruptInFlight: true,
    compaction: {
      maxContextEstTokens: 100_000,
      workingWindowEstTokens: 50_000,
    },
    subagents: {
      enabled: true,
      model: {
        apiBaseUrl: '',
        apiKey: '',
        model: 'model',
      },
      apiFormat: 'openai-chat',
      maxConcurrent: 1,
      maxSteps: 1,
    },
    imageToText: {
      enabled: false,
      compress: false,
      pixelBudget: 75_000,
      maxContextEstTokens: 200_000,
    },
    animationToText: {
      enabled: false,
      maxFrames: 0,
    },
    customEmojiToText: {
      enabled: false,
      maxFrames: 0,
    },
    debounce: {
      initialDelayMs: 100,
      typingExtendMs: 100,
      maxDelayMs: 1000,
      typingExemptUsers: [],
    },
    blockedUserIds: [],
    disabledReactions: ['😁', '🖕🏻', '😇'],
    humanLikeness: {
      trailingPeriod: false,
      denseClausePunctuation: false,
      multipleMarkdownBold: false,
      markdownList: false,
      markdownHeader: false,
      newline: false,
      notErshi: false,
      notQueshi: false,
      notRen: false,
      notDongpo: false,
      reducePersonaWords: {},
    },
    tools: {
      enableAdvancedApi: false,
      recordStaySilentReason: true,
      bash: {
        backgroundThresholdSec: 30,
        compactOutput: false,
      },
      webSearch: {
        tavilyKey: '',
      },
    },
  },
  log: createLog(),
  rc: () => [],
  offline: vi.fn(),
  running: vi.fn(),
  lastProcessedMs: vi.fn(() => 0) as unknown as MainTurnFeatureDeps['lastProcessedMs'],
  cursorMs: () => undefined,
  summary: () => undefined,
  allSkills: new Map(),
  mailbox: {
    enqueue: vi.fn(),
    flush: vi.fn(() => []),
    poll: vi.fn(),
  } as unknown as MainTurnFeatureDeps['mailbox'],
  subagentManager: {
    mainTools: vi.fn(() => []),
    getSubagentStatus: vi.fn(),
    wakeAgent: vi.fn(),
    startSubagent: vi.fn(),
  } as unknown as MainTurnFeatureDeps['subagentManager'],
  loadTRs: vi.fn(async () => []),
  loadTurnResponses: vi.fn(async () => []),
  persistTurnResponse: vi.fn(),
  createCapabilityTools: vi.fn(() => []),
  createSendMessageTurnFlags: vi.fn(() => ({
    wasLengthLimited: false,
    inFocusMode: false,
  })),
  schedulerController: {
    finishTurn: vi.fn(),
    markFailed: vi.fn(),
  },
  getActiveBackgroundTasks: vi.fn(() => []),
  lastTRInterrupted: signal(false),
  focusMode: signal(false),
  nowString: () => '2026-01-01T00:00:00+00:00',
});

describe('createMainTurnFeatures', () => {
  it('reloads scoped memory each turn without changing the static system prefix', async () => {
    const deps = createDeps();
    deps.memory = {
      list: vi.fn()
        .mockReturnValueOnce([{ key: 'user:123:preference', content: 'Prefers tea', updatedAtMs: 123 }])
        .mockReturnValueOnce([]),
      remember: vi.fn(),
      recall: vi.fn(),
      forget: vi.fn(),
    };
    const feature = createPromptFeature(deps);
    const context = () => createTurnContext({
      abortController: new AbortController(),
      capabilities: createDefaultTurnCapabilities('main'),
      reactionEmojis: [], trs: [], rcAtStart: [], entries: [], system: '', tools: [],
    } as unknown as TurnState);
    const first = context();
    await feature.preparePrompt!(first);
    expect(JSON.stringify(first.turn.entries)).toContain('Prefers tea');
    expect(first.turn.system).toContain('`remember`');
    expect(first.turn.system).not.toContain('Prefers tea');
    const second = context();
    await feature.preparePrompt!(second);
    expect(JSON.stringify(second.turn.entries)).not.toContain('Prefers tea');
    expect(JSON.stringify(second.turn.entries)).toContain('<chat-memories>');
    expect(second.turn.system).toBe(first.turn.system);
    expect(deps.memory.list).toHaveBeenCalledTimes(2);
    expect(deps.memory.remember).not.toHaveBeenCalled();
  }, 15000);

  it('keeps the fixed main-turn feature order visible in one place', () => {
    expect(createMainTurnFeatures(createDeps()).map(feature => feature.name)).toEqual([
      'context',
      'interruption',
      'reaction',
      'capability',
      'tools',
      'skill',
      'human-likeness',
      'prompt',
      'logging',
      'mailbox',
      'send-message',
      'persistence',
      'failure',
      'cleanup',
    ]);
  });

  it('bounds Telegram reaction refreshes and falls back to cached emojis on timeout', async () => {
    vi.useFakeTimers();
    try {
      const deps = createDeps();
      deps.refreshAllowedReactionEmojis = vi.fn(() => new Promise<string[]>(() => {}));
      deps.getAllowedReactionEmojis = vi.fn(() => ['👍', '❤️']);
      const feature = createReactionFeature(deps);
      const ctx = createTurnContext({
        abortController: new AbortController(),
        capabilities: createDefaultTurnCapabilities('main'),
        reactionEmojis: [], trs: [], rcAtStart: [], entries: [], system: '', tools: [],
      } as unknown as TurnState);

      const pending = feature.prepareCapabilities!(ctx);
      await vi.advanceTimersByTimeAsync(10_000);
      await pending;

      expect(ctx.turn.reactionEmojis).toEqual(['👍', '❤️']);
      expect(deps.log.warn).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rethrows when the turn signal aborts during reaction refresh', async () => {
    const deps = createDeps();
    const controller = new AbortController();
    deps.refreshAllowedReactionEmojis = vi.fn(() => new Promise<string[]>(() => {}));
    deps.getAllowedReactionEmojis = vi.fn(() => ['👍']);
    const feature = createReactionFeature(deps);
    const ctx = createTurnContext({
      abortController: controller,
      capabilities: createDefaultTurnCapabilities('main'),
      reactionEmojis: [], trs: [], rcAtStart: [], entries: [], system: '', tools: [],
    } as unknown as TurnState);

    const pending = feature.prepareCapabilities!(ctx);
    controller.abort(new Error('turn aborted'));

    await expect(pending).rejects.toThrow('turn aborted');
    expect(deps.getAllowedReactionEmojis).not.toHaveBeenCalled();
  });
});

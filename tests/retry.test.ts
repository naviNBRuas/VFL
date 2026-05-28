import { describe, expect, it, vi } from 'vitest';

import { backoffDelay, retry } from '../src';

describe('retry helpers', () => {
  it('calculates exponential backoff without jitter', () => {
    expect(backoffDelay(0, { initialDelayMs: 100, factor: 2, jitter: false })).toBe(100);
    expect(backoffDelay(1, { initialDelayMs: 100, factor: 2, jitter: false })).toBe(200);
    expect(backoffDelay(2, { initialDelayMs: 100, factor: 2, jitter: false })).toBe(400);
  });

  it('retries until the operation succeeds', async () => {
    vi.useFakeTimers();

    let attempts = 0;
    const contexts: Array<{ attempt: number; delayMs: number }> = [];
    const operation = retry(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new Error(`attempt ${attempts}`);
        }

        return 'done';
      },
      {
        retries: 3,
        initialDelayMs: 100,
        factor: 2,
        jitter: false,
        onRetry: (context) => {
          contexts.push({ attempt: context.attempt, delayMs: context.delayMs });
        }
      }
    );

    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(200);
    await vi.advanceTimersByTimeAsync(0);

    await expect(operation).resolves.toBe('done');
    expect(attempts).toBe(3);
    expect(contexts).toEqual([
      { attempt: 0, delayMs: 100 },
      { attempt: 1, delayMs: 200 }
    ]);
  });
});

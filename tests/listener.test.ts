import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Listener, fromAsyncIterable, fromEventEmitter, fromInterval } from '../src';

describe('VFL listener core', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('emits interval values, keeps history, and stops cleanly', async () => {
    const listener = fromInterval(100, (tick) => tick + 1, { historySize: 3 });
    const values: number[] = [];

    listener.subscribe((value) => {
      values.push(value);
    });

    await listener.start();
    await vi.advanceTimersByTimeAsync(350);

    expect(values).toEqual([1, 2, 3]);
    expect(listener.history).toEqual([1, 2, 3]);
    expect(listener.state).toBe('running');

    await listener.stop('done');
    await vi.advanceTimersByTimeAsync(250);

    expect(values).toEqual([1, 2, 3]);
    expect(listener.state).toBe('stopped');
  });

  it('adapts async iterables', async () => {
    async function* source() {
      yield 'alpha';
      await new Promise((resolve) => setTimeout(resolve, 25));
      yield 'beta';
    }

    const listener = fromAsyncIterable(source());
    const values: string[] = [];

    listener.subscribe((value) => {
      values.push(value);
    });

    await listener.start();
    await vi.advanceTimersByTimeAsync(25);
    await vi.advanceTimersByTimeAsync(0);

    expect(values).toEqual(['alpha', 'beta']);
    await listener.stop();
  });

  it('bridges node event emitters', async () => {
    const emitter = new EventEmitter();
    const listener = fromEventEmitter<string>(emitter, 'message');
    const values: string[] = [];

    listener.subscribe((value) => {
      values.push(value);
    });

    await listener.start();
    emitter.emit('message', 'hello');
    emitter.emit('message', 'world');

    expect(values).toEqual(['hello', 'world']);

    await listener.stop();
    emitter.emit('message', 'ignored');

    expect(values).toEqual(['hello', 'world']);
  });

  it('reports failures without crashing the process', async () => {
    const listener = new Listener<number>(async () => {
      throw new Error('boom');
    });

    const errors: unknown[] = [];
    listener.on('error', (error) => {
      errors.push(error);
    });

    await listener.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(Error);
    expect(listener.state).toBe('stopped');
    expect(listener.lastError).toBeInstanceOf(Error);
  });
});

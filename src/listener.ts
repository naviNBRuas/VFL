export type MaybePromise<T> = T | Promise<T>;

export type EventMapShape = Record<PropertyKey, unknown[]>;
export type ListenerState = 'idle' | 'running' | 'stopping' | 'stopped';
export type ListenerCleanup = void | (() => MaybePromise<void>);
export type BaseListenerEvents<T> = {
  start: [startedAt: Date];
  data: [value: T, index: number];
  error: [error: unknown];
  stop: [reason?: string];
};
export type ListenerEvents<T, TExtra extends EventMapShape = {}> = BaseListenerEvents<T> & TExtra;
export type ListenerEmit<TEvents extends EventMapShape> = <K extends keyof TEvents>(
  event: K,
  ...args: TEvents[K]
) => void;
export type ListenerTask<T, TExtra extends EventMapShape = {}> = (
  emit: ListenerEmit<ListenerEvents<T, TExtra>>,
  signal: AbortSignal
) => MaybePromise<ListenerCleanup>;

export interface ListenerOptions {
  name?: string;
  historySize?: number;
}

type ListenerHandler<Args extends unknown[]> = (...args: Args) => void;
type ListenerCleanupFn = () => MaybePromise<void>;

function normalizeReason(reason: unknown): string {
  if (typeof reason === 'string') {
    return reason;
  }

  if (reason instanceof Error) {
    return reason.message;
  }

  if (reason === undefined || reason === null) {
    return 'stopped';
  }

  return String(reason);
}

async function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return;
  }

  await new Promise<void>((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

export class Listener<T, TExtra extends EventMapShape = {}> {
  private readonly handlers = new Map<keyof ListenerEvents<T, TExtra>, Set<ListenerHandler<any>>>();
  private readonly historyBuffer: T[] = [];
  private readonly historyLimit: number;
  private controller: AbortController | undefined;
  private runPromise: Promise<void> | undefined;
  private finished = true;
  private index = 0;
  private stateValue: ListenerState = 'idle';

  public readonly name?: string;
  public startedAt: Date | undefined;
  public stoppedAt: Date | undefined;
  public lastError: unknown;

  constructor(
    private readonly task: ListenerTask<T, TExtra>,
    options: ListenerOptions = {}
  ) {
    this.name = options.name;
    this.historyLimit = Math.max(0, options.historySize ?? 50);
  }

  get state(): ListenerState {
    return this.stateValue;
  }

  get running(): boolean {
    return this.stateValue === 'running';
  }

  get history(): readonly T[] {
    return [...this.historyBuffer];
  }

  on<E extends keyof ListenerEvents<T, TExtra>>(
    event: E,
    handler: ListenerHandler<ListenerEvents<T, TExtra>[E]>
  ): () => void {
    const bucket = this.handlers.get(event) ?? new Set<ListenerHandler<any>>();
    bucket.add(handler);
    this.handlers.set(event, bucket);

    return () => this.off(event, handler);
  }

  once<E extends keyof ListenerEvents<T, TExtra>>(
    event: E,
    handler: ListenerHandler<ListenerEvents<T, TExtra>[E]>
  ): () => void {
    const wrapped: ListenerHandler<ListenerEvents<T, TExtra>[E]> = ((...args: ListenerEvents<T, TExtra>[E]) => {
      this.off(event, wrapped);
      handler(...args);
    }) as ListenerHandler<ListenerEvents<T, TExtra>[E]>;

    return this.on(event, wrapped);
  }

  off<E extends keyof ListenerEvents<T, TExtra>>(
    event: E,
    handler: ListenerHandler<ListenerEvents<T, TExtra>[E]>
  ): void {
    const bucket = this.handlers.get(event);
    if (!bucket) {
      return;
    }

    bucket.delete(handler as ListenerHandler<any>);

    if (bucket.size === 0) {
      this.handlers.delete(event);
    }
  }

  async start(): Promise<this> {
    if (this.running) {
      return this;
    }

    this.controller = new AbortController();
    this.finished = false;
    this.stateValue = 'running';
    this.startedAt = new Date();
    this.stoppedAt = undefined;
    this.lastError = undefined;
    this.index = 0;
    this.historyBuffer.length = 0;
    this.emitAny('start', this.startedAt);

    const signal = this.controller.signal;
    let taskResult: MaybePromise<ListenerCleanup>;

    try {
      const emit = ((event: keyof ListenerEvents<T, TExtra>, ...args: unknown[]) => {
        this.dispatch(event, ...args);
      }) as ListenerEmit<ListenerEvents<T, TExtra>>;

      taskResult = this.task(emit, signal);
    } catch (error) {
      this.lastError = error;
      this.emitAny('error', error);
      this.finish(normalizeReason(error));
      return this;
    }

    this.runPromise = (async () => {
      let taskCleanup: ListenerCleanupFn | undefined;

      try {
        const maybeCleanup = await taskResult;
        taskCleanup = typeof maybeCleanup === 'function' ? maybeCleanup : undefined;
      } catch (error) {
        this.lastError = error;
        this.emitAny('error', error);
      }

      if (taskCleanup) {
        await waitForAbort(signal);

        try {
          await taskCleanup();
        } catch (error) {
          this.lastError = error;
          this.emitAny('error', error);
        }
      }

      this.finish(normalizeReason(signal.reason));
    })();

    return this;
  }

  async stop(reason = 'stopped'): Promise<void> {
    if (this.stateValue === 'stopped' || this.stateValue === 'idle') {
      return;
    }

    this.stateValue = 'stopping';
    this.controller?.abort(reason);

    try {
      await this.runPromise;
    } finally {
      this.finish(reason);
    }
  }

  subscribe(handler: (value: T, index: number) => void): () => void {
    return this.on('data', handler);
  }

  private recordValue(value: T): void {
    if (!this.running) {
      return;
    }

    if (this.historyLimit > 0) {
      this.historyBuffer.push(value);
      if (this.historyBuffer.length > this.historyLimit) {
        this.historyBuffer.splice(0, this.historyBuffer.length - this.historyLimit);
      }
    }

    const currentIndex = this.index;
    this.index += 1;
    this.emitAny('data', value, currentIndex);
  }

  private finish(reason?: string): void {
    if (this.finished) {
      return;
    }

    this.finished = true;
    this.stateValue = 'stopped';
    this.stoppedAt = new Date();
    this.emitAny('stop', reason);
  }

  private dispatch(
    event: keyof ListenerEvents<T, TExtra>,
    ...args: unknown[]
  ): void {
    if (event === 'data') {
      this.recordValue(args[0] as T);
      return;
    }

    this.emitAny(event, ...(args as unknown[]));
  }

  private emitAny(event: keyof ListenerEvents<T, TExtra>, ...args: unknown[]): void {
    const bucket = this.handlers.get(event);
    if (!bucket) {
      return;
    }

    for (const handler of bucket) {
      handler(...(args as never[]));
    }
  }
}

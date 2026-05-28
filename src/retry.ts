export interface RetryOptions {
  retries?: number;
  initialDelayMs?: number;
  factor?: number;
  maxDelayMs?: number;
  jitter?: boolean;
  signal?: AbortSignal;
  shouldRetry?: (error: unknown, attempt: number) => boolean;
  onRetry?: (context: RetryContext) => void;
}

export interface RetryContext {
  attempt: number;
  delayMs: number;
  error: unknown;
}

export function backoffDelay(attempt: number, options: RetryOptions = {}): number {
  const initialDelayMs = Math.max(0, options.initialDelayMs ?? 250);
  const factor = Math.max(1, options.factor ?? 2);
  const maxDelayMs = Math.max(initialDelayMs, options.maxDelayMs ?? 30_000);
  const jitter = options.jitter ?? true;

  const raw = Math.min(maxDelayMs, initialDelayMs * Math.pow(factor, attempt));
  if (!jitter) {
    return raw;
  }

  const lowerBound = raw * 0.5;
  return Math.round(lowerBound + Math.random() * lowerBound);
}

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }

  return new Error('Operation aborted');
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    const onAbort = () => {
      cleanup();
      reject(createAbortError(signal));
    };

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    if (signal?.aborted) {
      cleanup();
      reject(createAbortError(signal));
      return;
    }

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function retry<T>(
  operation: (attempt: number) => Promise<T> | T,
  options: RetryOptions = {}
): Promise<T> {
  const retries = Math.max(0, options.retries ?? 3);
  const shouldRetry = options.shouldRetry ?? (() => true);

  let attempt = 0;
  for (;;) {
    if (options.signal?.aborted) {
      throw createAbortError(options.signal);
    }

    try {
      return await operation(attempt);
    } catch (error) {
      if (attempt >= retries || !shouldRetry(error, attempt)) {
        throw error;
      }

      const delayMs = backoffDelay(attempt, options);
      options.onRetry?.({ attempt, delayMs, error });
      attempt += 1;
      await wait(delayMs, options.signal);
    }
  }
}

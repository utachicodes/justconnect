export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
  jitter?: number;
}

/** Exponential backoff with optional jitter. `reset()` after a healthy stream. */
export function createBackoff(options: BackoffOptions = {}) {
  const baseMs = options.baseMs ?? 1000;
  const maxMs = options.maxMs ?? 30_000;
  const jitter = options.jitter ?? 0.2;
  let attempt = 0;

  return {
    get attempt() {
      return attempt;
    },
    next(): number {
      attempt = Math.min(attempt + 1, 20);
      const raw = Math.min(baseMs * 2 ** (attempt - 1), maxMs);
      return Math.round(raw * (1 - jitter + Math.random() * jitter * 2));
    },
    reset(): void {
      attempt = 0;
    },
  };
}

export const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new Error("aborted"));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });

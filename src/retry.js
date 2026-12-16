export function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function getRetryAfterMs(error) {
  const retryAfter = error?.response?.headers?.get?.("retry-after");
  if (retryAfter && /^\d+(\.\d+)?$/.test(retryAfter)) {
    return Math.ceil(Number(retryAfter) * 1000);
  }
  return undefined;
}

export async function withRetry(
  operation,
  {
    attempts = 5,
    baseDelayMs = 500,
    maxDelayMs = 15_000,
    shouldRetry = () => true,
    getAttempts = () => undefined,
    onRetry = () => {},
  } = {},
) {
  let lastError;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      const allowedAttempts = getAttempts(error) ?? attempts;
      if (attempt >= allowedAttempts || !shouldRetry(error)) {
        throw error;
      }
      const exponential = Math.min(
        maxDelayMs,
        baseDelayMs * 2 ** (attempt - 1),
      );
      const jitter = Math.floor(Math.random() * Math.max(50, exponential * 0.2));
      const delay = getRetryAfterMs(error) ?? exponential + jitter;
      onRetry({ attempt, delay, error });
      await sleep(delay);
    }
  }
  throw lastError;
}

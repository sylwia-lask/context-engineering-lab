import type { FailureKind } from './types';

/**
 * A request that was refused before anything was sent (request cap, token or cost limit,
 * cancellation). It is not a model request: nothing is recorded as one and no usage exists.
 */
export class RequestNotSent extends Error {
  constructor(
    message: string,
    readonly failureKind: Extract<FailureKind, 'cancelled' | 'budget'>,
  ) {
    super(message);
  }
}

/** A request that was sent and then aborted by the client: cancellation or timeout. */
export class RequestAborted extends Error {
  constructor(
    message: string,
    readonly failureKind: Extract<FailureKind, 'cancelled' | 'timeout'>,
  ) {
    super(message);
  }
}

/** The failure kind an error carries, if it carries one. */
export function failureKindOf(error: unknown): FailureKind | undefined {
  const kind = (error as { failureKind?: unknown } | null)?.failureKind;
  return typeof kind === 'string' ? (kind as FailureKind) : undefined;
}

/**
 * Sorts a provider or network error message into an infrastructure failure kind.
 * Only a message is available, so this is deliberately simple: anything unrecognised is "api-error".
 */
export function classifyApiError(message: string): FailureKind {
  if (/\b429\b|RESOURCE_EXHAUSTED|rate.?limit|quota|too many requests/i.test(message)) {
    return 'rate-limit';
  }
  if (/timed? ?out|timeout|deadline exceeded|\b504\b/i.test(message)) {
    return 'timeout';
  }
  if (
    /failed to fetch|network ?(?:error|down|unreachable|request failed)|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|offline|load failed/i.test(
      message,
    )
  ) {
    return 'network';
  }
  return 'api-error';
}

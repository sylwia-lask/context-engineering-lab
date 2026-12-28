/** Google API keys start with "AIza" followed by 35 URL-safe characters. */
const GOOGLE_API_KEY = /AIza[0-9A-Za-z_-]{30,}/g;
const REDACTED = '[REDACTED_API_KEY]';
const MAX_SIGNATURE_CHARS = 24;

function redactText(text: string, secrets: readonly string[]): string {
  let result = text.replace(GOOGLE_API_KEY, REDACTED);
  for (const secret of secrets) {
    if (secret.length >= 8) {
      result = result.split(secret).join(REDACTED);
    }
  }
  return result;
}

function walk(value: unknown, secrets: readonly string[], key?: string): unknown {
  if (typeof value === 'string') {
    // Thought signatures are long opaque blobs. They stay in the real history, but the inspector shortens them.
    if (key === 'thoughtSignature' && value.length > MAX_SIGNATURE_CHARS) {
      return `${value.slice(0, MAX_SIGNATURE_CHARS)}… (${value.length} chars)`;
    }
    return redactText(value, secrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => walk(item, secrets));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, secrets, k)]));
  }
  return value;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

/**
 * Produces a JSON-safe, deeply frozen copy of `value` for the inspector.
 * API keys (the given secrets, plus anything shaped like a Google key) are redacted.
 */
export function sanitizeSnapshot<T>(value: T, secrets: readonly string[] = []): T {
  const json = value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  return deepFreeze(walk(json, secrets)) as T;
}

/** Redacts API keys from a plain string such as an error message. */
export function sanitizeText(text: string, secrets: readonly string[] = []): string {
  return redactText(text, secrets);
}

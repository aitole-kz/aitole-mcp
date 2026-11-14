// Configuration: API key and base URL from the environment, validated up front.

export const DEFAULT_BASE_URL = 'https://api.aitole.kz';

// Aitole keys are `sk_test_` or `sk_live_` followed by base64url characters.
const KEY_RE = /^sk_(test|live)_[A-Za-z0-9_-]{8,}$/;

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Validates the key format and returns its mode. Never puts the key itself
 * into the error message.
 * @param {string | undefined} apiKey
 * @returns {'test' | 'live'}
 */
export function validateApiKey(apiKey) {
  if (apiKey === undefined || apiKey.trim() === '') {
    throw new ConfigError(
      'AITOLE_API_KEY is not set. Create a key in the Aitole dashboard and pass it via the AITOLE_API_KEY ' +
        'environment variable (start with a sandbox key sk_test_...).',
    );
  }
  const m = KEY_RE.exec(apiKey);
  if (!m) {
    throw new ConfigError(
      'AITOLE_API_KEY does not look like an Aitole key: expected "sk_test_..." or "sk_live_..." ' +
        'followed by letters, digits, "-" or "_". Copy the whole key from the dashboard, without quotes or spaces.',
    );
  }
  return /** @type {'test' | 'live'} */ (m[1]);
}

/**
 * The key is sent to this URL, so only HTTPS is accepted, except for local
 * development hosts.
 * @param {string | undefined} raw
 */
export function validateBaseUrl(raw) {
  const value = raw === undefined || raw.trim() === '' ? DEFAULT_BASE_URL : raw.trim();
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`AITOLE_BASE_URL is not a valid URL: ${value}`);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new ConfigError('AITOLE_BASE_URL must use https:// (plain http is allowed only for localhost).');
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

/**
 * @param {Record<string, string | undefined>} env
 */
export function loadConfig(env) {
  const apiKey = env.AITOLE_API_KEY?.trim();
  const mode = validateApiKey(apiKey);
  const baseUrl = validateBaseUrl(env.AITOLE_BASE_URL);
  return { apiKey: /** @type {string} */ (apiKey), mode, baseUrl };
}

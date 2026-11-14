import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigError, DEFAULT_BASE_URL, loadConfig, validateApiKey, validateBaseUrl } from '../src/config.js';
import { TEST_KEY, LIVE_KEY } from './helpers.js';

test('accepts sk_test_ and sk_live_ keys and returns the mode', () => {
  assert.equal(validateApiKey(TEST_KEY), 'test');
  assert.equal(validateApiKey(LIVE_KEY), 'live');
});

test('rejects a missing key with a clear message', () => {
  assert.throws(() => validateApiKey(undefined), (e) => e instanceof ConfigError && /AITOLE_API_KEY is not set/.test(e.message));
  assert.throws(() => validateApiKey('  '), ConfigError);
});

test('rejects malformed keys without echoing them', () => {
  const bad = [
    'sk_prod_AbCdEf0123456789',
    'pk_test_AbCdEf0123456789',
    'sk_test_…',
    'sk_test_short',
    'sk_test_AbCd Ef0123456789',
    '"sk_test_AbCdEf0123456789"',
    'sk_test_AbCdEf01234567+/=',
  ];
  for (const key of bad) {
    assert.throws(
      () => validateApiKey(key),
      (e) => e instanceof ConfigError && !e.message.includes(key) && /does not look like an Aitole key/.test(e.message),
      key,
    );
  }
});

test('base URL: default, trailing slash, https only except localhost', () => {
  assert.equal(validateBaseUrl(undefined), DEFAULT_BASE_URL);
  assert.equal(validateBaseUrl(''), DEFAULT_BASE_URL);
  assert.equal(validateBaseUrl('https://api.example.test/'), 'https://api.example.test');
  assert.equal(validateBaseUrl('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
  assert.equal(validateBaseUrl('http://localhost:3000/'), 'http://localhost:3000');
  assert.throws(() => validateBaseUrl('http://api.example.test'), ConfigError);
  assert.throws(() => validateBaseUrl('not a url'), ConfigError);
});

test('loadConfig trims the key and resolves everything', () => {
  const cfg = loadConfig({ AITOLE_API_KEY: ` ${LIVE_KEY}\n` });
  assert.deepEqual(cfg, { apiKey: LIVE_KEY, mode: 'live', baseUrl: DEFAULT_BASE_URL });
});

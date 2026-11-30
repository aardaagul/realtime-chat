import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { hashPassword, tokens, verifyPassword } from '../src/auth.js';
import { content, messageId, parse, rateLimiter } from '../src/validation.js';

test('Argon2id salts each password and verifies the correct password', async () => {
  const first = await hashPassword('SohbetTest2026');
  const second = await hashPassword('SohbetTest2026');
  assert.notEqual(first, second);
  assert.equal(await verifyPassword('SohbetTest2026', first), true);
  assert.equal(await verifyPassword('yanlis', first), false);
  assert.equal(await verifyPassword('yanlis'), false);
});

test('JWT rejects modification, invalid format and expiration', () => {
  const jwt = tokens('unit-test-only-secret-do-not-use-in-app');
  const sub = randomUUID();
  const jti = randomUUID();
  const value = jwt.issue(sub, jti, 100);
  assert.equal(jwt.read(value, 99000).sub, sub);
  assert.throws(() => jwt.read(value, 100000), { status: 401 });
  assert.throws(() => jwt.read(value + 'x', 99000), { status: 401 });
  assert.throws(() => jwt.read('bad', 99000), { status: 401 });
});

test('text and cursor schemas reject invalid values without altering markup', () => {
  assert.equal(parse(content, '  <b>metin</b> '), '<b>metin</b>');
  for (const value of ['', '  ', 'a'.repeat(2001), null]) assert.throws(() => parse(content, value), { status: 422 });
  for (const value of ['bad', '0', '9999999999999999999']) assert.throws(() => parse(messageId, value), { status: 422 });
});

test('rate limit is per identity and resets after the window', () => {
  const rate = rateLimiter(2, 10000);
  try {
    rate.take('alice', 0);
    rate.take('alice', 1);
    assert.throws(() => rate.take('alice', 2), { status: 429 });
    rate.take('bob', 2);
    rate.take('alice', 10000);
  } finally {
    rate.close();
  }
});

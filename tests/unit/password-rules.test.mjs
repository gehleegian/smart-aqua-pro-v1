import assert from 'node:assert/strict';
import test from 'node:test';
import { MIN_PASSWORD_LENGTH, newPasswordError, passwordRuleError } from '../../src/utils/passwordRules.ts';

test('new passwords need 8+ characters, a letter and a number', () => {
  assert.equal(MIN_PASSWORD_LENGTH, 8);
  assert.match(passwordRuleError('abc123'), /at least 8/);
  assert.match(passwordRuleError('12345678'), /letter/);
  assert.match(passwordRuleError('abcdefgh'), /number/);
  assert.equal(passwordRuleError('abcdefg1'), null);
  assert.equal(passwordRuleError('Ünïcode 9 pass'), null);
});

test('newPasswordError checks both fields and that they match before the rules', () => {
  assert.match(newPasswordError('', ''), /both/);
  assert.match(newPasswordError('abcdefg1', 'abcdefg2'), /do not match/);
  assert.match(newPasswordError('short1', 'short1'), /at least 8/);
  assert.equal(newPasswordError('abcdefg1', 'abcdefg1'), null);
});

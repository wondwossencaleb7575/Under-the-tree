import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanText, codePoints, validateGiftInput, validateTreeInput } from '../../src/validation/fields.js';

const TZ = new Set(['Africa/Addis_Ababa', 'UTC']);
const goodTree = { display_name: 'Hana', greeting: '', theme: 'classic', background: 'forest', timezone: 'Africa/Addis_Ababa' };
const goodGift = { message: 'Merry Christmas!', sender_mode: 'anonymous', category: 'wish', shape: 'square', wrapping_color: 'red', ribbon: 'satin', pattern: 'dots', idempotency_key: '3b241101-e2bb-4255-8caf-4136c566a962' };

test('cleanText: trims, NFC-normalises, strips bidi overrides and control characters', () => {
  assert.deepEqual(cleanText('  e\u0301 ', { max: 10 }), { value: '\u00e9' });
  assert.deepEqual(cleanText('a\u202Eb\u0007c', { max: 10 }), { value: 'ab c' }); // control chars become spaces on one-line fields
  assert.deepEqual(cleanText('a\r\n\r\n\r\n\r\nb', { max: 10, multiline: true }), { value: 'a\n\nb' });
  assert.deepEqual(cleanText('line1\nline2', { max: 20 }), { value: 'line1 line2' });
});

test('cleanText: counts characters (code points), keeps emoji joiners', () => {
  assert.equal(codePoints('🎄🎁'), 2);
  assert.deepEqual(cleanText('🎄'.repeat(10), { max: 10 }), { value: '🎄'.repeat(10) });
  assert.deepEqual(cleanText('🎄'.repeat(11), { max: 10 }), { error: 'too_long' });
  assert.deepEqual(cleanText('👨\u200D👩\u200D👧', { max: 10 }), { value: '👨\u200D👩\u200D👧' });
});

test('cleanText: rejects non-strings and lone surrogates', () => {
  assert.deepEqual(cleanText(['a'], { max: 10 }), { error: 'invalid' });
  assert.deepEqual(cleanText({ a: 1 }, { max: 10 }), { error: 'invalid' });
  assert.deepEqual(cleanText('\uD800', { max: 10 }), { error: 'invalid' });
});

test('tree: valid input passes, defaults fill optional decorations', () => {
  const v = validateTreeInput(goodTree, { timezones: TZ });
  assert.equal(v.ok, true);
  assert.equal(v.values.lights, 'warm');
  assert.equal(v.values.greeting, null);
});

test('tree: name required and limited to 40 characters', () => {
  assert.ok(validateTreeInput({ ...goodTree, display_name: '   ' }, { timezones: TZ }).errors.display_name);
  assert.ok(validateTreeInput({ ...goodTree, display_name: 'x'.repeat(41) }, { timezones: TZ }).errors.display_name);
  assert.equal(validateTreeInput({ ...goodTree, display_name: 'x'.repeat(40) }, { timezones: TZ }).ok, true);
});

test('tree: unknown enum values and timezones are refused', () => {
  assert.ok(validateTreeInput({ ...goodTree, theme: 'gold' }, { timezones: TZ }).errors.theme);
  assert.ok(validateTreeInput({ ...goodTree, lights: 'disco' }, { timezones: TZ }).errors.lights);
  assert.ok(validateTreeInput({ ...goodTree, timezone: 'XXX-20' }, { timezones: TZ }).errors.timezone);
  assert.ok(validateTreeInput({ ...goodTree, timezone: ['UTC'] }, { timezones: TZ }).errors.timezone);
});

test('tree: mass assignment is impossible (only known fields are copied)', () => {
  const v = validateTreeInput({ ...goodTree, owner_key_hash: 'x', slug: 'aaaaaaaaaaaa', reveal_at: '2020-01-01', status: 'active', id: '1' }, { timezones: TZ });
  assert.equal(v.ok, true);
  assert.deepEqual(Object.keys(v.values).sort(), ['background', 'display_name', 'gift_decor', 'greeting', 'lights', 'ornaments', 'snow', 'theme', 'timezone', 'topper']);
});

test('gift: anonymous discards any name that was sent', () => {
  const v = validateGiftInput({ ...goodGift, sender_name: 'Secret Person' });
  assert.equal(v.ok, true);
  assert.equal(v.values.is_anonymous, true);
  assert.equal(v.values.sender_name, null);
});

test('gift: anonymity cannot be forced by extra fields', () => {
  const v = validateGiftInput({ ...goodGift, sender_mode: 'signed', sender_name: 'Abel', is_anonymous: 'true' });
  assert.equal(v.values.is_anonymous, false);
  const w = validateGiftInput({ ...goodGift, sender_mode: undefined, is_anonymous: 'true' });
  assert.equal(w.ok, false);
  assert.ok(w.errors.sender_mode);
});

test('gift: signed requires a name', () => {
  assert.ok(validateGiftInput({ ...goodGift, sender_mode: 'signed', sender_name: ' ' }).errors.sender_name);
  assert.equal(validateGiftInput({ ...goodGift, sender_mode: 'signed', sender_name: 'Abel' }).values.sender_name, 'Abel');
});

test('gift: message 1..1000 characters', () => {
  assert.ok(validateGiftInput({ ...goodGift, message: '' }).errors.message);
  assert.equal(validateGiftInput({ ...goodGift, message: 'a'.repeat(1000) }).ok, true);
  assert.ok(validateGiftInput({ ...goodGift, message: 'a'.repeat(1001) }).errors.message);
  assert.equal(validateGiftInput({ ...goodGift, message: '🎁'.repeat(1000) }).ok, true);
});

test('gift: HTML is kept as plain text (escaped on output, never interpreted)', () => {
  const v = validateGiftInput({ ...goodGift, message: '<script>alert(1)</script>' });
  assert.equal(v.values.message, '<script>alert(1)</script>');
});

test('gift: enums and idempotency key are strict', () => {
  assert.ok(validateGiftInput({ ...goodGift, wrapping_color: 'black' }).errors.wrapping_color);
  assert.ok(validateGiftInput({ ...goodGift, shape: 'heart' }).errors.shape);
  assert.ok(validateGiftInput({ ...goodGift, category: 'secret' }).errors.category);
  assert.ok(validateGiftInput({ ...goodGift, idempotency_key: 'not-a-uuid' }).errors.form);
  assert.equal(validateGiftInput({ ...goodGift, pattern: undefined }).values.pattern, 'none');
});

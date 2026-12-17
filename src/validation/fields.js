// Server-side validation. Every field is re-checked here whatever the browser
// did. Only known fields are copied into the result (no mass assignment).
import {
  BACKGROUNDS, CATEGORIES, COLORS, GIFT_DECOR, LIGHTS, LIMITS, ORNAMENTS, PATTERNS, RIBBONS, SHAPES, SNOW, THEMES, TOPPERS, values,
} from '../domain/options.js';

// Invisible direction overrides can disguise text; zero-width joiner (U+200D)
// is kept because emoji sequences need it.
const BIDI = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;
const CONTROL_SINGLE = /[\u0000-\u001F\u007F-\u009F]/g;
const CONTROL_MULTI = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Length as people count it: Unicode code points. @param {string} s */
export const codePoints = (s) => [...s].length;

/**
 * @param {unknown} input
 * @param {{ max: number, multiline?: boolean }} opts
 * @returns {{ value: string } | { error: 'invalid'|'too_long' }}
 */
export function cleanText(input, { max, multiline = false }) {
  if (typeof input !== 'string') return { error: 'invalid' };
  if (input.length > max * 8) return { error: 'too_long' }; // cheap guard before work
  if (!input.isWellFormed()) return { error: 'invalid' };
  let s = input.normalize('NFC').replace(BIDI, '');
  if (multiline) {
    s = s.replace(/\r\n?/g, '\n').replace(CONTROL_MULTI, '').replace(/\t/g, ' ');
    s = s.split('\n').map((line) => line.replace(/ +$/, '')).join('\n').replace(/\n{3,}/g, '\n\n');
  } else {
    s = s.replace(CONTROL_SINGLE, ' ').replace(/\s+/g, ' ');
  }
  s = s.trim();
  if (codePoints(s) > max) return { error: 'too_long' };
  return { value: s };
}

/**
 * Reads one field that must be a single string (arrays and objects are rejected).
 * @param {Record<string, unknown>} body @param {string} name
 */
function single(body, name) {
  const v = body?.[name];
  if (v === undefined || v === null) return undefined;
  return typeof v === 'string' ? v : /** @type {unknown} */ (Symbol.for('invalid'));
}

/**
 * @param {Record<string, unknown>} body @param {string} name @param {readonly {value: string}[]} list
 * @param {Record<string, string>} errors @param {string} [fallback]
 */
function enumField(body, name, list, errors, fallback) {
  const v = single(body, name);
  if (v === undefined || v === '') {
    if (fallback !== undefined) return fallback;
    errors[name] = 'Please choose an option.';
    return undefined;
  }
  if (typeof v !== 'string' || !values(list).includes(v)) {
    errors[name] = 'Please choose one of the options shown.';
    return undefined;
  }
  return v;
}

/**
 * @param {Record<string, unknown>} body
 * @param {{ timezones: Set<string> }} ctx
 */
export function validateTreeInput(body, ctx) {
  /** @type {Record<string, string>} */
  const errors = {};
  const out = /** @type {Record<string, string|null>} */ ({});

  const name = cleanText(single(body, 'display_name') ?? '', { max: LIMITS.displayName });
  if ('error' in name) errors.display_name = name.error === 'too_long' ? `Keep your name under ${LIMITS.displayName} characters.` : 'Please enter your name as text.';
  else if (!name.value) errors.display_name = 'Please tell people whose tree this is.';
  else out.display_name = name.value;

  const greeting = cleanText(single(body, 'greeting') ?? '', { max: LIMITS.greeting });
  if ('error' in greeting) errors.greeting = greeting.error === 'too_long' ? `Keep your greeting under ${LIMITS.greeting} characters.` : 'Please enter your greeting as text.';
  else out.greeting = greeting.value || null;

  out.theme = enumField(body, 'theme', THEMES, errors) ?? null;
  out.background = enumField(body, 'background', BACKGROUNDS, errors) ?? null;
  out.lights = enumField(body, 'lights', LIGHTS, errors, 'warm') ?? null;
  out.ornaments = enumField(body, 'ornaments', ORNAMENTS, errors, 'classic') ?? null;
  out.topper = enumField(body, 'topper', TOPPERS, errors, 'star') ?? null;
  out.snow = enumField(body, 'snow', SNOW, errors, 'gentle') ?? null;
  out.gift_decor = enumField(body, 'gift_decor', GIFT_DECOR, errors, 'ribbons') ?? null;

  const tz = single(body, 'timezone');
  if (typeof tz !== 'string' || !ctx.timezones.has(tz)) errors.timezone = 'Please choose your timezone from the list.';
  else out.timezone = tz;

  return { values: out, errors, ok: Object.keys(errors).length === 0 };
}

/** @param {Record<string, unknown>} body */
export function validateGiftInput(body) {
  /** @type {Record<string, string>} */
  const errors = {};
  const out = /** @type {Record<string, any>} */ ({});

  const msg = cleanText(single(body, 'message') ?? '', { max: LIMITS.message, multiline: true });
  if ('error' in msg) errors.message = msg.error === 'too_long' ? `Your message can be up to ${LIMITS.message} characters.` : 'Please write your message as text.';
  else if (!msg.value) errors.message = 'Please write a message to put inside your gift.';
  else out.message = msg.value;

  // Anonymity is decided by this one field. Anything else the client sends
  // (is_anonymous, sender ids...) is ignored. A name sent with "anonymous"
  // is thrown away here and never stored.
  const mode = single(body, 'sender_mode');
  if (mode === 'anonymous') {
    out.is_anonymous = true;
    out.sender_name = null;
  } else if (mode === 'signed') {
    out.is_anonymous = false;
    const sn = cleanText(single(body, 'sender_name') ?? '', { max: LIMITS.senderName });
    if ('error' in sn) errors.sender_name = sn.error === 'too_long' ? `Keep your name under ${LIMITS.senderName} characters.` : 'Please enter your name as text.';
    else if (!sn.value) errors.sender_name = 'Add your name to sign the gift, or choose "Send anonymously".';
    else out.sender_name = sn.value;
  } else {
    errors.sender_mode = 'Choose whether to sign your gift or send it anonymously.';
  }

  out.category = enumField(body, 'category', CATEGORIES, errors);
  out.shape = enumField(body, 'shape', SHAPES, errors);
  out.wrapping_color = enumField(body, 'wrapping_color', COLORS, errors);
  out.ribbon = enumField(body, 'ribbon', RIBBONS, errors);
  out.pattern = enumField(body, 'pattern', PATTERNS, errors, 'none');

  const key = single(body, 'idempotency_key');
  if (typeof key !== 'string' || !UUID_V4.test(key)) errors.form = 'This form is out of date. Please reload the page and try again.';
  else out.idempotency_key = key;

  return { values: out, errors, ok: Object.keys(errors).length === 0 };
}

/** Normalised text used only for duplicate detection (never stored). @param {string} message */
export function dedupText(message) {
  return message.toLowerCase().replace(/\s+/g, ' ').trim();
}

// Source checks: patterns that would weaken XSS, SQL-injection or CSP
// protections fail the build, and the option lists must match the database.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as options from '../../src/domain/options.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
function files(dir, ext) {
  const out = [];
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = path.join(dir, name);
    if (statSync(path.join(ROOT, rel)).isDirectory()) out.push(...files(rel, ext));
    else if (rel.endsWith(ext)) out.push(rel);
  }
  return out;
}
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

test('templates: unescaped output (<%-) is only used for includes and server-built SVG', () => {
  for (const f of files('src/views', '.ejs')) {
    for (const m of read(f).matchAll(/<%-\s*([^%]*)%>/g)) {
      assert.match(m[1].trim(), /^(include\(|svg\.(tree|scene|gift|giftDefs)\()/, `${f}: unescaped output "${m[1].trim().slice(0, 60)}"`);
    }
  }
});

test('templates: no inline styles or inline scripts (the CSP forbids them)', () => {
  for (const f of files('src/views', '.ejs')) {
    const src = read(f);
    assert.doesNotMatch(src, /\sstyle=/, `${f} has a style attribute`);
    assert.doesNotMatch(src, /<script(?![^>]*\bsrc=)[^>]*>/, `${f} has an inline <script>`);
    assert.doesNotMatch(src, /\son[a-z]+=/, `${f} has an inline event handler`);
  }
});

test('browser code never builds HTML from strings or evaluates code', () => {
  for (const f of [...files('public/js', '.js'), ...files('src', '.js')]) {
    const src = read(f);
    assert.doesNotMatch(src, /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write|\beval\(|new Function\(/, f);
  }
});

test('SQL: queries are parameterised (no interpolation except fixed column lists)', () => {
  for (const f of files('src', '.js')) {
    const src = read(f);
    for (const m of src.matchAll(/\.query\(\s*`([^`]*)`/g)) {
      const interps = [...m[1].matchAll(/\$\{([^}]*)\}/g)].map((x) => x[1]);
      for (const i of interps) assert.equal(i, 'PUBLIC_TREE_COLUMNS', `${f}: interpolated SQL \${${i}}`);
    }
  }
});

test('the option lists match the database CHECK constraints exactly', () => {
  const sql = read('db/migrations/0001_init.sql');
  const pairs = {
    theme: options.THEMES, background: options.BACKGROUNDS, lights: options.LIGHTS, ornaments: options.ORNAMENTS,
    topper: options.TOPPERS, snow: options.SNOW, gift_decor: options.GIFT_DECOR, category: options.CATEGORIES,
    shape: options.SHAPES, wrapping_color: options.COLORS, ribbon: options.RIBBONS, pattern: options.PATTERNS,
  };
  for (const [col, list] of Object.entries(pairs)) {
    const m = new RegExp(`CHECK \\(${col} IN \\(([^)]*)\\)\\)`).exec(sql);
    assert.ok(m, `no CHECK for ${col}`);
    const db = m[1].split(',').map((s) => s.trim().replaceAll("'", '')).sort();
    assert.deepEqual(db, options.values(list).slice().sort(), col);
  }
});

test('no secrets are committed: .env is ignored and the example has no values', () => {
  assert.match(read('.gitignore'), /^\.env$/m);
  for (const line of read('.env.example').split('\n')) {
    const m = /^(OWNER_KEY_PEPPER|APP_HMAC_KEY|IP_HASH_KEY|MESSAGE_KEYS)=(.*)$/.exec(line);
    if (m) assert.equal(m[2], '', `${m[1]} must be empty in .env.example`);
  }
});

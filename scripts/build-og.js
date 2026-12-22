// Renders the social preview images and the home-screen icon with the same
// SVG art and stylesheet as the site. Run after changing the art:
//   npm run build:og
// Writes public/img/og-default.jpg, og-tree.jpg (1200x630, JPEG so link previews
// stay well under messaging apps' size limits) and apple-touch-icon.png (180x180).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { chromium } from 'playwright';
import { giftDefs, giftSvg } from '../src/render/gift.js';
import { HERO_TREE, SAMPLE_BOXES } from '../src/render/samples.js';
import { sceneSvg } from '../src/render/scenes.js';
import { treeSvg } from '../src/render/tree.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'img');

function scene(tree, boxes, extraClass = '') {
  const slots = boxes.map((b, i) => `<li class="slot slot-${i}">${giftSvg({ shape: b.shape, color: b.wrapping_color, ribbon: b.ribbon, pattern: b.pattern })}</li>`).join('');
  return `<div class="scene ${extraClass}" data-bg="${tree.background}" data-snow="none" data-decor="${tree.gift_decor}">
    <div class="scene-bgs">${sceneSvg(tree.background)}</div>
    <div class="stage"><div class="tree-wrap">${treeSvg({ ...tree, idPrefix: 'og' })}</div><ul class="gifts">${slots}</ul></div>
    <div class="scene-vignette"></div></div>`;
}

const page = (body, extraCss) => `<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/css/app.css"><style>
  html,body{margin:0;background:#10182B} *{animation:none!important}
  ${extraCss}</style></head><body>${giftDefs()}${body}</body></html>`;

const OG_CSS = `.og{position:relative;width:1200px;height:630px;overflow:hidden}
  .og .scene{position:absolute;inset:0;height:630px}
  .og .stage{left:70%;width:min(64cqw,96cqh)}
  .og .scene-vignette{background:linear-gradient(90deg,rgba(8,12,24,.92) 0%,rgba(8,12,24,.55) 40%,rgba(8,12,24,0) 62%)}
  .og-copy{position:absolute;z-index:9;left:72px;top:50%;transform:translateY(-50%);width:560px}
  .og-copy .display{font-size:64px;margin:0 0 18px}
  .og-copy p{font:400 26px/1.4 Inter,sans-serif;color:rgba(245,243,238,.88);margin:0}
  .og-copy .og-brand{font:600 30px "Cormorant Garamond",serif;color:#E7BD70;margin:0 0 22px}`;

const ICON_CSS = `.icon{position:relative;width:180px;height:180px;overflow:hidden}
  .icon .scene{position:absolute;inset:0;height:180px}
  .icon .stage{width:118%;bottom:-6%}
  .icon .scene-vignette{display:none}`;

const app = express();
app.use(express.static(path.join(ROOT, 'public')));
app.get('/og-default', (_q, r) => r.send(page(`<div class="og">${scene(HERO_TREE, SAMPLE_BOXES)}<div class="og-copy"><p class="og-brand">Under the Tree</p><h1 class="display">Leave a little love under someone's tree.</h1><p>Sealed Christmas gifts, opened on Genna, 7&nbsp;January.</p></div></div>`, OG_CSS)));
app.get('/og-tree', (_q, r) => r.send(page(`<div class="og">${scene({ ...HERO_TREE, background: 'night_sky', theme: 'snowy' }, SAMPLE_BOXES.slice(0, 9))}<div class="og-copy"><p class="og-brand">Under the Tree</p><h1 class="display">A Christmas tree is waiting for your gift.</h1><p>Leave a message inside. It stays sealed until Genna, 7&nbsp;January.</p></div></div>`, OG_CSS)));
app.get('/icon', (_q, r) => r.send(page(`<div class="icon">${scene(HERO_TREE, SAMPLE_BOXES.slice(0, 3))}</div>`, ICON_CSS)));

const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const p = await browser.newPage({ viewport: { width: 1200, height: 630 } });
for (const [route, file, w, h] of [['/og-default', 'og-default.jpg', 1200, 630], ['/og-tree', 'og-tree.jpg', 1200, 630], ['/icon', 'apple-touch-icon.png', 180, 180]]) {
  await p.setViewportSize({ width: w, height: h });
  await p.goto(base + route, { waitUntil: 'networkidle' });
  await p.evaluate(() => document.fonts.ready);
  await p.screenshot({ path: path.join(OUT, file), clip: { x: 0, y: 0, width: w, height: h }, ...(file.endsWith('.jpg') ? { type: 'jpeg', quality: 84 } : {}) });
  process.stdout.write(`wrote public/img/${file}\n`);
}
await browser.close();
server.close();

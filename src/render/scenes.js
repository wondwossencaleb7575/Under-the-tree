// Four background scenes, drawn as SVG once at start-up (seeded, so every
// render is identical). They are decorative and hidden from screen readers.
import { BACKGROUNDS, values } from '../domain/options.js';
import { assertOneOf, f, rng } from './util.js';

const W = 1200;
const H = 800;

function pine(x, base, h, w) {
  const top = base - h;
  const L = [];
  const R = [];
  for (let k = 1; k <= 4; k++) {
    const y = top + h * (k / 4) * 0.9;
    const out = (w / 2) * (k / 4);
    const inn = out * 0.55;
    L.push(`${f(x - out)} ${f(y)}`);
    R.unshift(`${f(x + out)} ${f(y)}`);
    if (k < 4) {
      L.push(`${f(x - inn)} ${f(y - h * 0.035)}`);
      R.unshift(`${f(x + inn)} ${f(y - h * 0.035)}`);
    }
  }
  return `M${f(x)} ${f(top)}L${L.join('L')}L${f(x - w * 0.06)} ${f(base - h * 0.1)}L${f(x - w * 0.06)} ${f(base)}L${f(x + w * 0.06)} ${f(base)}L${f(x + w * 0.06)} ${f(base - h * 0.1)}L${R.join('L')}Z`;
}

function pineSnow(x, base, h, w) {
  const top = base - h;
  let d = '';
  for (let k = 1; k <= 4; k++) {
    const y = top + h * (k / 4) * 0.9;
    const out = (w / 2) * (k / 4);
    d += `M${f(x - out * 0.92)} ${f(y - 2)}Q${f(x - out * 0.5)} ${f(y - h * 0.05)} ${f(x - out * 0.2)} ${f(y - h * 0.04)}`;
    d += `M${f(x + out * 0.92)} ${f(y - 2)}Q${f(x + out * 0.5)} ${f(y - h * 0.05)} ${f(x + out * 0.2)} ${f(y - h * 0.04)}`;
  }
  return d;
}

function stars(rand, count, maxY, cls = 'star-dot') {
  let s = '';
  for (let i = 0; i < count; i++) {
    const tw = rand() < 0.3 ? ` tw t${i % 4}` : '';
    s += `<circle class="${cls}${tw}" cx="${f(rand() * W)}" cy="${f(rand() * maxY)}" r="${f(0.6 + rand() * 1.3)}"/>`;
  }
  return s;
}

function snowGround(y, amp, rand, cls, fill) {
  let d = `M0 ${y}`;
  const n = 6;
  for (let i = 0; i < n; i++) {
    const x0 = (W / n) * i;
    d += `Q${f(x0 + W / n / 2)} ${f(y - amp + rand() * amp * 2)} ${f(x0 + W / n)} ${f(y + (rand() - 0.5) * amp)}`;
  }
  return `<path class="${cls}" fill="${fill}" d="${d}V${H}H0Z"/>`;
}

function forest() {
  const r = rng(11);
  let s = '<defs><linearGradient id="bgf-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#070d1c"/><stop offset=".5" stop-color="#10182B"/><stop offset="1" stop-color="#1d3b3c"/></linearGradient>'
    + '<radialGradient id="bgf-moon"><stop offset="0" stop-color="#F5F3EE" stop-opacity=".35"/><stop offset="1" stop-color="#A9C9E8" stop-opacity="0"/></radialGradient>'
    + '<linearGradient id="bgf-snow" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e8eef3"/><stop offset="1" stop-color="#9fb3c6"/></linearGradient>'
    + '<linearGradient id="bgf-mist" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#A9C9E8" stop-opacity="0"/><stop offset=".55" stop-color="#A9C9E8" stop-opacity=".09"/><stop offset="1" stop-color="#A9C9E8" stop-opacity="0"/></linearGradient></defs>';
  s += `<rect width="${W}" height="${H}" fill="url(#bgf-sky)"/>`;
  s += stars(r, 70, 380);
  s += '<circle cx="960" cy="150" r="150" fill="url(#bgf-moon)"/><circle class="moon" cx="960" cy="150" r="40"/>';
  s += '<path fill="#1a2c3e" d="M0 560Q200 500 420 540T820 520T1200 540V800H0Z"/>';
  let far = '';
  for (let i = 0; i < 34; i++) {
    const x = (i / 33) * W + (r() - 0.5) * 30;
    far += `<path d="${pine(x, 575 + r() * 20, 90 + r() * 80, 44 + r() * 20)}"/>`;
  }
  s += `<g fill="#173041" opacity=".9">${far}</g>`;
  let mid = '';
  for (let i = 0; i < 18; i++) {
    const x = (i / 17) * W + (r() - 0.5) * 50;
    mid += `<path d="${pine(x, 660, 190 + r() * 110, 90 + r() * 30)}"/>`;
  }
  s += `<g fill="#10272a">${mid}</g>`;
  s += snowGround(650, 18, r, 'snow-ground', 'url(#bgf-snow)');
  let near = '';
  let nearSnow = '';
  for (const [x, h, w] of [[40, 560, 230], [170, 430, 180], [1040, 470, 190], [1170, 580, 240]]) {
    near += `<path d="${pine(x, 830, h, w)}"/>`;
    nearSnow += `<path d="${pineSnow(x, 830, h, w)}"/>`;
  }
  s += `<g fill="#0a1918">${near}</g><g class="branch-snow">${nearSnow}</g>`;
  s += '<rect class="mist" fill="url(#bgf-mist)" x="0" y="500" width="1200" height="160"/>';
  return s;
}

function cozyRoom() {
  const r = rng(22);
  let s = '<defs><linearGradient id="bgc-wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a141b"/><stop offset="1" stop-color="#3d2128"/></linearGradient>'
    + '<linearGradient id="bgc-floor" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4b2c1d"/><stop offset="1" stop-color="#25150d"/></linearGradient>'
    + '<linearGradient id="bgc-win" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0a1328"/><stop offset="1" stop-color="#213a5c"/></linearGradient>'
    + '<radialGradient id="bgc-fire"><stop offset="0" stop-color="#ffb347" stop-opacity=".55"/><stop offset=".5" stop-color="#E7BD70" stop-opacity=".16"/><stop offset="1" stop-color="#E7BD70" stop-opacity="0"/></radialGradient>'
    + '<radialGradient id="bgc-warm"><stop offset="0" stop-color="#E7BD70" stop-opacity=".16"/><stop offset="1" stop-color="#E7BD70" stop-opacity="0"/></radialGradient>'
    + '<pattern id="bgc-paper" width="48" height="48" patternUnits="userSpaceOnUse"><rect width="2" height="48" fill="#F5F3EE" fill-opacity=".035"/><circle cx="24" cy="24" r="2.2" fill="#E7BD70" fill-opacity=".06"/></pattern></defs>';
  s += `<rect width="${W}" height="${H}" fill="url(#bgc-wall)"/><rect width="${W}" height="470" fill="url(#bgc-paper)"/>`;
  s += '<rect x="0" y="470" width="1200" height="175" fill="#241117"/><rect x="0" y="468" width="1200" height="5" fill="#E7BD70" fill-opacity=".28"/>';
  // window
  s += '<rect x="132" y="104" width="316" height="352" rx="6" fill="#4f3125"/><rect x="150" y="122" width="280" height="316" fill="url(#bgc-win)"/>';
  let winStars = '';
  for (let i = 0; i < 26; i++) winStars += `<circle class="star-dot" cx="${f(152 + r() * 276)}" cy="${f(124 + r() * 190)}" r="${f(0.6 + r() * 1.1)}"/>`;
  s += winStars;
  s += '<path fill="#dfe7ef" d="M150 438V392Q190 378 230 390L262 372L300 388Q350 376 430 392V438Z"/>';
  s += '<path fill="#2a3550" d="M168 392h26v-22l13-12 13 12v22h40v-30l16-14 16 14v30h46v26H168Z" opacity=".75"/>';
  s += '<rect x="286" y="122" width="8" height="316" fill="#4f3125"/><rect x="150" y="276" width="280" height="8" fill="#4f3125"/>';
  s += '<rect x="118" y="452" width="344" height="16" rx="3" fill="#5f3c2c"/>';
  s += '<path fill="#6d1f30" d="M96 88h60c-10 120 -6 250 10 380h-74c-8-130-6-260 4-380Z"/><path fill="#6d1f30" d="M424 88h60c10 120 12 250 4 380h-74c16-130 20-260 10-380Z"/>';
  s += '<rect x="88" y="80" width="404" height="12" rx="6" fill="#E7BD70" fill-opacity=".55"/>';
  // fireplace
  s += '<circle class="fireglow" cx="960" cy="600" r="330" fill="url(#bgc-fire)"/>';
  s += '<rect x="800" y="380" width="320" height="265" fill="#4a2c22"/><rect x="776" y="358" width="368" height="26" rx="4" fill="#6a4433"/>';
  s += '<path fill="#120806" d="M868 645V500Q960 436 1052 500V645Z"/>';
  s += '<path fill="#3b2318" d="M880 632h160v14H880Z"/><path fill="#5b3420" d="M892 618l70-14 70 14-8 12h-124Z"/>';
  s += '<path class="flame f1" fill="#E7BD70" d="M960 616C930 600 932 566 950 548C948 572 964 572 960 548C984 566 996 600 960 616Z"/>';
  s += '<path class="flame f2" fill="#ff9f43" d="M936 618C918 606 922 584 934 574C934 590 944 590 942 576C956 590 958 610 936 618Z"/>';
  s += '<path class="flame f3" fill="#ffcf7a" d="M986 618C1004 606 1000 584 988 574C988 590 978 590 980 576C966 590 964 610 986 618Z"/>';
  s += '<path stroke="#2a1a14" stroke-width="2" fill="none" d="M800 430h320M800 486h68M1052 486h68M800 542h68M1052 542h68M800 598h68M1052 598h68"/>';
  // garland and stockings
  s += '<path stroke="#245A45" stroke-width="10" stroke-linecap="round" fill="none" d="M784 360Q868 392 960 364T1136 360"/>';
  let dots = '';
  for (let i = 0; i < 9; i++) dots += `<circle class="garland-light d${i % 6}" cx="${800 + i * 40}" cy="${f(366 + Math.sin(i) * 8)}" r="4"/>`;
  s += dots;
  s += '<path fill="#8D3041" d="M850 384h28v46q0 10 10 12l14 4q8 6 0 16l-26 2q-26-4-26-26Z"/><rect x="846" y="380" width="36" height="12" rx="3" fill="#F5F3EE"/>';
  s += '<path fill="#245A45" d="M1040 384h28v46q0 10 10 12l14 4q8 6 0 16l-26 2q-26-4-26-26Z"/><rect x="1036" y="380" width="36" height="12" rx="3" fill="#F5F3EE"/>';
  // floor and rug
  s += '<rect x="0" y="645" width="1200" height="155" fill="url(#bgc-floor)"/>';
  s += '<path stroke="#1c0f09" stroke-opacity=".5" stroke-width="2" fill="none" d="M0 690H1200M0 742H1200M200 645v45M520 690v52M860 645v45M340 742v58M760 742v58M1080 690v52"/>';
  s += '<ellipse cx="600" cy="730" rx="440" ry="66" fill="#6e2433"/><ellipse cx="600" cy="730" rx="410" ry="54" fill="none" stroke="#E7BD70" stroke-opacity=".5" stroke-width="3"/>';
  s += '<circle cx="600" cy="520" r="520" fill="url(#bgc-warm)"/>';
  return s;
}

function house(x, base, w, h, body, rand) {
  const roofH = w * 0.55;
  let s = `<rect x="${f(x)}" y="${f(base - h)}" width="${f(w)}" height="${f(h)}" fill="${body}"/>`;
  s += `<rect x="${f(x + w * 0.66)}" y="${f(base - h - roofH * 0.9)}" width="${f(w * 0.1)}" height="${f(roofH * 0.6)}" fill="#1b1419"/>`;
  s += `<path class="smoke" d="M${f(x + w * 0.71)} ${f(base - h - roofH * 0.95)}c-6 -14 8 -20 2 -34c-5 -12 6 -18 4 -30"/>`;
  s += `<path fill="#1c1520" d="M${f(x - 8)} ${f(base - h)}L${f(x + w / 2)} ${f(base - h - roofH)}L${f(x + w + 8)} ${f(base - h)}Z"/>`;
  s += `<path fill="#eef2f6" d="M${f(x - 8)} ${f(base - h)}L${f(x + w / 2)} ${f(base - h - roofH)}L${f(x + w + 8)} ${f(base - h)}L${f(x + w + 2)} ${f(base - h + 4)}Q${f(x + w * 0.75)} ${f(base - h - roofH * 0.4)} ${f(x + w / 2)} ${f(base - h - roofH + 9)}Q${f(x + w * 0.25)} ${f(base - h - roofH * 0.4)} ${f(x - 2)} ${f(base - h + 4)}Z"/>`;
  const cols = Math.max(1, Math.floor(w / 34));
  for (let c = 0; c < cols; c++) {
    const wx = x + (w / (cols + 1)) * (c + 1) - 7;
    const wy = base - h * 0.72;
    if (rand() < 0.85) s += `<rect class="win" x="${f(wx)}" y="${f(wy)}" width="14" height="16" rx="1.5"/><circle class="win-glow" cx="${f(wx + 7)}" cy="${f(wy + 8)}" r="22"/>`;
  }
  s += `<rect x="${f(x + w * 0.42)}" y="${f(base - h * 0.42)}" width="${f(w * 0.16)}" height="${f(h * 0.42)}" fill="#24171a"/>`;
  return s;
}

function village() {
  const r = rng(33);
  let s = '<defs><linearGradient id="bgv-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#070c1c"/><stop offset=".6" stop-color="#14213a"/><stop offset="1" stop-color="#283c5e"/></linearGradient>'
    + '<linearGradient id="bgv-snow" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#eef2f6"/><stop offset="1" stop-color="#a7b9cb"/></linearGradient>'
    + '<radialGradient id="bgv-glow"><stop offset="0" stop-color="#E7BD70" stop-opacity=".45"/><stop offset="1" stop-color="#E7BD70" stop-opacity="0"/></radialGradient></defs>';
  s += `<rect width="${W}" height="${H}" fill="url(#bgv-sky)"/>`;
  s += stars(r, 70, 360);
  s += '<path class="moon" d="M236 84A46 46 0 1 0 282 156A36 36 0 1 1 236 84Z"/>';
  s += '<path fill="#22324e" d="M0 520Q160 430 340 480T700 450T1200 470V800H0Z"/>';
  s += '<path fill="#e6edf4" opacity=".55" d="M140 470Q170 452 200 458L230 470Q190 466 140 470ZM620 456Q660 438 700 450L740 462Q690 456 620 456ZM980 452Q1010 440 1050 448L1080 460Q1030 454 980 452Z"/>';
  let houses = '';
  const bodies = ['#3b2b33', '#2f2a3e', '#43302c', '#33293a'];
  const spots = [[40, 120, 90], [180, 96, 120], [300, 130, 84], [810, 120, 96], [950, 100, 130], [1075, 118, 92]];
  spots.forEach(([x, w, h], i) => {
    houses += house(x, 606, w, h, bodies[i % bodies.length], r);
  });
  s += houses;
  // small chapel with a steeple and cross
  s += '<rect x="476" y="500" width="110" height="106" fill="#2c2536"/><path fill="#1c1520" d="M468 500L531 452L594 500Z"/>';
  s += '<path fill="#eef2f6" d="M468 500L531 452L594 500L588 504Q560 478 531 461Q502 478 474 504Z"/>';
  s += '<rect x="512" y="404" width="38" height="96" fill="#2c2536"/><path fill="#1c1520" d="M506 404L531 344L556 404Z"/><path stroke="#E7BD70" stroke-width="3" stroke-linecap="round" d="M531 344V318M522 328H540"/>';
  s += '<path class="win" d="M520 432a11 11 0 0 1 22 0v20h-22Z"/><circle class="win-glow" cx="531" cy="444" r="28"/>';
  s += '<path class="win" d="M498 540a8 8 0 0 1 16 0v22h-16ZM548 540a8 8 0 0 1 16 0v22h-16Z"/><rect x="522" y="560" width="18" height="46" fill="#24171a"/>';
  let pines = '';
  for (const [x, h, w] of [[150, 110, 54], [430, 130, 60], [640, 150, 66], [720, 120, 56], [1180, 140, 64]]) pines += `<path d="${pine(x, 612, h, w)}"/>`;
  s += `<g fill="#10272a">${pines}</g>`;
  s += snowGround(612, 10, r, 'snow-ground', 'url(#bgv-snow)');
  for (const x of [350, 760]) {
    s += `<rect x="${x}" y="560" width="4" height="70" fill="#1c1520"/><circle cx="${x + 2}" cy="556" r="38" fill="url(#bgv-glow)"/><circle class="win" cx="${x + 2}" cy="556" r="6"/>`;
  }
  s += snowGround(690, 14, r, 'snow-ground front', '#f1f4f7');
  return s;
}

function nightSky() {
  const r = rng(44);
  let s = '<defs><linearGradient id="bgn-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#04070f"/><stop offset=".55" stop-color="#10182B"/><stop offset="1" stop-color="#22385a"/></linearGradient>'
    + '<linearGradient id="bgn-aur" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#A9C9E8" stop-opacity="0"/><stop offset=".3" stop-color="#A9C9E8" stop-opacity=".55"/><stop offset=".6" stop-color="#6fd4b4" stop-opacity=".5"/><stop offset="1" stop-color="#6fd4b4" stop-opacity="0"/></linearGradient>'
    + '<linearGradient id="bgn-snow" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e3eaf2"/><stop offset="1" stop-color="#8ea6bf"/></linearGradient>'
    + '<radialGradient id="bgn-moon"><stop offset="0" stop-color="#F5F3EE" stop-opacity=".3"/><stop offset="1" stop-color="#F5F3EE" stop-opacity="0"/></radialGradient></defs>';
  s += `<rect width="${W}" height="${H}" fill="url(#bgn-sky)"/>`;
  s += '<path class="aurora a1" fill="url(#bgn-aur)" d="M-100 260Q200 150 480 230T1000 170T1400 220L1400 300Q1100 250 900 300T420 310T-100 340Z"/>';
  s += '<path class="aurora a2" fill="url(#bgn-aur)" d="M-100 180Q260 110 560 170T1300 120L1300 170Q1000 160 640 220T-100 230Z"/>';
  s += stars(r, 170, 560);
  let bright = '';
  for (let i = 0; i < 7; i++) {
    const x = f(80 + r() * 1040);
    const y = f(40 + r() * 300);
    bright += `<path class="bright-star t${i % 4}" d="M${x} ${f(y - 9)}Q${x} ${y} ${f(x + 9)} ${y}Q${x} ${y} ${x} ${f(y + 9)}Q${x} ${y} ${f(x - 9)} ${y}Q${x} ${y} ${x} ${f(y - 9)}Z"/>`;
  }
  s += bright;
  s += '<circle cx="1000" cy="130" r="120" fill="url(#bgn-moon)"/><path class="moon" d="M990 92A40 40 0 1 0 1036 152A32 32 0 1 1 990 92Z"/>';
  s += '<path class="shooting" d="M180 120l140 46"/>';
  let pines = '';
  for (let i = 0; i < 26; i++) {
    const x = (i / 25) * W + (r() - 0.5) * 40;
    pines += `<path d="${pine(x, 628, 60 + r() * 60, 30 + r() * 16)}"/>`;
  }
  s += `<g fill="#0d1a26">${pines}</g>`;
  s += snowGround(620, 26, r, 'snow-ground', 'url(#bgn-snow)');
  return s;
}

const SCENES = { forest: forest(), cozy_room: cozyRoom(), village: village(), night_sky: nightSky() };

/** @param {string} bg */
export function sceneSvg(bg) {
  assertOneOf(bg, values(BACKGROUNDS), 'background');
  return `<svg class="scene-bg bg-${bg}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMax slice" aria-hidden="true" focusable="false">${SCENES[/** @type {keyof typeof SCENES} */ (bg)]}</svg>`;
}

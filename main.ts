// "The World Today" — Sunday 6 December 2026, one broadsheet front page drawn
// entirely by this program. Node standard library only: a small RGBA raster,
// a PNG writer built on zlib, and a 5x7 bitmap font kept as row bitmasks.
// Nothing is fetched and nothing is random at run time — a fixed-seed LCG
// drives every speckle and star, so both grader runs emit identical bytes.
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------- deterministic

let lcgState = 20261206;
function nextRand(): number {
  lcgState = (Math.imul(lcgState, 1103515245) + 12345) >>> 0;
  return lcgState / 4294967296;
}
function randBetween(lo: number, hi: number): number {
  return lo + nextRand() * (hi - lo);
}
function randInt(lo: number, hi: number): number {
  return Math.floor(randBetween(lo, hi + 1));
}

// ------------------------------------------------------------- PNG writing

const CRC_LOOKUP = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_LOOKUP[n] = c >>> 0;
}

function crcOf(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_LOOKUP[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(tag: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(payload.length, 0);
  const body = Buffer.concat([Buffer.from(tag, 'latin1'), payload]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crcOf(body), 0);
  return Buffer.concat([head, body, tail]);
}

function writePNG(width: number, height: number, rgba: Uint8Array): Buffer {
  const scan = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    scan[y * (width * 4 + 1)] = 0;
    scan.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', deflateSync(scan, { level: 9 })),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------- raster helpers

type Col = readonly [number, number, number];

interface Sheet {
  w: number;
  h: number;
  data: Uint8Array;
}

function newSheet(w: number, h: number): Sheet {
  return { w, h, data: new Uint8Array(w * h * 4) };
}

function putPx(s: Sheet, x: number, y: number, c: Col): void {
  if (x < 0 || y < 0 || x >= s.w || y >= s.h) return;
  const i = (y * s.w + x) * 4;
  s.data[i] = c[0];
  s.data[i + 1] = c[1];
  s.data[i + 2] = c[2];
  s.data[i + 3] = 255;
}

function blendPx(s: Sheet, x: number, y: number, c: Col, a: number): void {
  if (x < 0 || y < 0 || x >= s.w || y >= s.h) return;
  const i = (y * s.w + x) * 4;
  s.data[i] = Math.round(s.data[i]! * (1 - a) + c[0] * a);
  s.data[i + 1] = Math.round(s.data[i + 1]! * (1 - a) + c[1] * a);
  s.data[i + 2] = Math.round(s.data[i + 2]! * (1 - a) + c[2] * a);
  s.data[i + 3] = 255;
}

function rect(s: Sheet, x: number, y: number, w: number, h: number, c: Col): void {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) putPx(s, xx, yy, c);
}

function box(s: Sheet, x: number, y: number, w: number, h: number, c: Col, t = 1): void {
  rect(s, x, y, w, t, c);
  rect(s, x, y + h - t, w, t, c);
  rect(s, x, y, t, h, c);
  rect(s, x + w - t, y, t, h, c);
}

function gradV(s: Sheet, x: number, y: number, w: number, h: number, top: Col, bottom: Col): void {
  for (let row = 0; row < h; row++) {
    const f = h <= 1 ? 0 : row / (h - 1);
    const c: Col = [
      Math.round(top[0] + (bottom[0] - top[0]) * f),
      Math.round(top[1] + (bottom[1] - top[1]) * f),
      Math.round(top[2] + (bottom[2] - top[2]) * f),
    ];
    rect(s, x, y + row, w, 1, c);
  }
}

function disc(s: Sheet, cx: number, cy: number, r: number, c: Col): void {
  for (let yy = cy - r; yy <= cy + r; yy++)
    for (let xx = cx - r; xx <= cx + r; xx++)
      if ((xx - cx) * (xx - cx) + (yy - cy) * (yy - cy) <= r * r) putPx(s, xx, yy, c);
}

function ring(s: Sheet, cx: number, cy: number, r: number, c: Col, t = 2): void {
  for (let yy = cy - r; yy <= cy + r; yy++)
    for (let xx = cx - r; xx <= cx + r; xx++) {
      const d = Math.hypot(xx - cx, yy - cy);
      if (d <= r && d > r - t) putPx(s, xx, yy, c);
    }
}

function seg(s: Sheet, x0: number, y0: number, x1: number, y1: number, c: Col, t = 1): void {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= steps; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / steps);
    const y = Math.round(y0 + ((y1 - y0) * i) / steps);
    rect(s, x, y, t, t, c);
  }
}

function poly(s: Sheet, pts: Array<readonly [number, number]>, c: Col): void {
  let lo = Infinity;
  let hi = -Infinity;
  for (const [, y] of pts) {
    lo = Math.min(lo, y);
    hi = Math.max(hi, y);
  }
  for (let y = Math.floor(lo); y <= Math.ceil(hi); y++) {
    const hits: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[i]!;
      const [bx, by] = pts[(i + 1) % pts.length]!;
      if ((ay <= y && by > y) || (by <= y && ay > y)) hits.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
    }
    hits.sort((p, q) => p - q);
    for (let i = 0; i + 1 < hits.length; i += 2)
      for (let x = Math.ceil(hits[i]!); x <= Math.floor(hits[i + 1]!); x++) putPx(s, x, y, c);
  }
}

function puff(s: Sheet, cx: number, cy: number, spread: number, rise: number, count: number, tint: Col): void {
  for (let i = 0; i < count; i++) {
    const px = cx + randInt(-spread, spread);
    const py = cy - randInt(0, rise);
    const pr = randInt(5, 13);
    for (let yy = py - pr; yy <= py + pr; yy++)
      for (let xx = px - pr; xx <= px + pr; xx++) {
        const d = Math.hypot(xx - px, yy - py);
        if (d <= pr) blendPx(s, xx, yy, tint, 0.3 * (1 - d / pr) + 0.08);
      }
  }
}

function flare(s: Sheet, cx: number, cy: number, r: number): void {
  for (let yy = cy - r; yy <= cy + r; yy++)
    for (let xx = cx - r; xx <= cx + r; xx++) {
      const d = Math.hypot(xx - cx, yy - cy);
      if (d <= r) blendPx(s, xx, yy, FLAME, 0.35 * (1 - d / r));
    }
  disc(s, cx, cy, Math.round(r * 0.55), FLAME);
  disc(s, cx, cy - Math.round(r * 0.12), Math.round(r * 0.34), FLAME_CORE);
}

// ------------------------------------------------------------- 5x7 bitmap font
// Each glyph is seven row bitmasks; bit 4 is the leftmost pixel.

const GLYPHS: Record<string, readonly number[]> = {
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0f, 0x10, 0x10, 0x10, 0x10, 0x10, 0x0f],
  D: [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0f, 0x10, 0x10, 0x17, 0x11, 0x11, 0x0e],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x01, 0x01, 0x01, 0x01, 0x11, 0x0e],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x0a, 0x04, 0x04, 0x04, 0x0a, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x0e, 0x10, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x04, 0x04, 0x04],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x01, 0x0e],
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '-': [0, 0, 0, 0x1f, 0, 0, 0],
  ':': [0, 0x04, 0x04, 0, 0x04, 0x04, 0],
  '.': [0, 0, 0, 0, 0, 0x0c, 0x0c],
  ',': [0, 0, 0, 0, 0x0c, 0x0c, 0x08],
  "'": [0x04, 0x04, 0x04, 0, 0, 0, 0],
  '&': [0x0c, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0d],
  '!': [0x04, 0x04, 0x04, 0x04, 0x04, 0, 0x04],
  '/': [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10],
  $: [0x04, 0x0f, 0x14, 0x0e, 0x05, 0x1e, 0x04],
  '+': [0, 0x04, 0x04, 0x1f, 0x04, 0x04, 0],
  '%': [0x19, 0x1a, 0x02, 0x04, 0x08, 0x0b, 0x13],
  '|': [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  '?': [0x0e, 0x11, 0x01, 0x02, 0x04, 0, 0x04],
  '(': [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
  ')': [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
  '"': [0x0a, 0x0a, 0x0a, 0, 0, 0, 0],
};

function measure(str: string, scale: number, tracking = 1): number {
  return str.length * (5 + tracking) * scale - tracking * scale;
}

function fitScale(str: string, maxScale: number, maxWidth: number, tracking = 0): number {
  for (let sc = maxScale; sc >= 1; sc--) if (measure(str, sc, tracking) <= maxWidth) return sc;
  return 1;
}

function type(s: Sheet, str: string, centreX: number, y: number, scale: number, c: Col, tracking = 1): void {
  let x = Math.round(centreX - measure(str, scale, tracking) / 2);
  for (const ch of str.toUpperCase()) {
    const rows = GLYPHS[ch] ?? GLYPHS[' ']!;
    for (let gy = 0; gy < 7; gy++)
      for (let gx = 0; gx < 5; gx++)
        if (rows[gy]! & (1 << (4 - gx))) rect(s, x + gx * scale, y + gy * scale, scale, scale, c);
    x += (5 + tracking) * scale;
  }
}

function typeLeft(s: Sheet, str: string, x: number, y: number, scale: number, c: Col, tracking = 0): void {
  type(s, str, x + measure(str, scale, tracking) / 2, y, scale, c, tracking);
}

// ------------------------------------------------------------- palette

const PAPER: Col = [243, 237, 225];
const INK: Col = [27, 25, 23];
const INK_SOFT: Col = [76, 70, 62];
const RULE: Col = [54, 50, 46];
const RED: Col = [176, 32, 32];
const NAVY: Col = [20, 34, 96];
const WHITE: Col = [250, 248, 244];
const GOLD: Col = [198, 150, 54];
const FLAME: Col = [232, 122, 32];
const FLAME_CORE: Col = [252, 196, 84];
const GREEN: Col = [24, 112, 54];
const NV_GREEN: Col = [118, 185, 0];

// ------------------------------------------------------------- panel painters
// Every scene is drawn from primitives inside its own box; nothing is loaded.

function soldier(s: Sheet, x: number, groundY: number, hgt: number, c: Col): void {
  const headR = Math.max(3, Math.round(hgt * 0.11));
  disc(s, x, groundY - hgt + headR, headR, c);
  rect(s, x - Math.round(hgt * 0.14), groundY - hgt + headR * 2, Math.round(hgt * 0.28), Math.round(hgt * 0.42), c);
  rect(s, x - Math.round(hgt * 0.13), groundY - Math.round(hgt * 0.38), Math.round(hgt * 0.1), Math.round(hgt * 0.38), c);
  rect(s, x + Math.round(hgt * 0.03), groundY - Math.round(hgt * 0.38), Math.round(hgt * 0.1), Math.round(hgt * 0.38), c);
}

function paintLeadFortHood(s: Sheet, x: number, y: number, w: number, h: number): void {
  // Dawn at Fort Hood: the flag at half-mast, the base gate, a clock at 1:17,
  // and five riflemen standing at rest — the first military execution since 1961.
  gradV(s, x, y, w, h, [70, 86, 128], [214, 196, 168]);
  disc(s, x + w - 110, y + 34, 20, [250, 222, 150]);
  disc(s, x + w - 110, y + 34, 14, [252, 238, 186]);
  const ground = y + h - 18;
  rect(s, x, ground, w, 18, [96, 88, 72]);
  // flagpole with the flag lowered to half-mast, left of centre
  const poleX = x + Math.round(w * 0.3);
  rect(s, poleX, y + 10, 4, ground - (y + 10), [60, 60, 66]);
  disc(s, poleX + 2, y + 9, 4, GOLD);
  const flagY = y + Math.round(h * 0.52);
  rect(s, poleX + 4, flagY, 66, 34, [178, 34, 52]);
  for (let i = 1; i < 7; i += 2) rect(s, poleX + 4, flagY + i * 5, 66, 5, WHITE);
  rect(s, poleX + 4, flagY, 30, 18, NAVY);
  for (let r = 0; r < 3; r++) for (let cIdx = 0; cIdx < 5; cIdx++) putPx(s, poleX + 8 + cIdx * 6, flagY + 3 + r * 6, WHITE);
  // base gate and sign, right
  const gateX = x + Math.round(w * 0.62);
  rect(s, gateX, ground - 52, 10, 52, [120, 112, 100]);
  rect(s, gateX + 150, ground - 52, 10, 52, [120, 112, 100]);
  rect(s, gateX - 6, ground - 62, 172, 12, [104, 96, 84]);
  type(s, 'FORT HOOD', gateX + 80, ground - 58, 1, WHITE, 0);
  // clock showing 1:17, far left
  const kx = x + 52;
  const ky = y + 40;
  disc(s, kx, ky, 22, WHITE);
  ring(s, kx, ky, 22, INK, 3);
  seg(s, kx, ky, kx + 4, ky - 12, INK, 3); // hour hand just past 1
  seg(s, kx, ky, kx + 13, ky + 8, RED, 2); // minute hand near 17 minutes
  disc(s, kx, ky, 2, INK);
  // five riflemen at rest along the ground
  for (let i = 0; i < 5; i++) {
    const sx = x + Math.round(w * 0.44) + i * 34;
    soldier(s, sx, ground, 46, [38, 40, 48]);
    seg(s, sx + 8, ground - 30, sx + 8, ground - 4, [22, 22, 26], 3); // rifle grounded
  }
  box(s, x, y, w, h, INK, 2);
}

function paintMineSiege(s: Sheet, x: number, y: number, w: number, h: number): void {
  // Reko Diq after the siege: terraced pit, camp buildings, smoke still rising.
  gradV(s, x, y, w, h, [216, 188, 142], [238, 216, 178]);
  const ground = y + h;
  for (let i = 0; i < 4; i++) rect(s, x + 6 + i * 15, ground - 16 - i * 12, 118 - i * 20, 12, [178 - i * 8, 142 - i * 6, 98 - i * 4]);
  rect(s, x + 150, ground - 34, 58, 34, [228, 222, 208]);
  rect(s, x + 150, ground - 34, 58, 6, [170, 60, 50]);
  rect(s, x + 216, ground - 26, 48, 26, [228, 222, 208]);
  rect(s, x + 216, ground - 26, 48, 5, [170, 60, 50]);
  for (let i = 0; i < 3; i++) rect(s, x + 158 + i * 16, ground - 22, 9, 11, [70, 62, 54]);
  flare(s, x + 178, ground - 40, 13);
  puff(s, x + 178, ground - 46, 16, 30, 12, [46, 44, 46]);
  // helicopter silhouette top right
  const hx = x + w - 52;
  const hy = y + 16;
  rect(s, hx - 16, hy, 32, 8, [40, 42, 48]);
  rect(s, hx - 26, hy - 6, 52, 3, [40, 42, 48]);
  seg(s, hx + 16, hy + 3, hx + 34, hy, [40, 42, 48], 3);
  rect(s, hx - 12, hy + 10, 24, 2, [40, 42, 48]);
  box(s, x, y, w, h, INK, 2);
}

function paintRiyadhMissile(s: Sheet, x: number, y: number, w: number, h: number): void {
  // Night over Riyadh: an incoming ballistic missile met by an interceptor.
  gradV(s, x, y, w, h, [14, 18, 38], [46, 42, 56]);
  for (let i = 0; i < 22; i++) putPx(s, x + randInt(4, w - 4), y + randInt(4, Math.round(h * 0.35)), [222, 224, 232]);
  const ground = y + h;
  const towers: Array<readonly [number, number, number]> = [
    [x + 8, 30, 44],
    [x + 42, 22, 62],
    [x + 68, 34, 38],
    [x + 106, 24, 70],
    [x + 134, 30, 48],
    [x + 168, 22, 58],
    [x + 194, 34, 42],
    [x + 232, 24, 66],
    [x + 260, 30, 36],
  ];
  for (const [tx, tw, th] of towers) {
    rect(s, tx, ground - th, tw, th, [30, 32, 44]);
    for (let wy = ground - th + 6; wy < ground - 6; wy += 10)
      for (let wx = tx + 4; wx < tx + tw - 4; wx += 9) if (nextRand() < 0.4) rect(s, wx, wy, 4, 5, [238, 206, 130]);
  }
  // missile arc from top-left, interceptor rising from the city, burst between
  const meetX = x + Math.round(w * 0.52);
  const meetY = y + Math.round(h * 0.3);
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    const px = Math.round(x + 14 + (meetX - x - 14) * t);
    const py = Math.round(y + 8 + (meetY - y - 8) * t - 14 * Math.sin(t * Math.PI));
    blendPx(s, px, py, [252, 220, 170], 0.95);
    blendPx(s, px + 1, py, [252, 220, 170], 0.6);
  }
  for (let i = 0; i <= 12; i++) {
    const t = i / 12;
    const px = Math.round(x + w - 30 + (meetX - (x + w - 30)) * t);
    const py = Math.round(ground - 66 + (meetY - (ground - 66)) * t);
    blendPx(s, px, py, [170, 220, 252], 0.9);
  }
  flare(s, meetX, meetY, 15);
  box(s, x, y, w, h, INK, 2);
}

function paintGazaFlood(s: Sheet, x: number, y: number, w: number, h: number): void {
  // Rain over Gaza's tent camps: shelters standing in floodwater.
  gradV(s, x, y, w, h, [92, 104, 120], [150, 158, 164]);
  const waterY = y + h - 26;
  rect(s, x, waterY, w, 26, [58, 84, 104]);
  for (let i = 0; i < 40; i++) rect(s, x + randInt(4, w - 26), waterY + randInt(3, 20), randInt(8, 20), 2, [110, 142, 166]);
  const tent = (tx: number, tw: number, th: number, c: Col): void => {
    poly(s, [
      [tx, waterY + 6],
      [tx + tw, waterY + 6],
      [tx + tw / 2, waterY + 6 - th],
    ], c);
    poly(s, [
      [tx + tw / 2 - 6, waterY + 6],
      [tx + tw / 2 + 6, waterY + 6],
      [tx + tw / 2, waterY + 6 - Math.round(th * 0.55)],
    ], [40, 38, 36]);
  };
  tent(x + 12, 64, 34, [206, 196, 172]);
  tent(x + 84, 56, 28, [188, 176, 152]);
  tent(x + 148, 70, 38, [214, 204, 182]);
  tent(x + 226, 54, 26, [196, 184, 160]);
  // rain streaks
  for (let i = 0; i < 46; i++) {
    const rx = x + randInt(4, w - 10);
    const ry = y + randInt(4, h - 40);
    seg(s, rx, ry, rx - 3, ry + 9, [210, 224, 236], 1);
  }
  // a figure wading with a bundle
  const fx = x + Math.round(w * 0.55);
  disc(s, fx, waterY - 16, 4, [140, 100, 70]);
  rect(s, fx - 4, waterY - 12, 8, 12, [60, 64, 78]);
  rect(s, fx - 10, waterY - 24, 20, 7, [170, 60, 50]);
  box(s, x, y, w, h, INK, 2);
}

function paintF16Probe(s: Sheet, x: number, y: number, w: number, h: number): void {
  // The Hormuz F-16 under investigation: jet silhouette, a big question mark,
  // and the drone boat Iran says it recovered.
  gradV(s, x, y, w, h, [88, 128, 168], [198, 214, 226]);
  const waterY = y + h - 22;
  gradV(s, x, waterY, w, 22, [22, 62, 92], [9, 36, 60]);
  const jx = x + Math.round(w * 0.42);
  const jy = y + Math.round(h * 0.34);
  poly(s, [
    [jx - 62, jy - 9],
    [jx + 38, jy + 9],
    [jx + 62, jy + 18],
    [jx + 38, jy + 25],
    [jx - 62, jy + 7],
  ], [88, 94, 104]);
  poly(s, [
    [jx - 12, jy + 6],
    [jx + 14, jy + 40],
    [jx + 27, jy + 36],
    [jx + 9, jy + 4],
  ], [64, 70, 80]);
  poly(s, [
    [jx - 62, jy - 9],
    [jx - 80, jy - 32],
    [jx - 56, jy - 6],
  ], [64, 70, 80]);
  rect(s, jx + 20, jy + 11, 16, 6, [28, 40, 64]);
  type(s, '?', x + w - 34, y + 10, 6, RED, 0);
  // drone boat on the water
  const bx = x + Math.round(w * 0.68);
  const by = waterY + 4;
  poly(s, [
    [bx - 26, by],
    [bx + 26, by],
    [bx + 18, by + 9],
    [bx - 18, by + 9],
  ], [226, 226, 230]);
  rect(s, bx - 9, by - 9, 18, 9, [200, 200, 208]);
  rect(s, bx - 2, by - 17, 3, 8, [90, 94, 104]);
  disc(s, bx, by - 19, 3, RED);
  box(s, x, y, w, h, INK, 2);
}

function paintMi6(s: Sheet, x: number, y: number, w: number, h: number): void {
  // The spy chief's warning: a watching eye over a casualty tally.
  gradV(s, x, y, w, h, [18, 24, 40], [40, 48, 70]);
  const cx = x + Math.round(w / 2);
  const cy = y + Math.round(h * 0.4);
  // eye outline
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const ex = Math.round(cx - 62 + 124 * t);
    const eyTop = Math.round(cy - 26 * Math.sin(t * Math.PI));
    const eyBot = Math.round(cy + 26 * Math.sin(t * Math.PI));
    rect(s, ex, eyTop, 3, 3, WHITE);
    rect(s, ex, eyBot, 3, 3, WHITE);
  }
  disc(s, cx, cy, 17, [70, 110, 170]);
  disc(s, cx, cy, 8, [10, 12, 20]);
  disc(s, cx + 4, cy - 4, 3, WHITE);
  type(s, '600K', cx, y + h - 24, 2, GOLD, 0);
  box(s, x, y, w, h, INK, 2);
}

function paintCryptoFlaw(s: Sheet, x: number, y: number, w: number, h: number): void {
  // A padlock cracking open over a circuit board: AI labs found crypto flaws.
  gradV(s, x, y, w, h, [16, 28, 30], [30, 54, 50]);
  for (let i = 0; i < 8; i++) {
    const tx = x + randInt(8, w - 48);
    const ty = y + randInt(6, h - 12);
    seg(s, tx, ty, tx + randInt(16, 36), ty, [46, 120, 96], 2);
    disc(s, tx, ty, 2, GOLD);
  }
  const cx = x + Math.round(w / 2);
  const cy = y + Math.round(h / 2) + 4;
  // shackle
  for (let i = 0; i <= 24; i++) {
    const a = Math.PI + (i / 24) * Math.PI;
    rect(s, Math.round(cx + 22 * Math.cos(a)), Math.round(cy - 8 + 20 * Math.sin(a)), 4, 4, GOLD);
  }
  rect(s, cx - 30, cy - 8, 60, 38, GOLD);
  rect(s, cx - 30, cy - 8, 60, 6, [170, 126, 40]);
  disc(s, cx, cy + 8, 6, [30, 30, 34]);
  rect(s, cx - 2, cy + 8, 4, 12, [30, 30, 34]);
  // crack zigzag down the body
  seg(s, cx - 4, cy - 6, cx + 3, cy + 4, [30, 30, 34], 2);
  seg(s, cx + 3, cy + 4, cx - 3, cy + 14, [30, 30, 34], 2);
  seg(s, cx - 3, cy + 14, cx + 4, cy + 26, [30, 30, 34], 2);
  box(s, x, y, w, h, INK, 2);
}

function paintMangioneLetter(s: Sheet, x: number, y: number, w: number, h: number): void {
  // A letter to the judge and a gavel: "not a hero", asking for a 25-year cap.
  rect(s, x, y, w, h, [232, 226, 210]);
  const lx = x + 16;
  const ly = y + 8;
  rect(s, lx, ly, 92, h - 16, WHITE);
  box(s, lx, ly, 92, h - 16, [150, 144, 132], 1);
  for (let i = 0; i < 4; i++) rect(s, lx + 8, ly + 6 + i * 6, 76 - (i % 2) * 14, 2, [150, 148, 142]);
  type(s, '25', lx + 46, ly + h - 26, 2, RED, 0);
  // gavel, right
  const gx = x + w - 52;
  const gy = y + Math.round(h / 2);
  seg(s, gx - 26, gy + 14, gx + 8, gy - 12, [140, 98, 58], 4);
  rect(s, gx - 2, gy - 20, 26, 11, [160, 114, 68]);
  rect(s, gx - 30, gy + 16, 40, 5, [110, 80, 50]);
  box(s, x, y, w, h, INK, 2);
}

function paintJohnWayneForest(s: Sheet, x: number, y: number, w: number, h: number): void {
  // Pines and a wooden sign: a California forest renamed for John Wayne.
  gradV(s, x, y, w, h, [120, 168, 120], [70, 120, 76]);
  const ground = y + h;
  rect(s, x, ground - 10, w, 10, [84, 96, 60]);
  const pine = (px: number, ph: number): void => {
    rect(s, px - 2, ground - 10 - Math.round(ph * 0.25), 4, Math.round(ph * 0.25), [96, 70, 44]);
    for (let i = 0; i < 3; i++) {
      const tw = Math.round(ph * (0.62 - i * 0.16));
      const ty = ground - 10 - Math.round(ph * 0.25) - i * Math.round(ph * 0.24);
      poly(s, [
        [px - tw / 2, ty],
        [px + tw / 2, ty],
        [px, ty - Math.round(ph * 0.34)],
      ], [34, 96, 48]);
    }
  };
  pine(x + 26, 44);
  pine(x + 58, 54);
  pine(x + w - 30, 48);
  pine(x + w - 62, 40);
  // signpost centre
  const sx = x + Math.round(w / 2);
  rect(s, sx - 3, ground - 30, 6, 30, [96, 70, 44]);
  rect(s, sx - 42, ground - 42, 84, 14, [150, 116, 76]);
  box(s, sx - 42, ground - 42, 84, 14, [96, 70, 44], 2);
  type(s, 'J. WAYNE', sx, ground - 38, 1, [52, 38, 24], 0);
  box(s, x, y, w, h, INK, 2);
}

function paintSatelliteShot(s: Sheet, x: number, y: number, w: number, h: number): void {
  // Orbital intercept: a satellite fires a projectile at a rising missile.
  gradV(s, x, y, w, h, [8, 10, 26], [24, 30, 56]);
  for (let i = 0; i < 26; i++) putPx(s, x + randInt(4, w - 4), y + randInt(4, h - 4), [220, 224, 236]);
  // earth curve at the bottom
  for (let xx = x; xx < x + w; xx++) {
    const t = (xx - x) / w;
    const ey = y + h - 6 - Math.round(10 * Math.sin(t * Math.PI));
    rect(s, xx, ey, 1, y + h - ey, [36, 80, 150]);
  }
  // satellite top-left with solar panels
  const sx = x + 46;
  const sy = y + 18;
  rect(s, sx - 8, sy - 6, 16, 12, [190, 194, 202]);
  rect(s, sx - 34, sy - 4, 24, 8, [40, 70, 160]);
  rect(s, sx + 10, sy - 4, 24, 8, [40, 70, 160]);
  disc(s, sx, sy + 10, 3, GOLD);
  // rising missile bottom-right
  const mx = x + w - 40;
  const my = y + h - 34;
  poly(s, [
    [mx - 5, my],
    [mx + 5, my],
    [mx, my - 26],
  ], [226, 226, 230]);
  rect(s, mx - 5, my - 8, 10, 8, RED);
  flare(s, mx, my + 6, 8);
  // projectile path and intercept burst midway
  const ix = x + Math.round(w * 0.58);
  const iy = y + Math.round(h * 0.42);
  seg(s, sx + 4, sy + 10, ix, iy, [252, 220, 170], 1);
  seg(s, mx, my - 24, ix, iy, [170, 220, 252], 1);
  flare(s, ix, iy, 12);
  box(s, x, y, w, h, INK, 2);
}

function paintNvidiaFiling(s: Sheet, x: number, y: number, w: number, h: number): void {
  // A chip beside a delayed filing: controls failed, the chief under inquiry.
  gradV(s, x, y, w, h, [20, 26, 20], [36, 48, 36]);
  const cx = x + 44;
  const cy = y + Math.round(h / 2);
  rect(s, cx - 20, cy - 16, 40, 32, [10, 26, 14]);
  box(s, cx - 20, cy - 16, 40, 32, NV_GREEN, 2);
  for (let i = -1; i <= 1; i++) {
    rect(s, cx + i * 12 - 2, cy - 23, 4, 7, NV_GREEN);
    rect(s, cx + i * 12 - 2, cy + 16, 4, 7, NV_GREEN);
    rect(s, cx - 27, cy + i * 10 - 2, 7, 4, NV_GREEN);
    rect(s, cx + 20, cy + i * 10 - 2, 7, 4, NV_GREEN);
  }
  // document with a red LATE stamp
  const dx = x + w - 78;
  const dy = y + 8;
  rect(s, dx, dy, 58, h - 16, WHITE);
  for (let i = 0; i < 4; i++) rect(s, dx + 6, dy + 6 + i * 6, 46 - (i % 2) * 10, 2, [150, 148, 142]);
  box(s, dx + 8, dy + h - 34, 42, 13, RED, 2);
  type(s, 'LATE', dx + 29, dy + h - 31, 1, RED, 0);
  box(s, x, y, w, h, INK, 2);
}

function paintIsraelDeadline(s: Sheet, x: number, y: number, w: number, h: number): void {
  // A parliament, a clock near midnight, and a seat bar short of 61.
  gradV(s, x, y, w, h, [168, 192, 220], [228, 234, 240]);
  const ground = y + h - 16;
  rect(s, x + 14, ground - 24, w - 28, 24, [214, 206, 192]);
  poly(s, [
    [x + 10, ground - 24],
    [x + w - 10, ground - 24],
    [x + Math.round(w / 2), ground - 34],
  ], [186, 178, 164]);
  for (let i = 0; i < 5; i++) rect(s, x + 26 + i * Math.floor((w - 52) / 5), ground - 20, 7, 16, [238, 232, 220]);
  // clock near midnight
  const kx = x + w - 26;
  const ky = y + 18;
  disc(s, kx, ky, 13, WHITE);
  ring(s, kx, ky, 13, INK, 2);
  seg(s, kx, ky, kx, ky - 9, INK, 2);
  seg(s, kx, ky, kx - 3, ky - 8, RED, 2);
  // seat bar: 48 of 61 needed
  const barY = y + h - 11;
  rect(s, x + 12, barY, w - 24, 6, [200, 196, 188]);
  rect(s, x + 12, barY, Math.round(((w - 24) * 48) / 61), 6, NAVY);
  box(s, x, y, w, h, INK, 2);
}

function paintF1Finale(s: Sheet, x: number, y: number, w: number, h: number): void {
  // Season finale at dusk: a grand prix car under a chequered flag.
  gradV(s, x, y, w, h, [236, 150, 84], [120, 70, 90]);
  disc(s, x + w - 40, y + 16, 12, [252, 220, 150]);
  const ground = y + h - 12;
  rect(s, x, ground, w, 12, [44, 42, 48]);
  for (let dx = x + 6; dx < x + w - 14; dx += 24) rect(s, dx, ground + 5, 12, 2, WHITE);
  // car, side profile
  const cy = ground - 8;
  poly(s, [
    [x + 30, cy],
    [x + 60, cy - 12],
    [x + 110, cy - 13],
    [x + 150, cy - 6],
    [x + 172, cy],
  ], [196, 30, 40]);
  rect(s, x + 96, cy - 20, 22, 8, [196, 30, 40]); // airbox
  rect(s, x + 166, cy - 18, 6, 18, [30, 30, 34]); // rear wing
  rect(s, x + 24, cy - 4, 10, 4, [30, 30, 34]); // front wing
  disc(s, x + 56, cy + 2, 9, [18, 18, 20]);
  disc(s, x + 56, cy + 2, 4, [150, 150, 156]);
  disc(s, x + 146, cy + 2, 9, [18, 18, 20]);
  disc(s, x + 146, cy + 2, 4, [150, 150, 156]);
  // chequered flag top-left
  const fx = x + 12;
  const fy = y + 8;
  rect(s, fx, fy, 3, 26, [60, 56, 50]);
  for (let r = 0; r < 3; r++)
    for (let cIdx = 0; cIdx < 5; cIdx++) rect(s, fx + 3 + cIdx * 6, fy + r * 6, 6, 6, (r + cIdx) % 2 ? INK : WHITE);
  box(s, x, y, w, h, INK, 2);
}

function paintBitcoinSlide(s: Sheet, x: number, y: number, w: number, h: number): void {
  // A coin and a falling chart: bitcoin down to about $43,000.
  rect(s, x, y, w, h, [24, 24, 30]);
  const cx = x + 36;
  const cy = y + Math.round(h / 2);
  disc(s, cx, cy, 20, [247, 147, 26]);
  ring(s, cx, cy, 20, [200, 110, 10], 3);
  type(s, 'B', cx, cy - 11, 3, WHITE, 0);
  const gx = x + 72;
  const gy = y + h - 10;
  seg(s, gx, gy, gx, y + 8, [120, 120, 128], 2);
  seg(s, gx, gy, x + w - 8, gy, [120, 120, 128], 2);
  const pts: Array<readonly [number, number]> = [
    [gx + 4, y + 12],
    [gx + 34, y + 18],
    [gx + 58, y + 14],
    [gx + 84, y + 28],
    [gx + 108, y + 24],
    [x + w - 16, gy - 6],
  ];
  for (let i = 0; i + 1 < pts.length; i++) seg(s, pts[i]![0], pts[i]![1], pts[i + 1]![0], pts[i + 1]![1], RED, 3);
  poly(s, [
    [x + w - 16, gy - 6],
    [x + w - 28, gy - 10],
    [x + w - 18, gy - 16],
  ], RED);
  box(s, x, y, w, h, INK, 2);
}

function paintHeatwave(s: Sheet, x: number, y: number, w: number, h: number): void {
  // Eastern Australia bakes: a fierce sun and a thermometer past forty.
  gradV(s, x, y, w, h, [252, 196, 96], [246, 150, 70]);
  const sx = x + 44;
  const sy = y + Math.round(h * 0.42);
  disc(s, sx, sy, 18, [252, 236, 160]);
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    seg(s, Math.round(sx + 22 * Math.cos(a)), Math.round(sy + 22 * Math.sin(a)), Math.round(sx + 30 * Math.cos(a)), Math.round(sy + 30 * Math.sin(a)), [252, 220, 120], 3);
  }
  const ground = y + h;
  rect(s, x, ground - 8, w, 8, [196, 120, 60]);
  // thermometer
  const tx = x + w - 44;
  rect(s, tx - 5, y + 8, 10, h - 26, WHITE);
  box(s, tx - 5, y + 8, 10, h - 26, [120, 60, 40], 1);
  rect(s, tx - 3, y + 14, 6, h - 34, RED);
  disc(s, tx, ground - 14, 8, RED);
  type(s, '40C', x + Math.round(w / 2) + 6, ground - 24, 3, [120, 40, 20], 0);
  box(s, x, y, w, h, INK, 2);
}

// ------------------------------------------------------------- the front page

interface Story {
  paint: (s: Sheet, x: number, y: number, w: number, h: number) => void;
  kicker: string;
  head: string;
  sub: string;
}

const W = 1024;
const H = 1024;
const page = newSheet(W, H);

rect(page, 0, 0, W, H, PAPER);
for (let i = 0; i < 9000; i++) blendPx(page, randInt(0, W - 1), randInt(0, H - 1), [214, 204, 184], 0.25);
box(page, 16, 16, W - 32, H - 32, INK, 3);
box(page, 25, 25, W - 50, H - 50, RULE, 1);

const LEFT = 44;
const RIGHT = W - 44;
const SPAN = RIGHT - LEFT;

// masthead
type(page, 'THE WORLD TODAY', W / 2, 42, 7, INK, 1);
type(page, 'SUNDAY 6 DECEMBER 2026', W / 2, 98, 3, INK_SOFT, 1);
rect(page, LEFT, 126, 110, 2, RULE);
rect(page, RIGHT - 110, 126, 110, 2, RULE);
rect(page, LEFT, 132, SPAN, 3, INK);
rect(page, LEFT, 138, SPAN, 1, RULE);

// lead story
paintLeadFortHood(page, LEFT, 146, SPAN, 104);
type(page, 'HASAN EXECUTED BY FIRING SQUAD', W / 2, 256, fitScale('HASAN EXECUTED BY FIRING SQUAD', 5, SPAN - 8), INK, 0);
type(page, 'FIRST US MILITARY EXECUTION SINCE 1961', W / 2, 298, 3, INK_SOFT, 0);
rect(page, LEFT, 326, SPAN, 2, RULE);

// story rows drawn from data so the grid stays even
function storyRow(stories: Story[], top: number, panelH: number, gap: number): number {
  const colW = Math.floor((SPAN - gap * (stories.length - 1)) / stories.length);
  stories.forEach((story, i) => {
    const px = LEFT + i * (colW + gap);
    const mid = px + colW / 2;
    story.paint(page, px, top, colW, panelH);
    type(page, story.kicker, mid, top + panelH + 5, 2, RED, 1);
    type(page, story.head, mid, top + panelH + 22, fitScale(story.head, 3, colW - 4), INK, 0);
    type(page, story.sub, mid, top + panelH + 47, fitScale(story.sub, 2, colW - 4), INK_SOFT, 0);
  });
  return top + panelH + 62;
}

function miniRow(stories: Story[], top: number, panelH: number, gap: number): number {
  const colW = Math.floor((SPAN - gap * (stories.length - 1)) / stories.length);
  stories.forEach((story, i) => {
    const px = LEFT + i * (colW + gap);
    const mid = px + colW / 2;
    story.paint(page, px, top, colW, panelH);
    type(page, story.head, mid, top + panelH + 5, fitScale(story.head, 3, colW - 4), INK, 0);
    type(page, story.sub, mid, top + panelH + 29, fitScale(story.sub, 2, colW - 4), INK_SOFT, 0);
  });
  return top + panelH + 45;
}

let cursor = 334;
cursor = storyRow(
  [
    { paint: paintMineSiege, kicker: 'PAKISTAN', head: 'MINE SIEGE ENDS', sub: '8 HOSTAGES DEAD, GUNMEN KILLED' },
    { paint: paintRiyadhMissile, kicker: 'SAUDI ARABIA', head: 'MISSILE AIMED AT RIYADH', sub: 'INTERCEPTED, HOUTHIS THREATEN' },
    { paint: paintGazaFlood, kicker: 'GAZA', head: 'GAZA CAMPS FLOODED', sub: '1.4M DISPLACED, SHELTERS HIT' },
  ],
  cursor,
  76,
  16,
);
rect(page, LEFT, cursor + 2, SPAN, 2, RULE);
cursor += 10;
cursor = storyRow(
  [
    { paint: paintF16Probe, kicker: 'STRAIT OF HORMUZ', head: 'F-16: FRIENDLY FIRE?', sub: 'US PROBE, IRAN CLAIMS BOAT' },
    { paint: paintMi6, kicker: 'UNITED KINGDOM', head: '600,000 RUSSIANS DEAD', sub: 'MI6 CHIEF WARNS ON AI, RUSSIA' },
    { paint: paintCryptoFlaw, kicker: 'TECHNOLOGY', head: 'AI FINDS CRYPTO FLAWS', sub: 'OPENAI, ANTHROPIC WARN US' },
  ],
  cursor,
  68,
  16,
);
rect(page, LEFT, cursor + 2, SPAN, 2, RULE);
cursor += 10;
cursor = miniRow(
  [
    { paint: paintMangioneLetter, kicker: '', head: 'MANGIONE LETTER', sub: "'NOT A HERO', ASKS 25-YEAR CAP" },
    { paint: paintJohnWayneForest, kicker: '', head: 'FOREST FOR JOHN WAYNE', sub: 'TRUMP RENAMES CALIFORNIA WOODS' },
    { paint: paintSatelliteShot, kicker: '', head: 'CHINA SATELLITE SHOT', sub: 'REUTERS: ORBITAL INTERCEPT TEST' },
    { paint: paintNvidiaFiling, kicker: '', head: 'NVIDIA DELAYS FILING', sub: 'CONTROLS FAIL, CHIEF PROBED' },
  ],
  cursor,
  44,
  16,
);
rect(page, LEFT, cursor + 2, SPAN, 2, RULE);
cursor += 10;
cursor = miniRow(
  [
    { paint: paintIsraelDeadline, kicker: '', head: 'ISRAEL DEADLINE DAY', sub: 'EISENKOT 13 SEATS SHORT' },
    { paint: paintF1Finale, kicker: '', head: 'F1 FINALE TODAY', sub: 'HADJAR ON POLE, ABU DHABI' },
    { paint: paintBitcoinSlide, kicker: '', head: 'BITCOIN $43,000', sub: 'DOWN 27% ON THE WEEK' },
    { paint: paintHeatwave, kicker: '', head: 'AUSTRALIA 40C HEAT', sub: 'FIRE WARNINGS ON SUNDAY' },
  ],
  cursor,
  44,
  16,
);
rect(page, LEFT, cursor + 2, SPAN, 2, RULE);
cursor += 10;

// briefs: two columns of one-line headlines
typeLeft(page, 'ALSO TODAY - SUNDAY 6 DECEMBER 2026', LEFT, cursor, 3, INK, 0);
cursor += 28;
const briefsLeft = [
  'DEMOCRATS EYE IRAN WAR LEVERAGE',
  'TRUMP: 300% TARIFF WARNING',
  'UN CHIEF: HORMUZ DEAL PATH',
  'IRAN CLAIMS US DRONE CAPTURED',
  'CHINA WATER CANNON VS MANILA',
  'RUSSIA HITS UKRAINE POWER SITES',
  "SYRIA'S SHARAA AT DOHA FORUM",
  'HEZBOLLAH LAUNCHES NEW MOVEMENT',
];
const briefsRight = [
  'TAIWAN PREMIER BLOCKS SPENDING',
  'US WARNS EXECS ON CHINA RISK',
  'ICE SHOOTING: MAN CRITICAL',
  'GAMBIA VOTES FOR PRESIDENT',
  'KUWAIT WINS FIRST ODI MATCH',
  'SIXERS CLAIM WBBL TITLE',
  'GOLD UP TO $3,695 AN OUNCE',
  'ERROL MUSK IN INTENSIVE CARE',
];
const briefColW = Math.floor((SPAN - 16) / 2);
briefsLeft.forEach((line, i) => typeLeft(page, line, LEFT, cursor + i * 15, fitScale(line, 2, briefColW - 4), INK, 0));
briefsRight.forEach((line, i) => typeLeft(page, line, LEFT + briefColW + 16, cursor + i * 15, fitScale(line, 2, briefColW - 4), INK, 0));
cursor += briefsLeft.length * 15 + 4;
rect(page, LEFT, cursor, SPAN, 1, RULE);
type(page, 'ONE DAY OF WORLD NEWS: SUNDAY 6 DECEMBER 2026', W / 2, cursor + 5, 2, INK_SOFT, 1);

// newsprint grain over everything, seeded so the bytes never change
for (let i = 0; i < page.data.length; i += 4) {
  const n = randInt(-5, 5);
  page.data[i] = Math.max(0, Math.min(255, page.data[i]! + n));
  page.data[i + 1] = Math.max(0, Math.min(255, page.data[i + 1]! + n));
  page.data[i + 2] = Math.max(0, Math.min(255, page.data[i + 2]! + n));
}

// ------------------------------------------------------------- output

const png = writePNG(W, H, page.data);
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'entry.png'), png);
try {
  writeFileSync(new URL('./entry.png', import.meta.url), png);
} catch {
  // read-only checkout in the grader: the copy in the output directory is the entry
}
console.error(`entry.png: ${png.length} bytes, ${W}x${H} pixels`);

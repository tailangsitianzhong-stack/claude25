/**
 * 潮見ステージの設計データ (単位 m, x=東, z=南。北が上)。範囲 x:-2500..2500, z:-2000..2000
 * 設計案ページ (潮見ステージ 設計案) と同じ線形。峠の降り区間は探索で求めた結果を固定値にしている。
 * 道路の縦断 (標高) はここで決め、地形はあとで道路に合わせて整形する (terrain.ts)。
 */
import type { TowerSpec } from './tower';
import type { Promenade } from './extras';
import { catmull, clamp, cumLength, movingAverage, mulberry32, primLength, sstep, turtle, type P2, type Prim } from '../geom';
import { SECTIONS, sectionWidth, type RoadType } from '../scale';

export interface Bounds { x0: number; x1: number; z0: number; z1: number }
export const BOUNDS: Bounds = { x0: -2500, x1: 2500, z0: -2000, z1: 2000 };

const gauss = (x: number, c: number, s: number) => Math.exp(-((x - c) * (x - c)) / (2 * s * s));
function hash(ix: number, iz: number) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function vnoise(x: number, z: number) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz, u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz), b = hash(ix + 1, iz), c = hash(ix, iz + 1), d = hash(ix + 1, iz + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x: number, z: number) { let s = 0, a = 0.5, f = 1; for (let i = 0; i < 4; i++) { s += a * vnoise(x * f, z * f); f *= 2; a *= 0.5; } return s; }

/** 海岸線: 海は z < coastZ(x)。北西に岬、北東に湾 (港) */
export const coastZ = (x: number) => -1160 + 60 * Math.sin(x / 360 + 0.6) + 30 * Math.sin(x / 130 + 2) - 430 * gauss(x, -1800, 300) + 300 * gauss(x, 1500, 280) - 100 * gauss(x, 2350, 220);
const bump = (x: number, z: number, cx: number, cz: number, rx: number, rz: number, p: number) => p * Math.exp(-Math.pow(((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2, 1.15));

/** 整形前の自然な地形 (海は負) */
export function naturalHeight(x: number, z: number) {
  return terrainHeight(x, z, 880, 120, 16) + edgeMountains(x, z);
}

/** 地図の南西・南東の端の山 (湾岸高速がトンネルで抜ける) */
export function edgeMountains(x: number, z: number) {
  return bump(x, z, -2560, 1330, 480, 520, 130) + bump(x, z, 2560, 1300, 470, 500, 120);
}

/**
 * 街路の高さ (造成後の街): 神社の丘はなだらかに均し (σ 120→156 m)、盆地は街の端 (|x| ≤ 960) まで平ら。
 * 1つの面から取るので、街路どうしの交差点で高さが必ず一致する
 */
export function townGrade(x: number, z: number) {
  return terrainHeight(x, z, 960, 156, 16 * (120 * 120) / (156 * 156));
}

function terrainHeight(x: number, z: number, flatTo: number, hillR: number, hillH: number) {
  const d = z - coastZ(x);
  if (d < 0) return -Math.min(45, -d * 0.09);
  let h = Math.min(18, d * 0.03);
  const far = sstep(flatTo, 1250, Math.abs(x));                    // 街の盆地は平ら
  if (far > 0) {
    let m = bump(x, z, -1950, -260, 880, 1050, 215) + bump(x, z, 1950, -320, 820, 980, 190) + bump(x, z, -1780, -1330, 380, 320, 60);
    m += 55 * sstep(1180, 2000, z) * (0.55 + fbm(x / 400, z / 400));
    h += m * far * (0.82 + 0.3 * fbm(x / 260 + 7, z / 260));
  }
  h += hillH * Math.exp(-(((x + 700) / hillR) ** 2 + ((z + 470) / hillR) ** 2));  // 神社の丘
  return h;
}

export interface RoadDef {
  id: string;
  name: string;
  type: RoadType;
  pts: P2[];
  hs: number[];
  /** 構造 (点ごと): 0 = 土工 (切土・盛土), 1 = トンネル, 2 = 高架・橋 */
  struct?: Uint8Array;
}

export interface Poi { name: string; x: number; z: number; kind: string; desc: string }
/**
 * 敷地。use があれば 建物は建てず 地面 (灰色) だけ: path = 路地、parking = 駐車場、yard = 校庭・広場。
 * kind / floors (> 0) / shop があれば その建物にする (なければ 区域から決める)
 */
export interface Lot {
  x: number; z: number; w: number; d: number; floors: number; zone: Zone;
  use?: 'path' | 'parking' | 'yard';
  kind?: 'office' | 'house' | 'apartment' | 'old';
  shop?: boolean;
  /** 超高層 (C4): 敷地は台座の外形 */
  tower?: TowerSpec;
}
export type Zone = 'cbd' | 'mixed' | 'res' | 'old';

/**
 * 水の流れ (F1)。点は 上流 → 下流。
 *  river: 大きな川 (潮見川) / stream: 小さな川 (南川) / canal: 用水路 (コンクリートの U 字) / ditch: 小さな水路
 * from: 上流端が どの水路の何番目の点から分かれるか、into: 下流端が どこへ流れ込むか
 */
export type WaterKind = 'river' | 'stream' | 'canal' | 'ditch';
export interface WaterLink { id: string; k: number }
export interface Waterway { id: string; name: string; kind: WaterKind; pts: P2[]; from?: WaterLink; into?: WaterLink }
/** 溜池 (楕円)。from: 流れ込む水路 */
export interface Pond { id: string; name: string; x: number; z: number; rx: number; rz: number; rot: number; from: string }
/** 木を必ず茂らせる所 (中洲の林など) */
export interface Grove { x: number; z: number; r: number; /** 木を立てない 丸 (祠のまわり) */ open?: { x: number; z: number; r: number }; /** 濃さ (既定 0.9) */ d?: number }

export interface TownLayout {
  roads: RoadDef[];
  /** 潮見川 (= waterways[0].pts) */
  river: P2[];
  waterways: Waterway[];
  ponds: Pond[];
  groves: Grove[];
  /** 歩行者天国 (C5)。街区の割り付けが入れる */
  promenades?: Promenade[];
  rail: P2[];
  town: { x0: number; x1: number; z0: number; z1: number; cell: number; cbd: P2 };
  lots: Lot[];
  pois: Poi[];
  start: { x: number; z: number; heading: number };
  interchanges: Interchange[];
}

const STEP = 2;
/** 線路の通る街区 (z の範囲)。街路はここで切る */
export const RAIL_BLOCK = [240, 360] as const;
/** 大通りの跨線橋: 持ち上げ h [m]、上りの区間 z0→z1、下りの区間 z2→z3 */
export const OVERPASS = { h: 7.9, z0: 126, z1: 252, z2: 342, z3: 476 };          // 道路の中心線の間隔 [m]

/**
 * 縦断を自動で決める: 自然地形を平滑化 → 固定点に合わせる → 勾配の上限で削る、を数回繰り返す
 */
export function autoProfile(pts: P2[], opts: { window: number; gmax: number; fixed: { i: number; h: number }[]; minH?: number; base?: (x: number, z: number) => number }) {
  const cum = cumLength(pts), n = pts.length, ds = cum[n - 1] / (n - 1), g = opts.gmax, base = opts.base ?? naturalHeight;
  let h = pts.map(([x, z]) => Math.max(opts.minH ?? -1e9, base(x, z)));
  h = movingAverage(h, Math.round(opts.window / 2 / ds));
  // 固定点から勾配の上限で広がる「通ってよい高さの帯」
  const lo = new Float64Array(n).fill(-1e9), up = new Float64Array(n).fill(1e9);
  for (const f of opts.fixed) for (let i = 0; i < n; i++) {
    const d = Math.abs(cum[i] - cum[f.i]) * g;
    lo[i] = Math.max(lo[i], f.h - d); up[i] = Math.min(up[i], f.h + d);
  }
  for (let i = 0; i < n; i++) if (lo[i] > up[i]) lo[i] = up[i] = (lo[i] + up[i]) / 2;
  // 帯の中で、隣との差を勾配の上限以内に (前から・後ろから)
  h[0] = clamp(h[0], lo[0], up[0]);
  for (let i = 1; i < n; i++) h[i] = clamp(h[i], Math.max(lo[i], h[i - 1] - g * ds), Math.min(up[i], h[i - 1] + g * ds));
  for (let i = n - 2; i >= 0; i--) h[i] = clamp(h[i], Math.max(lo[i], h[i + 1] - g * ds), Math.min(up[i], h[i + 1] + g * ds));
  h = movingAverage(h, Math.round(15 / ds));     // 縦断曲線 (勾配の折れを丸める)
  // 平滑化で固定点からわずかにずれた分を、近く (30 m) だけで戻す
  for (const f of opts.fixed) {
    const d = f.h - h[f.i];
    for (let i = 0; i < n; i++) { const w = 1 - sstep(0, 30, Math.abs(cum[i] - cum[f.i])); if (w > 0) h[i] += d * w; }
  }
  return h;
}

export function nearestIndex(pts: P2[], p: P2, xOnly = false) {
  let b = Infinity, bi = 0;
  pts.forEach((q, i) => { const d = (q[0] - p[0]) ** 2 + (xOnly ? 0 : (q[1] - p[1]) ** 2); if (d < b) { b = d; bi = i; } });
  return bi;
}

// 峠: 登り (手設計) + 降りの終盤 (海岸線ロードに合流するよう探索した結果)
const W_UP: Prim[] = (() => {
  const up: Prim[] = [['S', 60, 2], ['C', 70, 28, 3], ['S', 70, 4], ['C', 60, -28, 5], ['S', 60, 6], ['C', 60, 70, 6]];
  // 5・6 本目の直線は 40 m ずつ短くして、5 番目のヘアピンを頂上付近の道路から離す (終点の位置は変わらない)
  [210, 230, 250, 230, 210, 180].forEach((L, i) => { up.push(['S', L, 6.2]); up.push(['C', 22, i % 2 === 0 ? -180 : 180, 4]); });
  up.push(['S', 160, 6], ['C', 70, 30, 5], ['S', 110, 3], ['C', 60, -40, 2], ['S', 90, 0]);
  [190, 170, 190, 170, 190].forEach((L, i) => { up.push(['S', L, -6]); up.push(['C', 28, i % 2 === 0 ? 180 : -180, -4]); });
  return up;
})();
const W_TAIL: Prim[] = [['S', 127.846099, 0], ['C', 98.844773, -109.08344, 0], ['S', 150.142758, 0], ['C', 155.926007, -82.848094, 0], ['S', 316.555067, 0], ['C', 184.574744, 58.917712, 0], ['S', 30, 0]];
const E_UP: Prim[] = (() => {
  const up: Prim[] = [['S', 200, 2], ['C', 110, -75, 4]];
  [280, 300, 280, 300, 280].forEach((L, i) => { up.push(['S', L, 4.6]); if (i < 4) up.push(['C', 50, i % 2 === 0 ? 180 : -180, 3.5]); });
  return up;
})();
const E_TAIL: Prim[] = [['S', 307.148729, 0], ['C', 102.07045, 40.891936, 0], ['S', 195.620522, 0], ['C', 187.156052, -82.701963, 0], ['S', 233.639194, 0], ['C', 117.642518, 27.290327, 0], ['S', 30, 0]];

const TOUGE_BASE = 24;   // 峠の起点 (麓の交差点) の標高

function touge(start: P2, th: number, up: Prim[], tail: Prim[], hEnd: number) {
  const t0 = turtle(start[0], start[1], th, up, 4);
  const hTop = TOUGE_BASE + t0.hs[t0.hs.length - 1];
  const g = (-(hTop - hEnd) / primLength(tail)) * 100;
  const all: Prim[] = up.concat(tail.map((p) => (p[0] === 'S' ? ['S', p[1], g] : ['C', p[1], p[2], g]) as Prim));
  const t = turtle(start[0], start[1], th, all, 4);
  // 4 m 間隔の線形を、曲線のまま 2 m 間隔に取り直す (高さは位置で補間)
  const cum = cumLength(t.pts), pts = catmull(t.pts, STEP), cum2 = cumLength(pts);
  const scale = cum[cum.length - 1] / cum2[cum2.length - 1];
  let j = 0;
  const hs = cum2.map((s0) => {
    const s = s0 * scale;
    while (j < cum.length - 2 && cum[j + 1] < s) j++;
    const u = clamp((s - cum[j]) / (cum[j + 1] - cum[j] || 1), 0, 1);
    return TOUGE_BASE + t.hs[j] + (t.hs[j + 1] - t.hs[j]) * u;
  });
  return { pts, hs };
}

/** 湾岸高速の高架の持ち上げ量 [m] と範囲 (x) */
const EXP_LIFT = 8.5;
const viaductW = (x: number) => sstep(-1080, -760, x) * (1 - sstep(940, 1260, x));

/**
 * 構造の判定: 自然地形より 10 m 以上低ければトンネル (地図の端の山)、5 m 以上高ければ高架。
 * 短い区間 (トンネル 60 m 未満・高架 40 m 未満) は土工のまま
 */
export function structOf(pts: P2[], hs: number[], natural: (x: number, z: number) => number = naturalHeight) {
  const n = pts.length, st = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const d = natural(pts[i][0], pts[i][1]) - hs[i];
    st[i] = d > 10 ? 1 : d < -5 ? 2 : 0;
  }
  const cum = cumLength(pts);
  for (const [kind, minLen] of [[1, 60], [2, 40]] as const) {
    let i = 0;
    while (i < n) {
      if (st[i] !== kind) { i++; continue; }
      let j = i; while (j < n && st[j] === kind) j++;
      if (cum[j - 1] - cum[i] < minLen) for (let k = i; k < j; k++) st[k] = 0;
      i = j;
    }
  }
  return st;
}


/**
 * トランペット型の IC (左側通行)。高速は x の増える向きが東行き (北側の車線)、本線から見て
 * 交わる道路 (取付道路) は北から来る。
 *
 * 高速に沿った局所座標 (a = 高速の延長方向、b = 東行きの左 = 北向きの法線) で線形を作り、
 * 高速の実際の中心線に巻き付けて世界座標にする (平行な区間が本線と正確に並ぶ)。
 *
 *          取付道路 (2車線)
 *               │
 *     B ────╮   │   ╭──── A        A: 取付道路 → 東行き (北側で左折して合流)
 *  ═════════╪═══╪═══╪═════════    B: 東行き → 取付道路 (北側で分流して左折)
 *  ═════════════╪═══╪═════════    C: 取付道路 → 西行き (本線を越え、ループの外側を回って合流)
 *   C ──╮  ╭─D──╯   │             D: 西行き → 取付道路 (分流してループで 270° 左折し、本線を越える)
 *        ╰─╯ (ループ)│
 *
 * 取付道路の端 (b = FORK) で C (南行き) と D (北行き) に分かれ、2本とも本線と立体交差する。
 * 高速が高架なら下を、切土なら上を通る (stemLevel で決まる)。
 */
export const IC = {
  lo: 1.625,            // 取付道路 (連絡道の断面) の車線の中心
  fork: 40,             // 取付道路が C と D に分かれる位置 (本線の中心から)
  rAB: 120,             // A・B の左折の半径
  rLoop: 50,            // D のループの半径
  par: 140,             // 加速・減速車線 (本線と平行) の長さ
  tapR: 352, tapDeg: 5.7, // 本線の外側車線へのすりつけ (反向曲線)
  accel: 15.0,          // 加速・減速車線の中心 (本線の中心から。外側車線の外)
  outer: 11.5,          // 本線の外側車線の中心
};

export interface Interchange {
  id: string; name: string;
  /** 本線上の中心 (a = 0) の位置 */
  s: number; x: number; z: number;
  /** 局所座標 → 世界座標 */
  map: (a: number, b: number) => P2;
  ramps: string[];
  stemLevel: number;
  /** A・B が取付道路につながる位置のうち遠い方 (b) */
  junction: number;
}

export function buildTrumpet(id: string, name: string, expPts: P2[], expHs: number[], xc: number, stemLevel: number, opt: { at?: P2; dirs?: [string, string] } = {}) {
  const cum = cumLength(expPts), n = expPts.length;
  const ic = opt.at ? nearestIndex(expPts, opt.at) : nearestIndex(expPts, [xc, expPts[0][1]] as P2, true), s0 = cum[ic];
  const [E, W] = opt.dirs ?? ['東行き', '西行き'];
  const at = (s: number) => {
    let k = 0, hi = n - 1;
    while (hi - k > 1) { const m = (k + hi) >> 1; if (cum[m] <= s) k = m; else hi = m; }
    const u = clamp((s - cum[k]) / (cum[k + 1] - cum[k] || 1), 0, 1);
    const tx = expPts[k + 1][0] - expPts[k][0], tz = expPts[k + 1][1] - expPts[k][1], tl = Math.hypot(tx, tz) || 1;
    return { x: expPts[k][0] + tx * u, z: expPts[k][1] + tz * u, tx: tx / tl, tz: tz / tl, h: expHs[k] + (expHs[k + 1] - expHs[k]) * u };
  };
  const map = (a: number, b: number): P2 => { const p = at(s0 + a); return [p.x + p.tz * b, p.z - p.tx * b]; };
  const expH = (a: number) => at(s0 + a).h;
  const tl = 2 * IC.tapR * Math.sin(IC.tapDeg * Math.PI / 180);
  const D2R = Math.PI / 180;
  type Seg = { prims: Prim[]; a: number; b: number; th: number };
  const make = (sg: Seg) => {
    const t = turtle(sg.a, sg.b, sg.th * D2R, sg.prims, 2);
    return { local: t.pts, pts: t.pts.map(([a, b]) => map(a, b)) };
  };
  // 高さ: 決めた2点の間を (なだらかな S 字 35% + 直線 65%) でつなぐ
  const blend = (s: number, s1: number, s2: number) => { const u = clamp((s - s1) / (s2 - s1), 0, 1); return 0.35 * u * u * (3 - 2 * u) + 0.65 * u; };
  const ramps: RoadDef[] = [];
  const { lo, fork, rAB, rLoop, par } = IC;
  const taperIn: Prim[] = [['C', IC.tapR, -IC.tapDeg, 0], ['C', IC.tapR, IC.tapDeg, 0]];    // 右へ寄せる (外 → 本線)
  const taperOut: Prim[] = [['C', IC.tapR, IC.tapDeg, 0], ['C', IC.tapR, -IC.tapDeg, 0]];   // 左へ寄せる (本線 → 外)
  const add = (rid: string, rname: string, r: { local: P2[]; pts: P2[] }, hOf: (s: number, a: number) => number) => {
    const cl = cumLength(r.local);      // 局所座標での長さ (半径・長さの設計値どおり)
    const hs = movingAverage(r.pts.map((_, i) => hOf(cl[i], r.local[i][0])), 6);
    ramps.push({ id: rid, name: rname, type: 'ramp', pts: r.pts, hs });
  };
  // A・B の左折の半径: 取付道路と本線の高さの差を、勾配 6% 程度で上り下りできる長さにする (120 m 以上)
  // 取付道路の舗装から離れるまでの長さ (中心線どうしが 8 m 離れるまで。そこまでは取付道路と同じ高さ)
  const free = (r: number) => r * Math.acos(1 - 8 / r) + 8;
  const radius = (side: number) => {
    let r = rAB;
    for (let it = 0; it < 3; it++) {
      const dh = Math.abs(stemLevel - expH(side * (lo + r)));
      r = Math.max(rAB, Math.min(280, (dh * 1.2 / 0.056 + free(r) + 25) / (Math.PI / 2)));
    }
    return r;
  };
  const rA = radius(1), rB = radius(-1), jA = 15 + rA, jB = 15 + rB;
  // A: 取付道路 (南行き) → 東行き
  {
    const r = make({ a: lo, b: jA, th: -90, prims: [['C', rA, 90, 0], ['S', par, 0], ...taperIn] });
    const sArc = rA * Math.PI / 2;
    add(`${id}-a`, `${name} ${E}入口`, r, (s, a) => stemLevel + (expH(a) - stemLevel) * blend(s, free(rA), sArc - 25));
  }
  // B: 東行き → 取付道路
  {
    const a0 = -lo - rB - par - tl;
    const r = make({ a: a0, b: IC.outer, th: 0, prims: [...taperOut, ['S', par, 0], ['C', rB, 90, 0]] });
    const L = tl + par + rB * Math.PI / 2;
    add(`${id}-b`, `${name} ${E}出口`, r, (s, a) => expH(a) + (stemLevel - expH(a)) * blend(s, tl + par + 25, L - free(rB)));
  }
  // D: 西行き → 取付道路 (ループ)。ループの終わりで取付道路の高さになり、まっすぐ北へ本線を越える
  const aD = -3.5, e = aD - rLoop;
  {
    const parD = 140, a0 = e + parD + tl, shift = -IC.lo - aD, len = fork + 20;
    const th = 2 * Math.atan(shift / len) / D2R, R = len / (2 * Math.sin(th * D2R));
    const r = make({ a: a0, b: -IC.outer, th: 180, prims: [...taperOut, ['S', parD, 0], ['C', rLoop, 270, 0], ['S', IC.accel + rLoop - 20, 0], ['C', R, -th, 0], ['C', R, th, 0]] });
    const s1 = tl + parD, s2 = s1 + rLoop * Math.PI * 1.5;
    add(`${id}-d`, `${name} ${W}出口`, r, (s, a) => expH(a) + (stemLevel - expH(a)) * blend(s, s1, s2));
  }
  // C: 取付道路 → 西行き。本線を越えてから、ループの外側を半周して合流
  {
    const aC = 7, len = fork + 20, shift = aC - lo;
    const th = 2 * Math.atan(shift / len) / D2R, R = len / (2 * Math.sin(th * D2R));
    const rC = aC - e, rM = 50;
    const r = make({ a: lo, b: fork, th: -90, prims: [['C', R, th, 0], ['C', R, -th, 0], ['S', -20 + IC.accel + rLoop, 0], ['C', rC, -180, 0], ['C', rM, 90, 0], ['S', par, 0], ...taperIn] });
    const s1 = len + 25, s2 = len + (rLoop - 5) + rC * Math.PI + rM * Math.PI / 2;
    add(`${id}-c`, `${name} ${W}入口`, r, (s, a) => stemLevel + (expH(a) - stemLevel) * blend(s, s1, s2));
  }
  const p0 = at(s0);
  const def: Interchange = { id, name, s: s0, x: p0.x, z: p0.z, map, ramps: ramps.map((r) => r.id), stemLevel, junction: Math.max(jA, jB) };
  return { def, ramps, map };
}

/**
 * 立体交差の構造: ランプが他の道路の上を LEVEL 以上高く通る所 (前後 12 m) と、地面より 5 m 以上高い所は高架。
 * 短い区間 (40 m 未満) は土工のまま
 */
export function rampStruct(r: RoadDef, others: RoadDef[], natural: (x: number, z: number) => number = naturalHeight, rampsNotFill = false) {
  const n = r.pts.length, st = new Uint8Array(n), fill = new Uint8Array(n);
  // 道路ごとの範囲 (離れた道路は 点を見ない)
  const box = new Map(others.map((o) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of o.pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    return [o, [x0, x1, z0, z1]] as const;
  }));
  for (let i = 0; i < n; i++) {
    const [x, z] = r.pts[i];
    let high = r.hs[i] - natural(x, z) > 5, over = false, onFill = false;
    for (const o of others) {
      if (o === r) continue;
      const sec = SECTIONS[o.type];   // 舗装の半幅 (幹線・補助幹線は 4.5 m より広い)
      const hw = Math.max(o.type === 'expressway' ? 15.75 : o.type === 'ramp' ? 3 : o.type === 'boulevard' ? 17.5 : 4.5, sec ? sectionWidth(sec) / 2 : 0);
      const b = box.get(o)!, m = hw + 12;
      if (x < b[0] - m || x > b[1] + m || z < b[2] - m || z > b[3] + m) continue;
      for (let k = 0; k < o.pts.length; k += 2) {
        const d = Math.hypot(o.pts[k][0] - x, o.pts[k][1] - z);
        if (d < hw + 12 && r.hs[i] - o.hs[k] > 3.5) over = true;
        // 同じ高さの土工の道路と重なる所 (取付道路との分岐・合流) は土工
        // rampsNotFill: 並んで走る ほかのランプは 土工の理由にしない (2 本の高いループが 互いを盛土にしあう)
        if (d < hw + 12 && Math.abs(r.hs[i] - o.hs[k]) < 1.5 && !(o.struct && o.struct[k]) && !(rampsNotFill && o.type === 'ramp')) onFill = true;
      }
    }
    if (over || (high && !onFill)) st[i] = 2;
    if (onFill && !over) fill[i] = 1;
  }
  const cum = cumLength(r.pts);
  // 高架にはさまれた短い土工 (60 m 未満) は高架に、短い高架 (40 m 未満) は土工に
  for (const [kind, minLen, to] of [[0, 60, 2], [2, 40, 0]] as const) {
    let i = 0;
    while (i < n) {
      if (st[i] !== kind) { i++; continue; }
      let j = i; while (j < n && st[j] === kind) j++;
      const inner = kind === 2 || (i > 0 && j < n);
      if (inner && cum[j - 1] - cum[i] < minLen) for (let k = i; k < j; k++) if (!(kind === 0 && fill[k])) st[k] = to;
      i = j;
    }
  }
  return st;
}

export function buildTownLayout(): TownLayout {
  const roads: RoadDef[] = [];
  const add = (r: RoadDef) => { roads.push(r); return r; };

  // ---- 峠 ----
  const W_START: P2 = [-1100, 140], E_START: P2 = [1100, 150];
  const wt = touge(W_START, Math.PI, W_UP, W_TAIL, 24);
  const et = touge(E_START, 0, E_UP, E_TAIL, 26);
  add({ id: 'wtouge', name: '西峠', type: 'touge', ...wt });
  add({ id: 'etouge', name: '東峠', type: 'touge-wide', ...et });
  const wE = wt.pts[wt.pts.length - 1], eE = et.pts[et.pts.length - 1];

  // ---- 海岸線ロード: 岬の灯台 → 西峠との交差 → 浜 → 東峠の終点 ----
  const coastRoadZ = (x: number) => coastZ(x) + 130;
  {
    const P: P2[] = [];
    for (let x = -1790; x <= 2150; x += 140) {
      if (Math.abs(x - wE[0]) < 90 || Math.abs(x - eE[0]) < 90) continue;
      P.push([x, coastRoadZ(x)]);
    }
    P.push([wE[0], wE[1]], [eE[0], eE[1]]);
    P.sort((p, q) => p[0] - q[0]);
    const end = P.findIndex((p) => p[0] === eE[0]);
    const pts = catmull(P.slice(0, end + 1), STEP);
    const iW = nearestIndex(pts, wE), iA = nearestIndex(pts, [0, coastRoadZ(0)]);
    const fixed = [{ i: iW, h: wt.hs[wt.hs.length - 1] }, { i: pts.length - 1, h: et.hs[et.hs.length - 1] }];
    // 中央大通りとの交差は大通り (自然地形どおり) の高さ
    fixed.push({ i: iA, h: naturalHeight(pts[iA][0], pts[iA][1]) });
    add({ id: 'coast', name: '海岸線ロード', type: 'coast', pts, hs: autoProfile(pts, { window: 160, gmax: 0.065, fixed, minH: 3 }) });
  }

  // ---- 湾岸高速 (東西) ----
  const expPts = catmull([[-2480, 1260], [-2050, 1400], [-1550, 1520], [-1050, 1610], [-520, 1580], [0, 1510], [520, 1500], [1020, 1580], [1520, 1630], [2020, 1530], [2480, 1380]], STEP);
  {
    // 縦断は両端の山を無視して決める (山の中はトンネル)。街の南 (x −760〜940) は 8.5 m 持ち上げて高架にする
    const base = (x: number, z: number) => naturalHeight(x, z) - edgeMountains(x, z);
    const i0 = nearestIndex(expPts, [0, 1510]);
    const hs = autoProfile(expPts, { window: 400, gmax: 0.036, base, fixed: [{ i: i0, h: base(expPts[i0][0], expPts[i0][1]) }] });
    for (let i = 0; i < hs.length; i++) hs[i] += EXP_LIFT * viaductW(expPts[i][0]);
    const struct = structOf(expPts, hs);
    add({ id: 'exp', name: '湾岸高速', type: 'expressway', pts: expPts, hs, struct });
  }
  const exp = roads.find((q) => q.id === 'exp')!;

  // ---- IC (トランペット型)。潮見ICは高架の高速の下を、西IC・東ICは切土の高速の上を取付道路が通る ----
  const interchanges: Interchange[] = [];
  const rampDefs: RoadDef[] = [];
  const trumpet = (id: string, name: string, x: number, level: (expH: number, nat: number) => number) => {
    const i = nearestIndex(expPts, [x, 0], true);
    const t = buildTrumpet(id, name, expPts, exp.hs, x, level(exp.hs[i], naturalHeight(expPts[i][0], expPts[i][1])));
    interchanges.push(t.def); rampDefs.push(...t.ramps);
    return t;
  };
  const shiomi = trumpet('ic0', '潮見IC', 0, (_e, nat) => nat);
  const west = trumpet('icw', '西IC', -1250, (e) => e + 7.0);
  const east = trumpet('ice', '東IC', 1300, (e) => e + 7.0);

  // ---- 中央大通り (南北): 浜から潮見ICの手前まで。その先は2車線の取付道路 ----
  {
    const z0 = coastZ(0) + 70, zA = 1080;
    const pts: P2[] = [];
    for (let z = z0; z <= zA + 0.01; z += STEP) pts.push([0, z]);
    // 跨線橋 (B1): 線路と その両隣の東西の道 (z 240 の補助幹線・z 360 の街路) を まとめて越える。
    // z 120・480 の交差点は 地面の高さのまま。勾配 約 6% (道路構造令の特例値の内)、角は 24 m の移動平均で丸める
    const lift = pts.map(([, z]) => OVERPASS.h * Math.min(1, Math.max(0, (z - OVERPASS.z0) / (OVERPASS.z1 - OVERPASS.z0)), Math.max(0, (OVERPASS.z3 - z) / (OVERPASS.z3 - OVERPASS.z2))));
    const W = 6;   // ±12 m
    const sm = lift.map((_, i) => { let a = 0, c = 0; for (let k = Math.max(0, i - W); k <= Math.min(lift.length - 1, i + W); k++) { a += lift[k]; c++; } return a / c; });
    const hs = pts.map(([x, z], i) => naturalHeight(x, z) + sm[i]);
    const struct = new Uint8Array(pts.length).map((_, i) => (sm[i] > 0.8 ? 2 : 0));
    add({ id: 'avenue', name: '中央大通り', type: 'avenue', pts, hs, struct });
    const m = shiomi.map, JB = shiomi.def.junction;
    const st = catmull([[0, zA - 14], [0, zA - 4], m(0, JB + 40), m(0, JB), m(0, IC.fork)], STEP);
    add({ id: 'ic0-stem', name: '潮見IC 取付道路', type: 'link', pts: st, hs: st.map(([x, z]) => naturalHeight(x, z)) });
  }

  // ---- 連絡道 (西IC・東IC ↔ 峠の麓) と、街から峠の麓への接続路 ----
  {
    const link = (rid: string, rname: string, t: typeof west, via: P2[], end: P2) => {
      const m = t.map, lv = t.def.stemLevel, JB = t.def.junction;
      const pts = catmull([m(0, IC.fork), m(0, JB), m(0, JB + 80), ...via, end], STEP);
      // 取付道路 (分岐から A・B の取り付きの先まで) は平ら
      const iJ = nearestIndex(pts, m(0, JB + 80)), fixed = [{ i: pts.length - 1, h: TOUGE_BASE }];
      for (let i = 0; i <= iJ; i += 5) fixed.push({ i, h: lv });
      add({ id: rid, name: rname, type: 'link', pts, hs: autoProfile(pts, { window: 400, gmax: 0.06, fixed }) });
    };
    link('wlink', '西連絡道', west, [[-1228, 1020], [-1240, 700], [-1180, 330]], W_START);
    link('elink', '東連絡道', east, [[1330, 1200], [1250, 700], [1180, 330]], E_START);
    const wc = catmull([[-960, 120], [-1000, 121], [-1060, 136], W_START], STEP);
    add({ id: 'wconn', name: '西峠入口', type: 'touge-wide', pts: wc, hs: autoProfile(wc, { window: 40, gmax: 0.08, fixed: [{ i: 0, h: townGrade(-960, 120) }, { i: wc.length - 1, h: TOUGE_BASE }] }) });
    const ec = catmull([[960, 120], [1000, 121], [1060, 147], E_START], STEP);
    add({ id: 'econn', name: '東峠入口', type: 'touge-wide', pts: ec, hs: autoProfile(ec, { window: 40, gmax: 0.08, fixed: [{ i: 0, h: townGrade(960, 120) }, { i: ec.length - 1, h: TOUGE_BASE }] }) });
  }
  // ランプは取付道路より後に足す (同じ順位のとき、交差点の高さは先の道路に合わせる)
  for (const r of rampDefs) r.struct = rampStruct(r, [...roads, ...rampDefs]);
  for (const r of rampDefs) add(r);

  // ---- 街 (120 m 格子) ----
  const town = { x0: -960, x1: 960, z0: -840, z1: 840, cell: 120, cbd: [60, -100] as P2 };
  const line = (id: string, name: string, type: RoadType, a: P2, b: P2) => {
    // まっすぐな街路は 12 m 間隔。ただし交差点の舗装幅の中は 3 m 間隔にして、
    // 交わる道路の路面にそろえられるようにする
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ax = Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]) ? 0 : 1;
    const ts = new Set<number>();
    const n = Math.max(1, Math.round(L / 12));
    for (let k = 0; k <= n; k++) ts.add(+(L * k / n).toFixed(3));
    for (let c = Math.ceil(Math.min(a[ax], b[ax]) / town.cell) * town.cell; c <= Math.max(a[ax], b[ax]); c += town.cell) {
      const t = Math.abs(c - a[ax]);
      for (const d of [-6, -3, 0, 3, 6]) if (t + d > 0 && t + d < L) ts.add(+(t + d).toFixed(3));
    }
    const tl = [...ts].sort((p, q) => p - q).filter((t, i, A) => i === 0 || t - A[i - 1] > 0.5);
    const pts: P2[] = tl.map((t) => [a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L]);
    return add({ id, name, type, pts, hs: pts.map(([x, z]) => townGrade(x, z)) });
  };
  const coast = roads.find((r) => r.id === 'coast')!;
  for (let x = town.x0; x <= town.x1; x += town.cell) {
    if (x === 0) continue;                       // 中央大通り
    const col = x % 360 === 0;
    if (col) line(`sx${x}`, '補助幹線', 'collector', [x, town.z0], [x, town.z1]);
    else {
      // 街路は 線路の両隣の街区 (z 240〜360) で切って T 字路にする (踏切は 補助幹線の 4 か所だけ。B1)
      line(`sx${x}`, '街路', 'local', [x, town.z0], [x, RAIL_BLOCK[0]]);
      line(`sxs${x}`, '街路', 'local', [x, RAIL_BLOCK[1]], [x, town.z1]);
    }
    if (col) {                                   // 補助幹線は海岸線ロードまで延ばす
      const zc = coastRoadZ(x);
      // 高架ぎみの海岸線ロードから街へ: 両端の高さを固定し、勾配 7% 以内でつなぐ
      const r = line(`sxn${x}`, '海岸への道', 'collector', [x, zc], [x, town.z0]);
      const hc = coast.hs[nearestIndex(coast.pts, [x, zc])];
      r.hs = autoProfile(r.pts, { window: 24, gmax: 0.07, base: townGrade, fixed: [{ i: 0, h: hc }, { i: r.pts.length - 1, h: townGrade(x, town.z0) }] });
    }
  }
  for (let z = town.z0; z <= town.z1; z += town.cell) {
    const art = z === -120, col = (z + 120) % 360 === 0;
    line(`sz${z}`, art ? '駅前通り' : col ? '補助幹線' : '街路', art ? 'arterial' : col ? 'collector' : 'local', [town.x0, z], [town.x1, z]);
  }

  // ---- 南の田園の道 (F2): 田舎道 (街の補助幹線の続き・連絡道へ) と 農道 (街の行き止まりの続き) ----
  {
    const g = (x: number, z: number) => Math.max(17.5, naturalHeight(x, z));
    const prof = (pts: P2[], fixed: { i: number; h: number }[], gmax = 0.07) => autoProfile(pts, { window: 40, gmax, base: g, fixed });
    const H0 = townGrade(0, town.z1);
    const road = (id: string, name: string, type: RoadType, corners: P2[], R: number, end?: { h: number }) => {
      const pts = rounded(corners, R, STEP);
      const fixed = [{ i: 0, h: corners[0][1] <= town.z1 + 1 ? H0 : g(pts[0][0], pts[0][1]) }];
      if (end) fixed.push({ i: pts.length - 1, h: end.h });
      return add({ id, name, type, pts, hs: prof(pts, fixed) });
    };
    const near = (r: RoadDef, p: P2) => { const k = nearestIndex(r.pts, p); return { p: r.pts[k], h: r.hs[k] }; };
    const wl = roads.find((r) => r.id === 'wlink')!, el = roads.find((r) => r.id === 'elink')!;
    const S = 1200;                                    // 田園の南の 東西の道 (高速の高架の手前)
    // 田舎道: 補助幹線 x = ±720 を南へ延ばして U 字につなぐ、x = ±360 は U 字の南の辺まで
    road('rloop', '南の田舎道', 'rural', [[-720, town.z1], [-720, S], [720, S], [720, town.z1]], 40);
    road('rx-360', '南の田舎道', 'rural', [[-360, town.z1], [-360, S]], 0);
    road('rx360', '南の田舎道', 'rural', [[360, town.z1], [360, S]], 0);
    // 西: 南川を橋で渡って 西連絡道へ / 東: 溜池の南を通って 東連絡道へ
    const we = near(wl, [-1236, 950]), ee = near(el, [1334, 1240]);
    road('rwest', '西の田舎道', 'rural', [[-720, 950], [-1100, 950], we.p], 60, { h: we.h });
    road('reast', '東の田舎道', 'rural', [[720, 1230], [1150, 1232], ee.p], 60, { h: ee.h });
    // 農道: 東西 2 本 (z 900・1140)、街の行き止まりの続き (南北)。x = −600 は 高速の高架の下を抜ける
    road('fz900w', '農道', 'farm', [[-960, 900], [-8, 900]], 0);
    road('fz900e', '農道', 'farm', [[8, 900], [940, 900]], 0);
    road('fz1140', '農道', 'farm', [[-890, 1140], [720, 1140]], 0);
    road('fx-960', '農道', 'farm', [[-960, town.z1], [-960, 950]], 0);
    for (const x of [-480, -240, 240, 480, 600]) road(`fx${x}`, '農道', 'farm', [[x, town.z1], [x, S]], 0);
    road('fx-600', '農道', 'farm', [[-600, town.z1], [-600, 1720]], 0);
  }

  // ---- 川・鉄道 ----
  // 川: 西の山すそ (西連絡道の東) から街を斜めに流れて漁港へ
  const river = catmull([[-1120, 405], [-950, 430], [-740, 240], [-640, -80], [-520, -380], [-440, -700], [-400, -980], [-390, coastZ(-390) - 20]], 6);
  const water = buildWaterways(river);
  const rail = catmull([[-2500, 410], [-1500, 360], [-600, 305], [600, 300], [1500, 340], [2500, 400]], 6);

  // ---- 鉄道 (複線)。街の外は山の中へトンネルで入る (坑口の手前まで) ----
  {
    const pts = rail.filter(([x]) => x > -1040 && x < 1040).filter((p, i, A) => i === 0 || Math.hypot(p[0] - A[i - 1][0], p[1] - A[i - 1][1]) > 1);
    // 街の中 (|x| ≤ 940) は街路と同じ高さ、外は 2% までで坑口へ (切通し)
    const fixed = pts.map(([x, z], i) => ({ i, h: townGrade(x, z), x })).filter((f) => Math.abs(f.x) <= 940 && f.i % 10 === 0);
    add({ id: 'rail', name: '鉄道 (線路)', type: 'railway', pts, hs: autoProfile(pts, { window: 60, gmax: 0.02, base: townGrade, fixed }) });
  }
  // 建物の敷地は道路網ができてから blocks.ts で決める
  const lots: Lot[] = [];

  const top = (r: { pts: P2[]; hs: number[] }) => r.pts[r.hs.indexOf(Math.max(...r.hs))];
  const wTop = top(wt), eTop = top(et);
  const pois: Poi[] = [
    { name: '潮見駅', x: 180, z: 300, kind: 'station', desc: '駅前広場とバスターミナル' },
    { name: '中央大通り', x: 0, z: -420, kind: 'road', desc: '片側2車線の幹線' },
    { name: '旧市街', x: -540, z: -660, kind: 'old', desc: '細い路地 (M1)' },
    { name: '潮見神社', x: -700, z: -470, kind: 'shrine', desc: '小さな丘の上' },
    { name: 'コンテナヤード', x: 1150, z: -700, kind: 'port', desc: '広い空き地' },
    { name: '漁港', x: -390, z: coastZ(-390) + 30, kind: 'port', desc: '川の河口' },
    { name: '灯台', x: -1790, z: -1560, kind: 'light', desc: '岬の先端' },
    { name: '海浜公園', x: 360, z: coastZ(360) + 60, kind: 'park', desc: '砂浜と駐車場' },
    { name: '西峠 頂上', x: wTop[0], z: wTop[1], kind: 'pa', desc: 'テクニカルな峠の頂上' },
    { name: '東峠 頂上', x: eTop[0], z: eTop[1], kind: 'pa', desc: 'ハイスピードな峠の頂上' },
    { name: '潮見IC', x: 0, z: 1510, kind: 'ic', desc: '中央大通りと高速の接続' },
    { name: '西IC', x: -1250, z: 1580, kind: 'ic', desc: '西連絡道の入口' },
    { name: '東IC', x: 1300, z: 1610, kind: 'ic', desc: '東連絡道の入口' },
    ...water.pois,
  ];

  // ---- 瑞都への出入口 (C7): 西峠の頂上から西へ 旧道、海岸線ロードの岬の手前から 岬トンネル。ともに 西の端は山の中 ----
  for (const r of westExits(roads)) add(r);

  return { roads, river, waterways: water.waterways, ponds: water.ponds, groves: water.groves, rail, town, lots, pois, start: { x: 0, z: 640, heading: 0 }, interchanges };
}

/** 道路の点 i に近い高さで 枝分かれし、西の端へ。最初の open m は切土 (トンネルの口の前)、その先は 地面の下ならトンネル */
function westExits(roads: RoadDef[]): RoadDef[] {
  const out: RoadDef[] = [];
  const branch = (id: string, name: string, type: RoadType, from: RoadDef, at: P2, via: P2[], hEnd: number, open: number) => {
    const i0 = nearestIndex(from.pts, at), p0 = from.pts[i0], h0 = from.hs[i0];
    const pts = catmull([p0, ...via], STEP), cum = cumLength(pts), L = cum[cum.length - 1];
    // 縦断: 枝分かれの 30 m は平ら、その先は なめらかに終点の高さへ
    const hs = cum.map((s) => h0 + (hEnd - h0) * sstep(30, L - 60, s));
    const struct = structOf(pts, hs);
    for (let i = 0; i < pts.length && cum[i] < open; i++) struct[i] = 0;
    out.push({ id, name, type, pts, hs, struct });
  };
  const wt = roads.find((r) => r.id === 'wtouge')!, coast = roads.find((r) => r.id === 'coast')!;
  branch('kyudo', '西峠 旧道', 'touge', wt, [-1730, -265], [[-1790, -262], [-1900, -248], [-2020, -236], [-2130, -250], [-2250, -255], [-2370, -257], [-2492, -258]], 146, 60);
  branch('misaki', '岬トンネル', 'coast', coast, [-1690, coastZ(-1690) + 130], [[-1728, -1326], [-1780, -1298], [-1900, -1266], [-2100, -1222], [-2300, -1145], [-2492, -1075]], 46, 50);
  return out;
}

/** 点列の中で p にいちばん近い点の番号 */
function nearestK(P: P2[], p: P2) { let b = 0, bd = Infinity; for (let k = 0; k < P.length; k++) { const d = (P[k][0] - p[0]) ** 2 + (P[k][1] - p[1]) ** 2; if (d < bd) { bd = d; b = k; } } return b; }

/**
 * 南の水 (F1): 南川 (西の山すそから北へ流れて 潮見川に合流) と、そこから分かれて東へ
 * 平地を横切る用水路 (溜池まで)。分かれ目は 上流の南川から用水路へ流れる 余水路 で囲まれた 三角の中洲 (林と祠)
 */
function buildWaterways(river: P2[]) {
  const ji = nearestK(river, [-982, 434]);   // 街路 (x = −960) の橋より 上流で合流
  const minami = catmull([[-1050, 1310], [-1022, 1200], [-1004, 1090], [-997, 980], [-993, 860], [-991, 740], [-989, 620], [-987, 525], [-985, 470], river[ji]], 6);
  const fk = nearestK(minami, [-1002, 1062]);
  const canal = catmull([minami[fk], [-972, 1046], [-935, 1024], [-880, 1009], [-760, 1002], [-400, 1000], [-60, 1000], [60, 1000], [420, 1003], [690, 1022], [790, 1068], [808, 1082]], 6);
  // 余水路: 分かれ目より上流の南川から 用水路へ (水面は 南川 ≥ 余水路 ≥ 用水路)
  const uk = nearestK(minami, [-1016, 1165]);
  const ck = nearestK(canal, [-905, 1013]);
  // 用水の 区間の真ん中に つなぐ (合流口を 区間 1 つだけ 開ける)
  const cm: P2 = [(canal[ck][0] + canal[ck + 1][0]) / 2, (canal[ck][1] + canal[ck + 1][1]) / 2];
  const spill = catmull([minami[uk], [-985, 1150], [-950, 1110], [-922, 1060], cm], 5);
  const waterways: Waterway[] = [
    { id: 'shiomi', name: '潮見川', kind: 'river', pts: river },
    { id: 'minami', name: '南川', kind: 'stream', pts: minami, into: { id: 'shiomi', k: ji } },
    { id: 'yosui', name: '南用水', kind: 'canal', pts: canal, from: { id: 'minami', k: fk } },
    { id: 'yosuiro', name: '余水路', kind: 'ditch', pts: spill, from: { id: 'minami', k: uk }, into: { id: 'yosui', k: ck } },
  ];
  const ponds: Pond[] = [{ id: 'tameike', name: '南の溜池', x: 865, z: 1118, rx: 72, rz: 48, rot: 0.45, from: 'yosui' }];
  // 中洲: 南川・用水路・余水路に囲まれた 三角の 内側
  const tri: P2[] = [minami[uk], minami[fk], canal[ck]];
  const cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3, cz = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
  const hx = cx + 6, hz = cz + 4;
  const groves: Grove[] = [{ x: cx, z: cz, r: 30, open: { x: hx, z: hz, r: 9 } }];
  const pois: Poi[] = [
    { name: '中洲の祠', x: hx, z: hz, kind: 'hokora', desc: '南川と用水の分かれ目' },
    { name: '南用水の水門', x: minami[fk][0], z: minami[fk][1], kind: 'gate', desc: '南川から用水を取る' },
    { name: '南の溜池', x: 865, z: 1118, kind: 'pond', desc: '用水のたどり着く池' },
  ];
  return { waterways, ponds, groves, pois };
}

/** 折れ線の角を 半径 R の円弧で丸め、step 間隔の点にする (R = 0 は まっすぐのまま) */
export function rounded(P: P2[], R: number, step: number): P2[] {
  const out: P2[] = [];
  const push = (p: P2) => { if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > 1e-6) out.push(p); };
  const seg = (a: P2, b: P2) => { const L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.round(L / step)); for (let k = 0; k <= n; k++) push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); };
  let cur = P[0];
  for (let i = 1; i < P.length - 1; i++) {
    const a = P[i - 1], b = P[i], c = P[i + 1];
    const u = [(b[0] - a[0]), (b[1] - a[1])], v = [(c[0] - b[0]), (c[1] - b[1])];
    const lu = Math.hypot(u[0], u[1]), lv = Math.hypot(v[0], v[1]);
    u[0] /= lu; u[1] /= lu; v[0] /= lv; v[1] /= lv;
    const th = Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1])));
    const d = R > 0 ? Math.min(R * Math.tan(th / 2), lu / 2, lv / 2) : 0;
    if (d < 1e-6) { seg(cur, b); cur = b; continue; }
    const p0: P2 = [b[0] - u[0] * d, b[1] - u[1] * d], p1: P2 = [b[0] + v[0] * d, b[1] + v[1] * d];
    seg(cur, p0);
    const r = d / Math.tan(th / 2), side = Math.sign(u[0] * v[1] - u[1] * v[0]);
    const cx = p0[0] - u[1] * r * side, cz = p0[1] + u[0] * r * side;
    const a0 = Math.atan2(p0[1] - cz, p0[0] - cx), n = Math.max(2, Math.ceil(r * th / step));
    for (let k = 1; k <= n; k++) { const an = a0 + side * th * k / n; push([cx + Math.cos(an) * r, cz + Math.sin(an) * r]); }
    cur = p1;
  }
  seg(cur, P[P.length - 1]);
  return out;
}

/** 土地 (地図の範囲・自然な地形・海岸線)。地形の生成と 遠景の地面が使う */
export interface Land {
  bounds: Bounds;
  /** 整形前の自然な地形 (海は負) */
  natural(x: number, z: number): number;
  /** 海岸線: 海は z < coastZ(x) */
  coastZ(x: number): number;
  /** 街なか: 道路の切土・盛土を 擁壁で受ける範囲 (なし = どこも 土の法面) */
  walls?: Bounds;
}
export const TOWN_LAND: Land = { bounds: BOUNDS, natural: naturalHeight, coastZ };

/**
 * 山の木 (T1: 置き方)。three.js に依存しない (検査ツールからも使う)。
 *
 * 地図を 9 m 角のマスに分け、1 マスに 1 本まで木を立てる。位置・種類・大きさは マスの番号から
 * 乱数で決めるので保存しない (同じ番号なら必ず同じ木)。11 × 11 マス (99 m 角) の「まとまり」ごとに
 * 近づいた時に計算して覚えておく (起動時には何も計算しない)。
 *
 * 立てる所: 標高 16〜40 m から上で増える草地、傾斜 0.75 以下。ゆるい雑音で 森 と 空き地 をまだらに、
 *   谷筋は広葉樹・尾根は針葉樹 (全体で およそ 7 : 3)。標高 200 m より上は 低木だけ。
 * 立てない所: 道路の舗装端から 7 m 以内 (線路は 10 m、急カーブ (R < 100 m) の内側は 12 m)、
 *   トンネルの坑口の前後 30 m、PA・駐車場・岸壁 (+8 m)、川 (+12 m)、海・砂浜・街の区画、法面の小段。
 *   トンネルの上 (山の中) は道路から離れていなくてよい。
 * 当たり判定: 舗装端から 12 m 以内の木だけ 幹 (0.8 m 角) に当たる (それより奥は見た目だけ)。
 */
import type { Bounds, Grove } from './layout';
import type { Road, RoadNetwork } from '../roads';
import { Ground, type Terrain } from '../terrain';
import { padContains, polyEdgeDist, type Sites } from './sites';
import { sstep } from '../geom';

export const enum TreeKind { Conifer = 0, Broad = 1, Shrub = 2 }

/** マスの大きさ [m] と まとまりのマス数 */
export const TREE_CELL = 9;
export const CHUNK_CELLS = 11;
export const CHUNK = TREE_CELL * CHUNK_CELLS;
/** 1 本の値の並び: x, y (幹の根元・地面に少し埋める), z, 高さ, 樹冠の半径, 向き, 色のばらつき (0..1), 種類 */
export const STRIDE = 8;
export const TREE = { x: 0, y: 1, z: 2, h: 3, r: 4, rot: 5, tint: 6, kind: 7 } as const;

/** 道路の舗装端から 木を離す距離 [m] */
export const ROAD_CLEAR = 7;
export const RAIL_CLEAR = 10;
export const HAIRPIN_CLEAR = 12;
/** 急カーブの内側とみなす半径 [m] */
export const HAIRPIN_R = 100;
/** この距離 (舗装端から) までの木は 幹に当たる */
export const SOLID_EDGE = 12;
/** 幹の当たり判定の半分の幅 [m] */
export const TRUNK_HALF = 0.4;
export const PORTAL_CLEAR = 30;
export const PAD_CLEAR = 8;
export const RIVER_CLEAR_CELLS = 3;     // 地形の 4 m 格子で (川の水路 14 m + 12 m)
export const MAX_SLOPE = 0.75;
export const TREELINE = 200;

export interface ForestChunk {
  ci: number; cj: number;
  /** 木の本数 */
  n: number;
  /** STRIDE ずつ */
  data: Float32Array;
  /** 幹に当たる木の番号 (data の何本目か) */
  solid: Uint16Array;
  /** 林のかたまり (中くらいの距離で 板 1 枚で描く)。CLUMP_STRIDE ずつ */
  clumps: Float32Array;
  nClumps: number;
  /** 切土の法面の岩 (INST = x, y, z, 幅, 高さ, 向き, 色, 0 の並び) */
  rocks: Float32Array;
  nRocks: number;
}

/** 林のかたまり: まとまりを 4 × 4 に分けた区画 (約 25 m 角) ごとに 木をまとめる */
export const CLUMP_DIV = 4;
/** x, y (いちばん低い根元), z, 高さ (平均の 1.05 倍), 幅, 広葉樹の割合, 本数, 向き */
export const CLUMP_STRIDE = 8;
export const CLUMP = { x: 0, y: 1, z: 2, h: 3, w: 4, broad: 5, n: 6, rot: 7 } as const;

function buildClumps(bounds: Bounds, ci: number, cj: number, data: Float32Array, n: number) {
  const D = CLUMP_DIV, B = CHUNK / D, X0 = bounds.x0 + ci * CHUNK, Z0 = bounds.z0 + cj * CHUNK;
  const acc = new Float64Array(D * D * 8);
  for (let k = 0; k < n; k++) {
    const o = k * STRIDE, x = data[o], z = data[o + 2];
    const b = Math.min(D - 1, Math.floor((z - Z0) / B)) * D + Math.min(D - 1, Math.floor((x - X0) / B)), a = b * 8;
    if (acc[a] === 0) { acc[a + 4] = Infinity; acc[a + 6] = Infinity; acc[a + 7] = -Infinity; }
    acc[a]++; acc[a + 1] += x; acc[a + 2] += z; acc[a + 3] += data[o + 3];
    acc[a + 4] = Math.min(acc[a + 4], data[o + 1]);
    acc[a + 5] += data[o + 7] !== TreeKind.Conifer ? 1 : 0;
    acc[a + 6] = Math.min(acc[a + 6], x - data[o + 4], z - data[o + 4]);   // 広がり (下限・上限)
    acc[a + 7] = Math.max(acc[a + 7], x + data[o + 4], z + data[o + 4]);
  }
  const out: number[] = [];
  for (let b = 0; b < D * D; b++) {
    const a = b * 8, m = acc[a];
    if (!m) continue;
    const cx = acc[a + 1] / m, cz = acc[a + 2] / m;
    // 幅: 木の広がり (樹冠を含む) を 1 枚の板で覆う。1 本だけなら その木の大きさ
    let w = 0;
    for (let k = 0; k < n; k++) {
      const o = k * STRIDE, x = data[o], z = data[o + 2];
      const bb = Math.min(D - 1, Math.floor((z - Z0) / B)) * D + Math.min(D - 1, Math.floor((x - X0) / B));
      if (bb === b) w = Math.max(w, Math.hypot(x - cx, z - cz) + data[o + 4]);
    }
    out.push(cx, acc[a + 4], cz, (acc[a + 3] / m) * 1.05, Math.min(34, Math.max(5, w * 2.3)), acc[a + 5] / m, m, hash2(ci * D + (b % D), cj * D + Math.floor(b / D), 12) * Math.PI);
  }
  return new Float32Array(out);
}

// ---- 乱数・雑音 (座標から決まる) ----
function hash2(i: number, j: number, s: number) {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(s, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function vnoise(x: number, z: number, s: number) {
  const i = Math.floor(x), j = Math.floor(z), u = x - i, v = z - j;
  const a = hash2(i, j, s), b = hash2(i + 1, j, s), c = hash2(i, j + 1, s), d = hash2(i + 1, j + 1, s);
  const su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
  return a + (b - a) * su + (c - a) * sv + (a - b - c + d) * su * sv;
}
function fbm(x: number, z: number, s: number, oct = 3) {
  let t = 0, a = 0.5, f = 1, n = 0;
  for (let k = 0; k < oct; k++) { t += a * vnoise(x * f, z * f, s + k); n += a; f *= 2.03; a *= 0.5; }
  return t / n;
}

/**
 * 森の濃さ 0..1 (木が立つ確からしさ。道路などの除外は含まない)。遠景の森の色にも使う。
 * h: 地面の高さ
 */
export function forestCover(x: number, z: number, h: number) {
  const alt = sstep(16, 40, h);
  if (alt <= 0) return 0;
  // 大きな まだら (森と草地) + 中くらいの 切れ目
  const big = fbm(x / 340, z / 340, 11), mid = fbm(x / 90, z / 90, 23, 2);
  const cover = sstep(0.25, 0.47, big) * (0.55 + 0.45 * sstep(0.3, 0.55, mid));
  // 稜線の近くは まばら
  const top = 1 - 0.4 * sstep(170, TREELINE + 20, h);
  return alt * cover * top;
}

/** 林の種類のまとまり (0..1。大きいほど広葉樹の林)。遠景の森の色にも使う */
export function forestStand(x: number, z: number) { return fbm(x / 120, z / 120, 41, 2); }

/** 法面の岩の範囲 (舗装端から) [m] と 斜面の下限 */
export const ROCK_EDGE = [2.8, 16] as const;
export const ROCK_SLOPE = 0.45;

export class Forest {
  private cache = new Map<number, ForestChunk>();
  private curv: Float32Array[];
  private portals: { x: number; z: number }[] = [];
  readonly nci: number; readonly ncj: number;
  /** 幹の当たり判定を使うか (木を描くまで (T2) は切っておく。見えない幹に当たらないように) */
  solidOn = false;
  /** 作った まとまりの数と 時間 (検査・計測用) */
  built = 0; buildMs = 0;

  /** 地図の範囲 (地形の格子と同じ) */
  readonly bounds: Bounds;

  constructor(readonly net: RoadNetwork, readonly terrain: Terrain, readonly sites: Sites, readonly groves: Grove[] = []) {
    const hf = terrain.hf;
    this.bounds = { x0: hf.x0, z0: hf.z0, x1: hf.x0 + (hf.nx - 1) * hf.step, z1: hf.z0 + (hf.nz - 1) * hf.step };
    this.nci = Math.ceil((this.bounds.x1 - this.bounds.x0) / CHUNK);
    this.ncj = Math.ceil((this.bounds.z1 - this.bounds.z0) / CHUNK);
    // 道路の各点の 右向き曲率 (急カーブの内側を広くあける)
    this.curv = net.roads.map((r) => {
      const k = new Float32Array(r.n), w = 5;
      for (let i = 0; i < r.n; i++) {
        const a = Math.max(0, i - w), b = Math.min(r.n - 1, i + w), ds = r.s[b] - r.s[a];
        k[i] = ds > 0 ? ((r.tx[b] - r.tx[a]) * -r.tz[i] + (r.tz[b] - r.tz[a]) * r.tx[i]) / ds : 0;
      }
      // カーブの出入り (まっすぐな所) でも 内側を広くあけるよう、前後 ±24 m の いちばん急な値を使う
      const held = new Float32Array(r.n), H = Math.max(1, Math.round(24 / Math.max(0.5, r.length / Math.max(1, r.n - 1))));
      for (let i = 0; i < r.n; i++) {
        let m = 0;
        for (let q = Math.max(0, i - H); q <= Math.min(r.n - 1, i + H); q++) if (Math.abs(k[q]) > Math.abs(m)) m = k[q];
        held[i] = m;
      }
      return held;
    });
    for (const r of net.roads) for (let i = 1; i < r.n; i++) {
      if ((r.struct[i - 1] === 1) !== (r.struct[i] === 1)) this.portals.push({ x: r.x[i], z: r.z[i] });
    }
  }

  /** まとまり (ci, cj) の木。地図の外は 空 */
  chunk(ci: number, cj: number): ForestChunk {
    const key = cj * 4096 + ci;
    let c = this.cache.get(key);
    if (!c) { c = this.generate(ci, cj); this.cache.set(key, c); }
    return c;
  }

  /** (x, z) から rad 以内に かかる まとまりを 順に */
  chunksNear(x: number, z: number, rad: number, cb: (c: ForestChunk) => void) {
    const i0 = Math.max(0, Math.floor((x - rad - this.bounds.x0) / CHUNK)), i1 = Math.min(this.nci - 1, Math.floor((x + rad - this.bounds.x0) / CHUNK));
    const j0 = Math.max(0, Math.floor((z - rad - this.bounds.z0) / CHUNK)), j1 = Math.min(this.ncj - 1, Math.floor((z + rad - this.bounds.z0) / CHUNK));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) cb(this.chunk(i, j));
  }

  /** 作ってあれば そのまとまり (なければ null。描画側が 1 回に作る数を抑えるのに使う) */
  peek(ci: number, cj: number) { return this.cache.get(cj * 4096 + ci) ?? null; }

  /** (x, z) から rad 以内の 幹に当たる木 */
  solidNear(x: number, z: number, rad: number, cb: (tx: number, ty: number, tz: number, h: number) => void) {
    this.chunksNear(x, z, rad, (c) => {
      for (let q = 0; q < c.solid.length; q++) {
        const o = c.solid[q] * STRIDE, d = c.data;
        if ((d[o] - x) ** 2 + (d[o + 2] - z) ** 2 <= rad * rad) cb(d[o], d[o + 1], d[o + 2], d[o + 3]);
      }
    });
  }

  /** 地図全体の木 (検査用。全部 作る) */
  forEachTree(cb: (d: Float32Array, o: number, solid: boolean) => void) {
    for (let j = 0; j < this.ncj; j++) for (let i = 0; i < this.nci; i++) {
      const c = this.chunk(i, j), s = new Set(c.solid);
      for (let k = 0; k < c.n; k++) cb(c.data, k * STRIDE, s.has(k));
    }
  }

  /**
   * (x, z) の 道路からの あき: 舗装端からの距離 − 必要なあき (負なら 木を立てられない)。
   * edge は 舗装端からの いちばん近い距離 (トンネルの中の区間は数えない)
   */
  roadClearance(x: number, z: number) {
    let worst = Infinity, edge = Infinity;
    const R = this.net.maxHw + HAIRPIN_CLEAR + 2;
    this.net.forEachNear(x, z, R, (r: Road, i, _t, d, side) => {
      const j = Math.min(i + 1, r.n - 1);
      if (r.struct[i] === 1 && r.struct[j] === 1) return;          // トンネルの中 (上は山)
      const e = d - r.hw;
      let need = r.type === 'railway' ? RAIL_CLEAR : ROAD_CLEAR;
      const k = this.curv[r.index][i];
      if (k * side > 1 / HAIRPIN_R) need = HAIRPIN_CLEAR;           // 急カーブの内側
      if (e - need < worst) worst = e - need;
      if (e < edge) edge = e;
    });
    return { clear: worst, edge };
  }

  /** PA・峠の駐車場のまわり 70 m は 木を減らして 視界を開く (1 = 開けていない) */
  private openness(x: number, z: number) {
    let f = 1;
    for (const p of this.sites.pads) {
      if (p.kind !== 'pa' && p.kind !== 'sa' && p.kind !== 'parking') continue;
      const b = p.bbox;
      if (x < b[0] - 70 || x > b[2] + 70 || z < b[1] - 70 || z > b[3] + 70) continue;
      const d = padContains(p, x, z) ? 0 : polyEdgeDist(p.poly, x, z).d;
      f = Math.min(f, 0.2 + 0.8 * sstep(10, 70, d));
    }
    return f;
  }

  /** (x, z) に 木を立ててよいか (道路以外の条件)。i, j は 地形の格子の番号 */
  /** 林を茂らせる所 (中洲など) の濃さ (0..0.9)。祠のまわりは −1 (立てない) */
  private groveAt(x: number, z: number) {
    let v = 0;
    for (const g of this.groves) {
      if (g.open && Math.hypot(x - g.open.x, z - g.open.z) < g.open.r) return -1;
      v = Math.max(v, (g.d ?? 0.9) * (1 - sstep(g.r * 0.6, g.r, Math.hypot(x - g.x, z - g.z))));
    }
    return v;
  }

  private groundOk(x: number, z: number, riverCells = RIVER_CLEAR_CELLS) {
    const T = this.terrain, hf = T.hf;
    const ci = Math.round((x - hf.x0) / hf.step), cj = Math.round((z - hf.z0) / hf.step);
    if (ci < 2 || cj < 2 || ci >= hf.nx - 2 || cj >= hf.nz - 2) return false;
    const k0 = cj * hf.nx + ci;
    if (T.kind[k0] !== Ground.Grass || T.holes[k0]) return false;
    // 近くの 海・砂浜・街の区画・法面の小段 (8 m)、川 (12 m)
    const RR = riverCells;
    for (let dj = -RR; dj <= RR; dj++) for (let di = -RR; di <= RR; di++) {
      const ii = ci + di, jj = cj + dj;
      if (ii < 0 || jj < 0 || ii >= hf.nx || jj >= hf.nz) continue;
      const g = T.kind[jj * hf.nx + ii];
      if (g === Ground.River) return false;
      if (Math.abs(di) <= 2 && Math.abs(dj) <= 2 && (g === Ground.Sea || g === Ground.Sand || g === Ground.Lot || T.holes[jj * hf.nx + ii])) return false;
    }
    for (const p of this.portals) if ((p.x - x) ** 2 + (p.z - z) ** 2 < PORTAL_CLEAR * PORTAL_CLEAR) return false;
    for (const p of this.sites.pads) {
      const b = p.bbox;
      if (x < b[0] - PAD_CLEAR || x > b[2] + PAD_CLEAR || z < b[1] - PAD_CLEAR || z > b[3] + PAD_CLEAR) continue;
      if (padContains(p, x, z) || polyEdgeDist(p.poly, x, z).d < PAD_CLEAR) return false;
    }
    return true;
  }

  private generate(ci: number, cj: number): ForestChunk {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const hf = this.terrain.hf, sh = this.terrain.shaped;
    const tmp: number[] = [], solid: number[] = [];
    const g = { gx: 0, gz: 0 };
    let n = 0;
    for (let b = 0; b < CHUNK_CELLS; b++) for (let a = 0; a < CHUNK_CELLS; a++) {
      const gi = ci * CHUNK_CELLS + a, gj = cj * CHUNK_CELLS + b;
      const x = this.bounds.x0 + (gi + 0.12 + 0.76 * hash2(gi, gj, 1)) * TREE_CELL;
      const z = this.bounds.z0 + (gj + 0.12 + 0.76 * hash2(gi, gj, 2)) * TREE_CELL;
      if (x >= this.bounds.x1 - 4 || z >= this.bounds.z1 - 4) continue;
      const h = hf.sample(x, z);
      // 濃さ (標高・まだら) で間引く。稜線より上は 低木
      const gv = this.groveAt(x, z);
      if (gv < 0) continue;
      const p = Math.max(forestCover(x, z, h) * this.openness(x, z), gv);
      if (hash2(gi, gj, 3) >= p) continue;
      hf.gradient(x, z, g);
      if (Math.hypot(g.gx, g.gz) > MAX_SLOPE) continue;
      if (!this.groundOk(x, z, gv > 0 ? 1 : RIVER_CLEAR_CELLS)) continue;
      const rc = this.roadClearance(x, z);
      if (rc.clear < 0) continue;
      // 種類: 谷 (まわりより低い) は広葉樹、尾根は針葉樹。林ごとに まとまる
      const R = 36;
      const lap = (sh.sample(x + R, z) + sh.sample(x - R, z) + sh.sample(x, z + R) + sh.sample(x, z - R)) / 4 - sh.sample(x, z);
      const stand = fbm(x / 120, z / 120, 41, 2);
      const pB = Math.min(0.92, Math.max(0.03, 0.27 + lap * 0.07 + (stand - 0.5) * 1.3));
      const r4 = hash2(gi, gj, 4);
      let kind: TreeKind = r4 < pB ? TreeKind.Broad : TreeKind.Conifer;
      if (h > TREELINE || (h > TREELINE - 25 && hash2(gi, gj, 5) < (h - TREELINE + 25) / 25)) kind = TreeKind.Shrub;
      // 大きさ: 高い所ほど 低く
      const r6 = hash2(gi, gj, 6), shrink = 1 - 0.3 * sstep(120, TREELINE, h);
      const th = kind === TreeKind.Conifer ? (10 + 6 * r6) * shrink : kind === TreeKind.Broad ? (7 + 5 * r6) * shrink : 2.2 + 1.6 * r6;
      const cr = kind === TreeKind.Conifer ? th * (0.2 + 0.05 * hash2(gi, gj, 7)) : kind === TreeKind.Broad ? th * (0.36 + 0.1 * hash2(gi, gj, 7)) : th * 0.55;
      // 根元は 幹のまわりで いちばん低い所より 少し下 (斜面で浮かない)
      const s = 0.6;
      const y = Math.min(h, hf.sample(x + s, z), hf.sample(x - s, z), hf.sample(x, z + s), hf.sample(x, z - s)) - 0.15;
      tmp.push(x, y, z, th, cr, hash2(gi, gj, 8) * Math.PI * 2, hash2(gi, gj, 9), kind);
      if (rc.edge <= SOLID_EDGE && kind !== TreeKind.Shrub) solid.push(n);
      n++;
    }
    // 切土の法面の岩: 道ばた (舗装端から 2.8〜16 m) の 急な斜面に ぽつぽつ。木と同じマスの乱数
    const rk: number[] = [];
    for (let b = 0; b < CHUNK_CELLS; b++) for (let a = 0; a < CHUNK_CELLS; a++) {
      const gi = ci * CHUNK_CELLS + a, gj = cj * CHUNK_CELLS + b;
      if (hash2(gi, gj, 24) >= 0.3) continue;
      const x = this.bounds.x0 + (gi + hash2(gi, gj, 21)) * TREE_CELL, z = this.bounds.z0 + (gj + hash2(gi, gj, 22)) * TREE_CELL;
      if (x >= this.bounds.x1 - 4 || z >= this.bounds.z1 - 4) continue;
      hf.gradient(x, z, g);
      const sl = Math.hypot(g.gx, g.gz);
      if (sl < ROCK_SLOPE || sl > 1.6) continue;
      const k = Math.round((z - hf.z0) / hf.step) * hf.nx + Math.round((x - hf.x0) / hf.step);
      if (this.terrain.kind[k] !== Ground.Grass && this.terrain.kind[k] !== Ground.Rock) continue;
      const rc = this.roadClearance(x, z);
      if (rc.edge < ROCK_EDGE[0] || rc.edge > ROCK_EDGE[1]) continue;
      const r5 = hash2(gi, gj, 25), sz = 0.5 + 1.3 * r5 * r5;
      const y = Math.min(hf.sample(x, z), hf.sample(x + 0.8, z), hf.sample(x - 0.8, z), hf.sample(x, z + 0.8), hf.sample(x, z - 0.8)) - 0.12 * sz;
      rk.push(x, y, z, sz * (1 + 0.3 * hash2(gi, gj, 26)), sz * (0.55 + 0.35 * hash2(gi, gj, 27)), hash2(gi, gj, 28) * Math.PI * 2, hash2(gi, gj, 29), 0);
    }
    const data = new Float32Array(tmp), clumps = buildClumps(this.bounds, ci, cj, data, n);
    this.built++;
    this.buildMs += (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    return { ci, cj, n, data, solid: Uint16Array.from(solid), clumps, nClumps: clumps.length / CLUMP_STRIDE, rocks: new Float32Array(rk), nRocks: rk.length / 8 };
  }
}

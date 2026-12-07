/**
 * 山の木 (T2): どの木を どの細かさで描くかを選ぶ。three.js に依存しない (検査ツールからも使う)。
 *
 *  - 近く (r0 まで): 細かい木 (約 60 三角形)、その先 (r1 まで): 簡単な木 (針葉樹 14・広葉樹 26 三角形)
 *  - 中くらい (rc まで): 林のかたまりを カメラの方を向く板 1 枚 (2 三角形) で
 *  - それぞれ 本数の上限 (画質で変わる) まで 近い順に。上限で r1 が縮んだら その外は板で描く
 *  - 50 m より先は 画面に入るものだけ (見えるかは 呼ぶ側が決める)
 *  - 板は 描く範囲の外側 40 m で 大きさを 0 → 1 に育てる (突然出ない)
 *  - まだ作っていない まとまりは 1 回に genMax 個 (24) まで (近い順) 作る
 */
import { CHUNK, CLUMP_STRIDE, STRIDE, TreeKind, type Forest, type ForestChunk } from './forest';
import { BOUNDS } from './layout';
import { sstep } from '../geom';

export interface ForestBudget {
  /** 細かい木・簡単な木・林の板 の上限 */
  n0: number; n1: number; nc: number;
  /** それぞれの範囲 [m] */
  r0: number; r1: number; rc: number;
  /** 岩の上限と範囲 */
  nr: number; rr: number;
}

/** 画質ティア (0 最低 … 5 高) ごとの上限 */
export const FOREST_BUDGET: ForestBudget[] = [
  { n0: 60, n1: 150, nc: 400, r0: 50, r1: 180, rc: 560, nr: 30, rr: 90 },
  { n0: 100, n1: 250, nc: 700, r0: 55, r1: 200, rc: 650, nr: 40, rr: 100 },
  { n0: 120, n1: 320, nc: 900, r0: 60, r1: 210, rc: 700, nr: 50, rr: 110 },
  { n0: 150, n1: 400, nc: 1100, r0: 60, r1: 220, rc: 700, nr: 60, rr: 120 },
  { n0: 190, n1: 500, nc: 1450, r0: 65, r1: 240, rc: 800, nr: 70, rr: 130 },
  { n0: 220, n1: 600, nc: 1800, r0: 70, r1: 260, rc: 900, nr: 80, rr: 140 },
];

/** 描く入れ物: 0 細かい針葉樹 / 1 細かい広葉樹 / 2 簡単な針葉樹 / 3 簡単な広葉樹 / 4 板 (針葉樹の林) / 5 板 (広葉樹の林) / 6 岩 */
export const BUCKETS = 7;
/** 1 つの描く物: x, y, z, 横の大きさ, 高さ, 向き, 色のばらつき, 種類 (木) / 広葉樹の割合 (板) */
export const INST = 8;
/** 1 つの木・板の三角形の数 (描画側の形と合わせる。検査で確かめる) */
export const TRIS = [60, 52, 14, 26, 2, 2, 20];

/** 見えるか: 中心 (x, y, z)・半径 r の球 */
export type VisibleFn = (x: number, y: number, z: number, r: number) => boolean;

export class ForestPicker {
  readonly out: Float32Array[];
  readonly count = new Int32Array(BUCKETS);
  /** まだ作っていない まとまりが残っている (次の回に続きを作る) */
  pending = false;
  /** 簡単な木の上限で縮んだ範囲 [m] */
  effR1 = 0;
  private cd: Float32Array = new Float32Array(4096);
  private ci: Int32Array = new Int32Array(4096);
  private ord: Int32Array = new Int32Array(4096);
  private chunks: ForestChunk[] = [];
  private kd: Float32Array = new Float32Array(8192);
  private ki: Int32Array = new Int32Array(8192);
  private kord: Int32Array = new Int32Array(8192);
  private rd = new Float32Array(1024); private ri = new Int32Array(1024); private rord = new Int32Array(1024);

  constructor(readonly forest: Forest, readonly cap: ForestBudget = FOREST_BUDGET[FOREST_BUDGET.length - 1]) {
    this.out = [cap.n0, cap.n0, cap.n1, cap.n1, cap.nc, cap.nc, cap.nr].map((n) => new Float32Array(n * INST));
  }

  pick(cx: number, cz: number, b: ForestBudget, visible: VisibleFn, genMax = 24) {
    const F = this.forest;
    this.count.fill(0);
    // 1) 範囲にかかる まとまり (まだなら 近い順に genMax 個まで作る)
    const rc = b.rc, i0 = Math.max(0, Math.floor((cx - rc - BOUNDS.x0) / CHUNK)), i1 = Math.min(F.nci - 1, Math.floor((cx + rc - BOUNDS.x0) / CHUNK));
    const j0 = Math.max(0, Math.floor((cz - rc - BOUNDS.z0) / CHUNK)), j1 = Math.min(F.ncj - 1, Math.floor((cz + rc - BOUNDS.z0) / CHUNK));
    const miss: [number, number, number][] = [];
    this.chunks.length = 0;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x0 = BOUNDS.x0 + i * CHUNK, z0 = BOUNDS.z0 + j * CHUNK;
      const d = Math.hypot(Math.max(x0 - cx, 0, cx - x0 - CHUNK), Math.max(z0 - cz, 0, cz - z0 - CHUNK));
      if (d > rc) continue;
      const c = F.peek(i, j);
      if (c) this.chunks.push(c); else miss.push([d, i, j]);
    }
    miss.sort((a, c) => a[0] - c[0]);
    for (let k = 0; k < miss.length && k < genMax; k++) this.chunks.push(F.chunk(miss[k][1], miss[k][2]));
    this.pending = miss.length > genMax;

    // 2) r1 までの木: 近い順
    const r1 = b.r1, r12 = r1 * r1;
    let n = 0;
    const NEAR_ALL = 50;
    for (let c = 0; c < this.chunks.length; c++) {
      const ch = this.chunks[c], d = ch.data;
      for (let k = 0; k < ch.n; k++) {
        const o = k * STRIDE, dx = d[o] - cx, dz = d[o + 2] - cz, d2 = dx * dx + dz * dz;
        if (d2 > r12) continue;
        const dist = Math.sqrt(d2);
        if (dist > NEAR_ALL && !visible(d[o], d[o + 1] + d[o + 3] * 0.5, d[o + 2], d[o + 3] * 0.6 + dist * 0.12)) continue;
        if (n >= this.cd.length) this.grow();
        this.cd[n] = dist; this.ci[n] = c * 65536 + k; n++;
      }
    }
    for (let q = 0; q < n; q++) this.ord[q] = q;
    const cd = this.cd, ord = this.ord.subarray(0, n).sort((a, c) => cd[a] - cd[c]);
    let n0 = 0, n1 = 0;
    this.effR1 = r1;
    for (let q = 0; q < n; q++) {
      const id = this.ci[ord[q]], ch = this.chunks[id >>> 16], o = (id & 0xffff) * STRIDE, dist = cd[ord[q]];
      let level: 0 | 1;
      if (dist <= b.r0 && n0 < b.n0) { level = 0; n0++; }
      else if (n1 < b.n1) { level = 1; n1++; }
      else { this.effR1 = dist; break; }
      const kind = ch.data[o + 7], bk = level * 2 + (kind === TreeKind.Conifer ? 0 : 1);
      this.put(bk, ch.data[o], ch.data[o + 1], ch.data[o + 2], ch.data[o + 4], ch.data[o + 3], ch.data[o + 5], ch.data[o + 6], kind);
    }

    // 3) 林の板: r1 (縮んだ範囲) の外、rc まで
    const er = this.effR1;
    let m = 0;
    for (let c = 0; c < this.chunks.length; c++) {
      const ch = this.chunks[c], d = ch.clumps;
      for (let k = 0; k < ch.nClumps; k++) {
        const o = k * CLUMP_STRIDE, dx = d[o] - cx, dz = d[o + 2] - cz, dist = Math.sqrt(dx * dx + dz * dz);
        if (dist < er || dist > rc) continue;
        if (!visible(d[o], d[o + 1] + d[o + 3] * 0.5, d[o + 2], d[o + 4] * 0.5 + d[o + 3] * 0.5 + dist * 0.12)) continue;
        if (m >= this.kd.length) this.growK();
        this.kd[m] = dist; this.ki[m] = c * 65536 + k; m++;
      }
    }
    for (let q = 0; q < m; q++) this.kord[q] = q;
    const kd = this.kd, kord = this.kord.subarray(0, m).sort((a, c) => kd[a] - kd[c]);
    for (let q = 0; q < m && q < b.nc; q++) {
      const id = this.ki[kord[q]], ch = this.chunks[id >>> 16], o = (id & 0xffff) * CLUMP_STRIDE, d = ch.clumps;
      const grow = 1 - sstep(rc - 40, rc, kd[kord[q]]);
      const broad = d[o + 5];
      this.put(broad > 0.5 ? 5 : 4, d[o], d[o + 1], d[o + 2], d[o + 4] * grow, d[o + 3] * grow, d[o + 7], broad, d[o + 6]);
    }
    // 4) 岩: rr 以内、見えるもの、近い順に nr まで
    const rr = b.rr, rr2 = rr * rr;
    let q = 0;
    for (let c = 0; c < this.chunks.length; c++) {
      const ch = this.chunks[c], d = ch.rocks;
      for (let k = 0; k < ch.nRocks; k++) {
        const o = k * INST, dx = d[o] - cx, dz = d[o + 2] - cz, d2 = dx * dx + dz * dz;
        if (d2 > rr2) continue;
        const dist = Math.sqrt(d2);
        if (dist > 40 && !visible(d[o], d[o + 1], d[o + 2], d[o + 3] + dist * 0.1)) continue;
        if (q >= this.rd.length) { const n = this.rd.length * 2, a = new Float32Array(n); a.set(this.rd); this.rd = a; const i2 = new Int32Array(n); i2.set(this.ri); this.ri = i2; this.rord = new Int32Array(n); }
        this.rd[q] = dist; this.ri[q] = c * 65536 + k; q++;
      }
    }
    for (let k = 0; k < q; k++) this.rord[k] = k;
    const rd = this.rd, rord = this.rord.subarray(0, q).sort((a, c) => rd[a] - rd[c]);
    for (let k = 0; k < q && k < b.nr; k++) {
      const id = this.ri[rord[k]], o = (id & 0xffff) * INST, d = this.chunks[id >>> 16].rocks;
      this.put(6, d[o], d[o + 1], d[o + 2], d[o + 3], d[o + 4], d[o + 5], d[o + 6], 0);
    }
    return this.count;
  }

  /** 選んだ物の三角形の合計 */
  triangles() { let t = 0; for (let b = 0; b < BUCKETS; b++) t += this.count[b] * TRIS[b]; return t; }

  private put(b: number, x: number, y: number, z: number, s: number, h: number, rot: number, tint: number, kind: number) {
    const arr = this.out[b], o = this.count[b] * INST;
    if (o + INST > arr.length) return;
    arr[o] = x; arr[o + 1] = y; arr[o + 2] = z; arr[o + 3] = s; arr[o + 4] = h; arr[o + 5] = rot; arr[o + 6] = tint; arr[o + 7] = kind;
    this.count[b]++;
  }
  private grow() {
    const n = this.cd.length * 2;
    const cd = new Float32Array(n); cd.set(this.cd); this.cd = cd;
    const ci = new Int32Array(n); ci.set(this.ci); this.ci = ci;
    this.ord = new Int32Array(n);
  }
  private growK() {
    const n = this.kd.length * 2;
    const kd = new Float32Array(n); kd.set(this.kd); this.kd = kd;
    const ki = new Int32Array(n); ki.set(this.ki); this.ki = ki;
    this.kord = new Int32Array(n);
  }
}

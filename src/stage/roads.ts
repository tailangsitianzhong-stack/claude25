/**
 * 道路ネットワーク: 中心線 + 縦断 (標高) + 断面 + 種別 で道路を表し、
 * 空間グリッドで「この位置はどの道路の上か」を素早く引く。
 * 交差点では順位 (rank) の高い道路の路面に、低い道路の高さを合わせる。
 * three.js に依存しない (物理・検査ツールからも使う)。
 */
import { SCALE, SECTIONS, sectionWidth, type RoadType, type Section } from './scale';
import { clamp, movingAverage, segProject, sstep, type P2 } from './geom';

export interface RoadDef { id: string; name: string; type: RoadType; pts: P2[]; hs: number[]; struct?: Uint8Array }

export class Road {
  readonly sec: Section;
  /** 舗装の半幅 */
  readonly hw: number;
  readonly rank: number;
  /** 順位 + 同順位のときは番号の若い方を上にする (交差点でどちらの路面にそろえるかを一意に決める) */
  get pri() { return this.rank * 1e4 - this.index; }
  readonly n: number;
  readonly x: Float64Array; readonly z: Float64Array;
  readonly h: Float64Array;
  /** 設計時の縦断 (交差点の調整前)。立体交差の判定に使う */
  readonly h0: Float64Array;
  /** 横断勾配 dh/d(右向き offset)。カーブの外側が高い */
  readonly bank: Float64Array;
  readonly tx: Float64Array; readonly tz: Float64Array;
  readonly s: Float64Array;
  readonly length: number;
  /** 構造 (点ごと): 0 = 土工, 1 = トンネル, 2 = 高架 */
  readonly struct: Uint8Array;

  constructor(readonly def: RoadDef, readonly index: number) {
    this.sec = SECTIONS[def.type];
    this.hw = sectionWidth(this.sec) / 2;
    this.rank = this.sec.rank;
    const n = (this.n = def.pts.length);
    this.x = new Float64Array(n); this.z = new Float64Array(n); this.h = new Float64Array(n);
    this.bank = new Float64Array(n); this.tx = new Float64Array(n); this.tz = new Float64Array(n); this.s = new Float64Array(n);
    for (let i = 0; i < n; i++) { this.x[i] = def.pts[i][0]; this.z[i] = def.pts[i][1]; this.h[i] = def.hs[i]; }
    this.h0 = this.h.slice();
    for (let i = 0; i < n; i++) {
      if (i) this.s[i] = this.s[i - 1] + Math.hypot(this.x[i] - this.x[i - 1], this.z[i] - this.z[i - 1]);
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      const dx = this.x[b] - this.x[a], dz = this.z[b] - this.z[a], l = Math.hypot(dx, dz) || 1;
      this.tx[i] = dx / l; this.tz[i] = dz / l;
    }
    this.length = this.s[n - 1];
    this.struct = def.struct ?? new Uint8Array(n);
    this.computeBank();
  }

  get id() { return this.def.id; }
  get name() { return this.def.name; }
  get type() { return this.def.type; }

  /** カーブの曲率と設計速度から片勾配 (バンク) を決める */
  private computeBank() {
    const n = this.n, v = this.sec.designSpeed / 3.6, raw: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 2), b = Math.min(n - 1, i + 2);
      const ds = this.s[b] - this.s[a];
      if (ds <= 0 || this.sec.maxBank === 0) { raw.push(0); continue; }
      // 右向き (−tz, tx) への接線の変化 = 右カーブなら +
      const kR = ((this.tx[b] - this.tx[a]) * -this.tz[i] + (this.tz[b] - this.tz[a]) * this.tx[i]) / ds;
      const e = Math.min(this.sec.maxBank, (v * v * Math.abs(kR)) / 9.81 * 0.5);
      raw.push(-Math.sign(kR) * e);
    }
    const st = this.length / Math.max(1, n - 1);
    // 片勾配の すりつけ: 高速道路・大通りは 90 m かけて 変える (S 字で 外側の 車線が 急に 0.6 m 上下して 車が 浮かないように)
    const runoff = this.type === 'expressway' || this.type === 'boulevard' || this.type === 'avenue' ? 90 : 15;
    const sm = movingAverage(raw, Math.max(1, Math.round(runoff / st)));
    for (let i = 0; i < n; i++) this.bank[i] = sm[i];
  }

  /** 設計時の中心の高さ (区間 i の位置 t) */
  level(i: number, t: number) { const j = Math.min(i + 1, this.n - 1); return this.h0[i] + (this.h0[j] - this.h0[i]) * t; }

  /** 区間 i (i..i+1) の位置 t、横位置 off における路面の高さ */
  surfaceH(i: number, t: number, off: number) {
    const j = Math.min(i + 1, this.n - 1);
    const hc = this.h[i] + (this.h[j] - this.h[i]) * t;
    const b = this.bank[i] + (this.bank[j] - this.bank[i]) * t;
    return hc + b * clamp(off, -this.hw, this.hw);
  }
}

export interface RoadHit {
  road: Road;
  i: number; t: number;
  /** 中心線からの横位置 (右 +) */
  off: number;
  /** 舗装端からの距離 (負 = 舗装の上) */
  edge: number;
  s: number;
  /** 路面の高さ */
  h: number;
  /** 縦断勾配 dh/ds */
  grade: number;
  /** 横断勾配 (舗装の上だけ) */
  bank: number;
  tx: number; tz: number;
}

/** 線分の集まり (ガードレール・壁) */
/** y0..y1: 壁のある高さの範囲 (なければ どの高さでも当たる)。立体交差で上下の道路の壁を区別する */
export interface Wall { ax: number; az: number; bx: number; bz: number; y0?: number; y1?: number }

/** これ以上 高さが違う道路どうしは立体交差 (交わらない) */
export const LEVEL_SEP = 3.5;
export interface RailLine { road: Road; kind: 'rail' | 'barrier' | 'tunnel'; side: number; pts: { x: number; z: number; y: number }[] }

const CELL = 32;

/** 線分を空間グリッドに登録する CSR 形式のインデックス */
class SegGrid {
  readonly nx: number; readonly nz: number;
  start!: Int32Array; items!: Int32Array;
  constructor(readonly x0: number, readonly z0: number, x1: number, z1: number, readonly cell: number) {
    this.nx = Math.ceil((x1 - x0) / cell); this.nz = Math.ceil((z1 - z0) / cell);
  }
  build(count: number, bbox: (k: number) => [number, number, number, number]) {
    const cnt = new Int32Array(this.nx * this.nz + 1);
    const span = (k: number) => {
      const [a, b, c, d] = bbox(k);
      return [Math.max(0, Math.floor((a - this.x0) / this.cell)), Math.min(this.nx - 1, Math.floor((c - this.x0) / this.cell)),
        Math.max(0, Math.floor((b - this.z0) / this.cell)), Math.min(this.nz - 1, Math.floor((d - this.z0) / this.cell))];
    };
    for (let k = 0; k < count; k++) { const [i0, i1, j0, j1] = span(k); for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) cnt[j * this.nx + i + 1]++; }
    for (let c = 0; c < this.nx * this.nz; c++) cnt[c + 1] += cnt[c];
    this.start = cnt.slice();
    const fill = cnt.slice();
    this.items = new Int32Array(cnt[this.nx * this.nz]);
    for (let k = 0; k < count; k++) { const [i0, i1, j0, j1] = span(k); for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) this.items[fill[j * this.nx + i]++] = k; }
  }
  cellOf(x: number, z: number) {
    const i = Math.floor((x - this.x0) / this.cell), j = Math.floor((z - this.z0) / this.cell);
    if (i < 0 || j < 0 || i >= this.nx || j >= this.nz) return -1;
    return j * this.nx + i;
  }
}

export class RoadNetwork {
  readonly roads: Road[];
  private grid: SegGrid;
  /** グリッドの要素 → (道路番号, 区間番号) */
  private segRoad!: Int32Array; private segIdx!: Int32Array;
  rails: RailLine[] = [];
  walls: Wall[] = [];
  private wallGrid: SegGrid | null = null;
  maxHw = 0;
  /** 縦断曲線で 動かした 高さの 最大 [m] と その道路 (検査用) */
  profileShift = { max: 0, road: '' };

  constructor(defs: RoadDef[], readonly bounds: { x0: number; x1: number; z0: number; z1: number }) {
    this.roads = defs.map((d, i) => new Road(d, i));
    this.maxHw = Math.max(...this.roads.map((r) => r.hw));
    this.grid = new SegGrid(bounds.x0 - 64, bounds.z0 - 64, bounds.x1 + 64, bounds.z1 + 64, CELL);
    this.buildGrid();
    this.fadeBankAtJunctions();
    this.conformJunctions();
  }

  private buildGrid() {
    const sr: number[] = [], si: number[] = [];
    for (const r of this.roads) for (let i = 0; i < r.n - 1; i++) { sr.push(r.index); si.push(i); }
    this.segRoad = Int32Array.from(sr); this.segIdx = Int32Array.from(si);
    this.grid.build(sr.length, (k) => {
      const r = this.roads[sr[k]], i = si[k], m = r.hw + Math.max(SCALE.verge, r.sec.sidewalk) + 2;
      return [Math.min(r.x[i], r.x[i + 1]) - m, Math.min(r.z[i], r.z[i + 1]) - m, Math.max(r.x[i], r.x[i + 1]) + m, Math.max(r.z[i], r.z[i + 1]) + m];
    });
  }

  /** 位置 (x,z) から半径 rad 以内の道路区間すべて */
  forEachNear(x: number, z: number, rad: number, cb: (r: Road, i: number, t: number, d: number, side: number) => void) {
    // 同じ区間を 2 度呼ばない: 印 (呼び出しごとの番号)。入れ子の呼び出しは Set で (印が 外の呼び出しと ぶつかる)
    const g = this.grid, nested = this.nearDepth++ > 0, seen = nested ? new Set<number>() : null;
    if (!nested && this.nearMark.length !== this.segRoad.length) this.nearMark = new Uint32Array(this.segRoad.length);
    const mark = this.nearMark, stamp = nested ? 0 : ++this.nearStamp;
    const i0 = Math.floor((x - rad - g.x0) / g.cell), i1 = Math.floor((x + rad - g.x0) / g.cell);
    const j0 = Math.floor((z - rad - g.z0) / g.cell), j1 = Math.floor((z + rad - g.z0) / g.cell);
    try {
      for (let j = Math.max(0, j0); j <= Math.min(g.nz - 1, j1); j++) for (let i = Math.max(0, i0); i <= Math.min(g.nx - 1, i1); i++) {
        const c = j * g.nx + i;
        for (let p = g.start[c]; p < g.start[c + 1]; p++) {
          const k = g.items[p];
          if (seen) { if (seen.has(k)) continue; seen.add(k); }
          else { if (mark[k] === stamp) continue; mark[k] = stamp; }
          const r = this.roads[this.segRoad[k]], si = this.segIdx[k];
          // segProject を 中に書いたもの (物を作らない)
          const ax = r.x[si], az = r.z[si], dx = r.x[si + 1] - ax, dz = r.z[si + 1] - az, l2 = dx * dx + dz * dz || 1e-9;
          const t = clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1);
          const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
          if (d <= rad) cb(r, si, t, d, (x - ax) * -dz + (z - az) * dx >= 0 ? 1 : -1);
        }
      }
    } finally { this.nearDepth--; }
  }
  private nearMark = new Uint32Array(0); private nearStamp = 0; private nearDepth = 0;

  /**
   * いちばん「乗っている」道路。舗装の上にいる道路が複数あれば順位の高い方、
   * どれにも乗っていなければ舗装端がいちばん近い道路 (maxEdge まで)。
   * y を渡すと、その高さから LEVEL_SEP 以上 離れた路面 (立体交差の上や下の道路) は選ばない
   */
  /** strict: 高さ y に 近い 道路が なければ null (高さを 無視した 探し直しを しない。トンネルの 上の 地面・高架の 下の 地面) */
  query(x: number, z: number, maxEdge = SCALE.verge + 1.5, y?: number, strict = false): RoadHit | null {
    const c = this.grid.cellOf(x, z);
    if (c < 0) return null;
    const g = this.grid;
    for (let pass = y === undefined ? 1 : 0; pass < (strict && y !== undefined ? 1 : 2); pass++) {
      let best = -1, bestT = 0, bestD = 0, bestSide = 1, bestScore = Infinity;
      for (let p = g.start[c]; p < g.start[c + 1]; p++) {
        const k = g.items[p];
        const r = this.roads[this.segRoad[k]], si = this.segIdx[k];
        const pr = segProject(x, z, r.x[si], r.z[si], r.x[si + 1], r.z[si + 1]);
        const edge = pr.d - r.hw;
        if (edge > maxEdge) continue;
        if (pass === 0 && Math.abs(r.surfaceH(si, pr.t, pr.side * Math.min(pr.d, r.hw)) - y!) > LEVEL_SEP) continue;
        // 舗装の上なら順位で、外なら端までの距離で選ぶ
        const score = edge <= 0 ? -1e9 - r.pri + pr.d / 100 : edge;
        if (score < bestScore) { bestScore = score; best = k; bestT = pr.t; bestD = pr.d; bestSide = pr.side; }
      }
      if (best >= 0) return this.hitOf(this.roads[this.segRoad[best]], this.segIdx[best], bestT, bestSide * bestD);
    }
    return null;
  }

  hitOf(r: Road, i: number, t: number, off: number): RoadHit {
    const j = Math.min(i + 1, r.n - 1);
    const ds = r.s[j] - r.s[i] || 1;
    const onPave = Math.abs(off) <= r.hw;
    let tx = r.tx[i] + (r.tx[j] - r.tx[i]) * t, tz = r.tz[i] + (r.tz[j] - r.tz[i]) * t;
    const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
    return {
      road: r, i, t, off, edge: Math.abs(off) - r.hw, s: r.s[i] + ds * t,
      h: r.surfaceH(i, t, off), grade: (r.h[j] - r.h[i]) / ds,
      bank: onPave ? r.bank[i] + (r.bank[j] - r.bank[i]) * t : 0, tx, tz,
    };
  }

  /** 交差点の近くはバンクをなくす (交わる道路と高さを合わせるため) */
  private fadeBankAtJunctions() {
    for (const r of this.roads) {
      if (r.sec.maxBank === 0) continue;
      for (let i = 0; i < r.n; i++) {
        let dmin = Infinity;
        this.forEachNear(r.x[i], r.z[i], r.hw + this.maxHw + 30, (o, k, t, d) => { if (o !== r && Math.abs(o.level(k, t) - r.h0[i]) <= LEVEL_SEP) dmin = Math.min(dmin, d - o.hw - r.hw); });
        if (dmin < 30) r.bank[i] *= sstep(5, 30, dmin);
      }
    }
  }

  /**
   * 交差点・合流点: 順位の低い道路は、高い道路の舗装の上ではその路面の高さに合わせ、
   * 手前 40 m で なめらかにすりつける
   */
  /**
   * 交差点で格上の道路の縦断を、交わる道路の舗装幅のぶんだけ平らにする。
   * (格下の道路の路面は交点の高さに合わせられるが、舗装の端では格上の道路が坂のぶん
   *  高く/低くなり、段差になるため)
   */
  private flattenCrossings() {
    const RAMP = 20;
    type X = { r: Road; sc: number; w: number; d: number };
    const best = new Map<string, X>();
    for (const o of this.roads) for (let i = 0; i < o.n; i++) {
      this.forEachNear(o.x[i], o.z[i], this.maxHw + 1, (r, k, t, d) => {
        // 高速道路は 平面交差が ない (ランプは conformJunctions で 本線に 合わせる): 本線を 平らに すると 200 km/h で 跳ねる
        if (r.type === 'expressway' || r.pri <= o.pri || d > r.hw || Math.abs(r.level(k, t) - o.h0[i]) > LEVEL_SEP) return;
        const j = Math.min(k + 1, r.n - 1);
        let tx = r.tx[k] + (r.tx[j] - r.tx[k]) * t, tz = r.tz[k] + (r.tz[j] - r.tz[k]) * t;
        const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        const sin = Math.abs(tx * o.tz[i] - tz * o.tx[i]);   // 交わる角
        const key = r.index + ':' + o.index;
        const cur = best.get(key);
        if (!cur || d < cur.d) best.set(key, { r, sc: r.s[k] + (r.s[j] - r.s[k]) * t, w: o.hw / Math.max(0.5, sin) + 1, d });
      });
    }
    for (const { r, sc, w } of best.values()) {
      let k = 0; while (k < r.n - 2 && r.s[k + 1] < sc) k++;
      const j = Math.min(k + 1, r.n - 1), ds = r.s[j] - r.s[k] || 1;
      const hc = r.h[k] + (r.h[j] - r.h[k]) * ((sc - r.s[k]) / ds);
      for (let i = 0; i < r.n; i++) {
        const e = Math.abs(r.s[i] - sc) - w;
        if (e >= RAMP) continue;
        const u = e <= 0 ? 0 : sstep(0, RAMP, e);
        r.h[i] = hc * (1 - u) + r.h[i] * u;
      }
    }
  }

  private conformJunctions() {
    this.flattenCrossings();
    const order = [...this.roads].sort((a, b) => b.pri - a.pri);
    const BLEND = 40;
    for (const r of order) {
      const pin = new Float64Array(r.n).fill(NaN);
      let any = false;
      for (let i = 0; i < r.n; i++) {
        // 覆っている道路のうち順位が最も高いもの、同じ道路なら最も近い区間
        let best = NaN, bestPri = r.pri, bestD = Infinity;
        this.forEachNear(r.x[i], r.z[i], this.maxHw + 1, (o, k, t, d, side) => {
          if (o.pri <= r.pri || d > o.hw + 0.5 || (o.pri === bestPri && d >= bestD) || o.pri < bestPri) return;
          if (Math.abs(o.level(k, t) - r.h0[i]) > LEVEL_SEP) return;      // 立体交差
          bestPri = o.pri; bestD = d; best = o.surfaceH(k, t, side * d);
        });
        if (!Number.isNaN(best)) { pin[i] = best; any = true; }
      }
      if (!any) { this.smoothProfile(r, pin); continue; }
      // 最寄りの固定点までの距離と、その点でのずれ
      const near = new Float64Array(r.n).fill(Infinity), delta = new Float64Array(r.n);
      let lastI = -1;
      for (let i = 0; i < r.n; i++) {
        if (!Number.isNaN(pin[i])) lastI = i;
        if (lastI >= 0) { near[i] = r.s[i] - r.s[lastI]; delta[i] = pin[lastI] - r.h[lastI]; }
      }
      lastI = -1;
      for (let i = r.n - 1; i >= 0; i--) {
        if (!Number.isNaN(pin[i])) lastI = i;
        if (lastI >= 0 && r.s[lastI] - r.s[i] < near[i]) { near[i] = r.s[lastI] - r.s[i]; delta[i] = pin[lastI] - r.h[lastI]; }
      }
      for (let i = 0; i < r.n; i++) {
        if (!Number.isNaN(pin[i])) continue;
        if (near[i] < BLEND) r.h[i] += delta[i] * (1 - sstep(0, BLEND, near[i]));
      }
      for (let i = 0; i < r.n; i++) if (!Number.isNaN(pin[i])) r.h[i] = pin[i];
      this.smoothProfile(r, pin);
    }
  }

  /**
   * 縦断曲線: 勾配の 折れ (2 m で 数 % 変わる 所) を なめらかな 曲線に する。
   * 縦の 曲率を 頂上 (凸) で g / (f v)²、谷 (凹) で 1.44 倍までに 抑える (v = 設計速度、最低 50 km/h)。
   * → 設計速度の f 倍で 頂上から 浮く。上位の 道路に 合わせた 点 (pin) と 両端は 動かさない。
   * 動く量は ふつう 数 cm (折れを 数 m の 曲線へ 均すだけ)
   */
  private smoothProfile(r: Road, pin: Float64Array) {
    const n = r.n; if (n < 3) return;
    // 高速道路・大通りは ゆったり (設計速度の 2.6 倍まで 浮かない)、峠・街路は 1.7 倍 (勢いよく 越えれば 飛ぶ)
    const f = r.type === 'expressway' || r.type === 'boulevard' || r.type === 'avenue' ? 2.6 : 1.7;
    const v = (Math.max(50, r.sec.designSpeed) / 3.6) * f, kC = 9.81 / (v * v), kS = (1.44 * 9.81) / (v * v);
    const h = r.h, s = r.s, before = h.slice();
    for (let it = 0; it < 600; it++) {
      let worst = 0;
      for (let i = 1; i < n - 1; i++) {
        if (!Number.isNaN(pin[i])) continue;
        const d0 = s[i] - s[i - 1], d1 = s[i + 1] - s[i];
        if (d0 < 1e-6 || d1 < 1e-6) continue;
        const d2 = (h[i + 1] - h[i]) / d1 - (h[i] - h[i - 1]) / d0;     // 勾配の 変化
        const k = (2 * d2) / (d0 + d1), lim = k < 0 ? kC : kS;
        const ex = Math.abs(k) - lim;
        if (ex <= 0) continue;
        worst = Math.max(worst, ex);
        // h[i] を dh 動かすと d2 は -dh (1/d0 + 1/d1) 変わる。超えたぶんの 半分だけ 戻す (ゆっくり 広げる)
        h[i] += (0.5 * Math.sign(d2) * ex * (d0 + d1)) / 2 / (1 / d0 + 1 / d1);
      }
      if (worst < 1e-4) break;
    }
    for (let i = 0; i < n; i++) if (Math.abs(h[i] - before[i]) > this.profileShift.max) this.profileShift = { max: Math.abs(h[i] - before[i]), road: r.name };
  }

  /**
   * (x,z) が自分以外の道路の舗装 (+ margin) の上か。立体交差で上や下を通る道路は数えない
   * (自分の路面の高さ = (x,z) にいちばん近い自分の区間の高さ と比べる)
   */
  onOtherRoad(r: Road, x: number, z: number, margin: number) {
    let own = NaN, ownD = Infinity;
    const others: { h: number }[] = [];
    this.forEachNear(x, z, this.maxHw + margin + r.hw, (o, k, t, d) => {
      if (o === r) { if (d < ownD) { ownD = d; own = o.h[k] + (o.h[Math.min(k + 1, o.n - 1)] - o.h[k]) * t; } return; }
      if (d <= o.hw + margin) others.push({ h: o.h[k] + (o.h[Math.min(k + 1, o.n - 1)] - o.h[k]) * t });
    });
    if (Number.isNaN(own)) return others.length > 0;
    return others.some((o) => Math.abs(o.h - own) <= LEVEL_SEP);
  }

  /**
   * 道路 r の 点 i の 左右 (side) の 路肩の外が、同じ高さの 別の道路の 舗装に つながっているか (合流・分岐・交差点 → 柵を 置かない)。
   * 柵の 位置が 別の道路の 舗装の 上なら つながっている。そうでなければ 外側 0.8 m・2 m が どちらも 同じ高さ (±0.6 m) の
   * 別の道路の 舗装なら つながっている。分岐で 間が 開いて 地面が 見えたら 柵を 置く (前は 横 3 m に 道路が あれば 置かなかった →
   * ランプが 本線から 離れていく 高架の 縁に 柵が なかった)
   */
  openToOtherRoad(r: Road, i: number, side: number) {
    const own = r.surfaceH(i, 0, side * r.hw);
    const at = (off: number, margin: number, dh = 0.6) => {
      const x = r.x[i] - r.tz[i] * side * off, z = r.z[i] + r.tx[i] * side * off;
      let hit = false;
      this.forEachNear(x, z, this.maxHw + margin, (o, k, t, d, sd) => {
        if (hit || o === r || o.type === 'railway' || d > o.hw + margin) return;
        if (Math.abs(o.surfaceH(k, t, sd * d) - own) <= dh) hit = true;
      });
      return hit;
    };
    const base = r.hw + SCALE.guardrail.offset;
    // 柵の 位置が 別の道路の 舗装の 上 (重なっている) なら 立体交差でない限り 柵なし。外側だけ 舗装なら 同じ高さ (±0.6 m) のときだけ
    return at(base, 0.3, LEVEL_SEP) || (at(base + 0.8, 0) && at(base + 2.0, 0));
  }

  /** (x,z) の真上か真下を含めて、自分以外の道路の舗装 (+ margin) があるか (橋脚を置けるかの判定) */
  overOtherRoad(r: Road, x: number, z: number, margin: number) {
    let hit = false;
    this.forEachNear(x, z, this.maxHw + margin, (o, _k, _t, d) => { if (o !== r && d <= o.hw + margin) hit = true; });
    return hit;
  }

  /**
   * ガードレールと壁を作る。heightAt は地形の高さ (路肩の外が落ちているかの判定に使う)
   */
  buildWalls(heightAt: (x: number, z: number) => number, extra: Wall[] = [], onPad: (x: number, z: number) => boolean = () => false) {
    this.rails = []; this.walls = [];
    const runs = (ok: boolean[], minLen: number) => {
      // 短い切れ目は埋め、短い区間は消す
      const out = ok.slice();
      for (const want of [false, true]) {
        let i = 0;
        while (i < out.length) {
          if (out[i] !== want) { i++; continue; }
          let j = i; while (j < out.length && out[j] === want) j++;
          if (j - i < minLen && i > 0 && j < out.length) for (let k = i; k < j; k++) out[k] = !want;
          i = j;
        }
      }
      return out;
    };
    for (const r of this.roads) {
      const sec = r.sec;
      if (sec.rails !== 'none') {
        for (const side of [-1, 1]) {
          const off = side * (r.hw + SCALE.guardrail.offset);
          const want: boolean[] = [], open: boolean[] = [];
          for (let i = 0; i < r.n; i++) {
            const px = r.x[i] - r.tz[i] * off, pz = r.z[i] + r.tx[i] * off;
            open.push(this.openToOtherRoad(r, i, side));
            if (open[i] || onPad(px, pz) || r.struct[i] === 1) { want.push(false); continue; }
            if (sec.rails === 'both' || r.struct[i] === 2) { want.push(true); continue; }
            const ox = r.x[i] - r.tz[i] * side * (r.hw + 8), oz = r.z[i] + r.tx[i] * side * (r.hw + 8);
            want.push(r.surfaceH(i, 0, off) - heightAt(ox, oz) > 2.0);
          }
          const st = r.length / Math.max(1, r.n - 1);
          const ok = runs(want, Math.max(2, Math.round(12 / st))).map((v, i) => v && !open[i]);   // 交差点の 口は 短くても 埋めない
          let cur: RailLine | null = null;
          for (let i = 0; i < r.n; i++) {
            if (!ok[i]) { cur = null; continue; }
            if (!cur) { cur = { road: r, kind: 'rail', side, pts: [] }; this.rails.push(cur); }
            cur.pts.push({ x: r.x[i] - r.tz[i] * off, z: r.z[i] + r.tx[i] * off, y: r.surfaceH(i, 0, off) });
          }
        }
      }
      // 柵のない 種別 (街路など) でも、歩道・路肩の すぐ外が 1.5 m 以上 落ちていれば 歩道の 外縁に 柵 (転落防止)
      if (sec.rails === 'none' && r.type !== 'railway') {
        const band = Math.max(SCALE.verge, sec.sidewalk), curb = sec.sidewalk > 0 ? SCALE.curb : 0;
        for (const side of [-1, 1]) {
          const offF = side * (r.hw + band - 0.25);
          const want: boolean[] = [], open: boolean[] = [];
          for (let i = 0; i < r.n; i++) {
            const px = r.x[i] - r.tz[i] * offF, pz = r.z[i] + r.tx[i] * offF;
            open.push(this.openToOtherRoad(r, i, side));
            if (open[i] || onPad(px, pz) || r.struct[i] === 1) { want.push(false); continue; }
            const lo = Math.min(...[0.6, 2.5].map((e) => heightAt(r.x[i] - r.tz[i] * side * (r.hw + band + e), r.z[i] + r.tx[i] * side * (r.hw + band + e))));
            want.push(r.surfaceH(i, 0, side * r.hw) - lo > 1.5);
          }
          const st = r.length / Math.max(1, r.n - 1);
          const ok = runs(want, Math.max(2, Math.round(8 / st))).map((v, i) => v && !open[i]);
          let cur: RailLine | null = null;
          for (let i = 0; i < r.n; i++) {
            if (!ok[i]) { cur = null; continue; }
            if (!cur) { cur = { road: r, kind: 'rail', side, pts: [] }; this.rails.push(cur); }
            cur.pts.push({ x: r.x[i] - r.tz[i] * offF, z: r.z[i] + r.tx[i] * offF, y: r.surfaceH(i, 0, side * r.hw) + curb });
          }
        }
      }
      // トンネルの側壁 (舗装端 + 0.6 m)
      for (const side of [-1, 1]) {
        let cur: RailLine | null = null;
        for (let i = 0; i < r.n; i++) {
          if (r.struct[i] !== 1) { cur = null; continue; }
          if (!cur) { cur = { road: r, kind: 'tunnel', side, pts: [] }; this.rails.push(cur); }
          const off = side * (r.hw + 0.6);
          cur.pts.push({ x: r.x[i] - r.tz[i] * off, z: r.z[i] + r.tx[i] * off, y: r.surfaceH(i, 0, off) });
        }
      }
      if (sec.median > 0 && r.type === 'expressway') {
        let cur: RailLine | null = null;
        for (let i = 0; i < r.n; i++) {
          if (this.onOtherRoad(r, r.x[i], r.z[i], 6)) { cur = null; continue; }
          if (!cur) { cur = { road: r, kind: 'barrier', side: 0, pts: [] }; this.rails.push(cur); }
          cur.pts.push({ x: r.x[i], z: r.z[i], y: r.surfaceH(i, 0, 0) });
        }
      }
    }
    this.rails = this.rails.filter((l) => l.pts.length >= 2);
    for (const l of this.rails) for (let k = 1; k < l.pts.length; k++) {
      const y = (l.pts[k - 1].y + l.pts[k].y) / 2;
      // 上の 範囲 = 車の 基準の 高さが これを 超えたら 飛び越える (ガードレール 0.7 m・分離帯 0.8 m + 車の底 + バンクぶんの 余裕)
      this.walls.push({ ax: l.pts[k - 1].x, az: l.pts[k - 1].z, bx: l.pts[k].x, bz: l.pts[k].z, y0: y - 1.5, y1: y + (l.kind === 'tunnel' ? 6 : l.kind === 'barrier' ? 1.15 : 1.05) });
    }
    // 道路の行き止まり (地図の端) と地図の外周
    const b = this.bounds;
    this.walls.push({ ax: b.x0, az: b.z0, bx: b.x1, bz: b.z0 }, { ax: b.x1, az: b.z0, bx: b.x1, bz: b.z1 }, { ax: b.x1, az: b.z1, bx: b.x0, bz: b.z1 }, { ax: b.x0, az: b.z1, bx: b.x0, bz: b.z0 });
    for (const r of this.roads) for (const end of [0, r.n - 1]) {
      const x = r.x[end], z = r.z[end];
      if (Math.min(x - b.x0, b.x1 - x, z - b.z0, b.z1 - z) > 60) continue;
      const w = r.hw + 1, nx = -r.tz[end], nz = r.tx[end];
      this.walls.push({ ax: x - nx * w, az: z - nz * w, bx: x + nx * w, bz: z + nz * w, y0: r.h[end] - 1.5, y1: r.h[end] + 6 });
    }
    for (const w of extra) this.walls.push(w);
    this.wallGrid = new SegGrid(this.grid.x0, this.grid.z0, b.x1 + 64, b.z1 + 64, 16);
    this.wallGrid.build(this.walls.length, (k) => {
      const w = this.walls[k], m = 4;
      return [Math.min(w.ax, w.bx) - m, Math.min(w.az, w.bz) - m, Math.max(w.ax, w.bx) + m, Math.max(w.az, w.bz) + m];
    });
  }

  /** 位置の近くの壁 (車の大きさ程度の範囲) */
  wallsAt(x: number, z: number, cb: (w: Wall) => void) {
    const g = this.wallGrid; if (!g) return;
    const c = g.cellOf(x, z); if (c < 0) return;
    for (let p = g.start[c]; p < g.start[c + 1]; p++) cb(this.walls[g.items[p]]);
  }

  /** 復帰用: いちばん近い道路の中心線上の点 (遠くても探す。線路は除く) */
  nearest(x: number, z: number, y?: number) {
    // y があれば、高さの違う道路 (立体交差の上・下) は遠いものとして扱う
    const cost = (r: Road, i: number, t: number, d: number) => d + (y === undefined ? 0 : Math.max(0, Math.abs(r.h[i] + (r.h[Math.min(i + 1, r.n - 1)] - r.h[i]) * t - y) - 2) * 10);
    for (const rad of [40, 160, 600]) {
      let best: { r: Road; i: number; t: number; d: number } | null = null, bc = Infinity;
      this.forEachNear(x, z, rad, (r, i, t, d) => { const c = cost(r, i, t, d); if (r.type !== 'railway' && c < bc) { bc = c; best = { r, i, t, d }; } });
      if (best) return best as { r: Road; i: number; t: number; d: number };
    }
    let best = { r: this.roads[0], i: 0, t: 0, d: Infinity };
    for (const r of this.roads) if (r.type !== 'railway') for (let i = 0; i < r.n; i++) { const d = Math.hypot(r.x[i] - x, r.z[i] - z); if (d < best.d) best = { r, i, t: 0, d }; }
    return best;
  }
}

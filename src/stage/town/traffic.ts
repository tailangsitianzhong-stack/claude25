/**
 * 潮見の交通 (M3)。three.js に依存しない (検査ツールからも動かす)。
 *
 * ■ 道路網の見方
 *  - 車線: 道路 × 向き (dir: 道路の点の順 = +1 / 逆 = −1) × 車線番号 (0 = いちばん左 = 走行車線)。左側通行。
 *  - 交差点 (Node): 道路の中心線どうしの交点と、道路の端が別の道路の舗装に載っている所 (T字・ランプの分流/合流・
 *    取付道路の分岐) を 15 m 以内でまとめたもの。高さが LEVEL_SEP 以上違う道路 (立体交差) は交わらない。
 *  - 流入 (Approach) と流出 (Exit): 交差点を通り抜ける道路は両方向に、端で終わる道路は片方向に。一方通行 (ランプ) は +1 だけ。
 *  - 動き (Move): 流入 → 流出。向きの変化が 137° を超えるもの (Uターン) は作らない。右左折は 3 次ベジェの経路。
 *
 * ■ 車の動き
 *  - 追従は IDM (知的運転者モデル)。前の車は「同じ車線で前にいる車」と「前方 35 m の扇形にいる車 (曲がる途中・自車も含む)」。
 *  - カーブの手前で横 G 0.25 g に収まるよう減速。高速は追い越し車線へ移って抜き、空いたら走行車線へ戻る。
 *  - 交差点の決まり:
 *      信号あり (街の補助幹線以上どうし): 青で進む。黄は止まれない時だけ。右折は対向の直進が途切れるまで待つ。
 *      信号なし: 交差点の中に他の向きから来た車がいれば待つ。格下の道路からは一時停止し、格上の道路の車が 4 秒以内に来るなら待つ。
 *      合流 (ランプ → 本線): 本線の外側車線に すき間があるまで加速車線の終わりで待つ。
 *  - 自車 (プレイヤー) も「前の車」と「交差点の中の車」として見る。ぶつけられた車はしばらく止まる。
 *
 * ■ 出し入れ
 *  - 自車のまわり 55〜450 m の道路に、見えない所から湧かせ、520 m より遠くなったら消す (台数は画質で決める)。
 *  - 行き止まり (地図の端のトンネルの奥) に着いた車と、長く動けない遠くの車は消す。
 *
 * ■ 路肩 (curb): 路上駐車の発進・空いた所への駐車・バス停
 *  - 発進: 自車の近くの路上駐車を ときどき走る車に変える。右のウインカーを出し、後ろから来る車が途切れるまで待ってから、
 *    切れ角をつけて (速さに比例した横の動き) 走行車線へ出る。前に 5.5 m 以上あいている車だけ。
 *  - 駐車: 走行車線の車が、前方の空いた枠 (後ろが 5.5 m 以上あいている) へ 左のウインカーで寄って止まり、路上駐車に戻る。
 *  - バス: 幹線の路肩のバス停の 25〜80 m 手前で寄せ、8〜16 秒止まり、発進は同じく後ろを待つ。
 *  - 路肩で止まっている車は、後ろの車の「前の車」にならない (横の位置で見る)。
 *
 * ■ 大型トレーラー: 走る点はトラクタ (前の車) の中心。トレーラーはキングピンに引かれて ついて行く
 *    (後ろの車軸は横へ滑らない = 曲がる時は内側を通る)。前の車・後ろの車との距離は 連結した全体の前端・後端で見る。
 */
import { LEVEL_SEP, type Road, type RoadNetwork } from '../roads';
import { segProject } from '../geom';
import { signalPhase } from './signals';
import { CAR_SPECS, comboSize, type CarSpec } from './car-types';
import type { BusStop, ParkedCar, ParkedIndex } from './parking';
import type { CrossingSystem, GateRun } from './crossings';

export type Turn = 'S' | 'L' | 'R';

export interface Approach { node: TNode; road: Road; dir: 1 | -1; s: number; /** 止まる位置 (前端) */ stopS: number; /** 信号の向き (斜めの交差点で決めた時だけ) */ axis?: 0 | 1 }
export interface Exit { node: TNode; road: Road; dir: 1 | -1; s: number; /** 交差点を出て車線に戻る位置 */ startS: number }
export interface Move { from: Approach; to: Exit; turn: Turn; /** 同じ道路をそのまま進む */ through: boolean; kind: 'normal' | 'merge' | 'diverge' | 'cont' }
export interface TNode {
  id: number; x: number; z: number; y: number; r: number;
  signal: boolean;
  /** 信号の時間配分 (signals.ts の plan) */
  plan: number;
  approaches: Approach[]; exits: Exit[];
  moves: Map<Approach, Move[]>;
  rankMax: number;
  occupants: Set<Agent>;
  /** 合流・分流だけの所 (本線は止めない) */
  parallel: boolean;
}

/** 車種 = CAR_SPECS の番号 */
export type CarKind = number;
/** 車種ごとの 全長・全幅・全高 (トレーラーは連結した全体) */
export const KIND_SIZE: [number, number, number][] = CAR_SPECS.map((c) => { const k = comboSize(c); return [k.L, c.W, k.H]; });
/** 走る点 (車の中心、トレーラーはトラクタの中心) から 前端・後端まで */
export const KIND_FRONT = CAR_SPECS.map((c) => c.L / 2);
export const KIND_BACK = CAR_SPECS.map((c) => comboSize(c).L - c.L / 2);
/** バスが走る道路 */
const BUS_ROADS = new Set(['boulevard', 'avenue', 'arterial', 'collector']);
/** トレーラーが走る道路 (高速・IC・大通り・幹線街路) */
export const TRAILER_ROADS = new Set(['expressway', 'ramp', 'link', 'boulevard', 'avenue', 'arterial']);
/** トレーラーが曲がって入ってよい道路 (幹線街路へは曲がって入らない: 端が行き止まりの T 字路で 狭い街路へ曲がることになるため) */
const TRAILER_TRUNK = new Set(['expressway', 'ramp', 'link', 'boulevard', 'avenue']);
/** トラクターが走る道路 */
const FARM_ROADS = new Set(['farm', 'rural']);
/** 走らせる車種 (すべて) */
export const ENABLED_KINDS = CAR_SPECS.map((_, i) => i);
/** 道路の種類 → 車種表の出やすさの区分 */
function mixClass(t: string): keyof CarSpec['mix'] {
  if (t === 'expressway' || t === 'link' || t === 'ramp') return 'exp';
  if (t === 'farm' || t === 'rural') return 'farm';
  if (t === 'boulevard' || t === 'avenue' || t === 'arterial' || t === 'collector' || t === 'frontage') return 'town';
  if (t === 'local') return 'local';
  return 'rural';
}
function pickW<T>(items: T[], w: (x: T) => number, r: number) {
  let tot = 0; for (const x of items) tot += w(x);
  let p = r * tot;
  for (const x of items) { p -= w(x); if (p <= 0) return x; }
  return items[items.length - 1];
}

export interface Agent {
  id: number; kind: CarKind; color: number;
  /** 走った距離 (タイヤの回転) */
  odo: number;
  road: Road; dir: 1 | -1; lane: number; s: number; v: number;
  /** 横位置 (右 +)。車線変更で目標へ寄っていく */
  off: number;
  i: number;                     // s を含む区間の番号 (キャッシュ)
  turn: { move: Move; pts: Float32Array; cum: Float32Array; len: number; u: number; laneOut: number; y0: number; y1: number; /** 出口の道路で入る位置 (s) */ sOut: number } | null;
  /** 交差点の中を直進中 (占有を外す位置) */
  through: { node: TNode; untilS: number } | null;
  next: { app: Approach; move: Move } | null;
  stopped: boolean;              // 一時停止を済ませた
  v0: number;                    // 望む速度 (道路の種類 × 人ごとの差)
  vf: number;                    // 人ごとの差
  accel: number;
  brake: number;                 // 減速中 (ブレーキランプ)
  crashT: number; stuckT: number; laneT: number;
  x: number; y: number; z: number; heading: number; pitch: number; roll: number;
  dead: boolean;
  /** 横へ動く速さ [m/s] (車線変更・路肩への出入り。向きを少し傾ける) */
  slip: number;
  /** 路肩への出入り */
  curb: Curb | null;
  /** トレーラー: 後ろの車軸の点 (ax, az) と トレーラーの姿勢 */
  art: { ax: number; az: number; x: number; y: number; z: number; heading: number; pitch: number; roll: number } | null;
}
/** 路肩: in = 寄せる (s, lat へ) / stop = バス停で止まる / wait = 発進の前に後ろを待つ / out = 走行車線へ出る */
export interface Curb { phase: 'in' | 'stop' | 'wait' | 'out'; s: number; lat: number; t: number; waitT: number; slot: ParkedCar | null; stop: BusStop | null }

/** 当たり判定の箱 (普通の車は1つ、トレーラーは トラクタとトレーラーの2つ)。中心・向き・半分の長さ・半分の幅 */
export function agentBoxes(a: Agent, cb: (x: number, z: number, heading: number, hl: number, hw: number) => void) {
  const c = CAR_SPECS[a.kind];
  cb(a.x, a.z, a.heading, c.L / 2, c.W / 2);
  if (c.trailer && a.art) cb(a.art.x, a.art.z, a.art.heading, c.trailer.len / 2, c.W / 2);
}

export interface PlayerState { x: number; z: number; y: number; vx: number; vz: number; heading: number }

const ROAD_V: Record<string, number> = { expressway: 92, boulevard: 55, avenue: 50, arterial: 45, collector: 40, local: 30, coast: 55, touge: 40, 'touge-wide': 50, link: 55, ramp: 50, rural: 42, farm: 25 };
const ROAD_W: Record<string, number> = { expressway: 2, boulevard: 4, avenue: 3, arterial: 2.6, collector: 2, frontage: 1.4, local: 1.1, coast: 1.2, touge: 0.25, 'touge-wide': 0.4, link: 0.8, ramp: 0.4, rural: 0.5, farm: 0.15 };

const LAT_G = 0.25 * 9.81;        // カーブで許す横加速度
const LOOK_FAN = 35;

/** 道路の車線の中心 (右 + の横位置) */
export function laneOffset(r: Road, dir: number, k: number) {
  const s = r.sec;
  if (s.oneWay) return 0;
  return -dir * (s.median / 2 + s.innerShoulder + (s.lanesPerSide - 0.5 - k) * s.laneWidth);
}
export const laneCount = (r: Road) => (r.sec.oneWay ? 1 : r.sec.lanesPerSide);

function idxAt(r: Road, s: number, hint = 0) {
  let i = Math.min(Math.max(0, hint), r.n - 2);
  while (i > 0 && r.s[i] > s) i--;
  while (i < r.n - 2 && r.s[i + 1] < s) i++;
  return i;
}
export function pointAt(r: Road, s: number, off: number, i0 = 0) {
  const i = idxAt(r, s, i0), j = i + 1, ds = r.s[j] - r.s[i] || 1, t = Math.min(1, Math.max(0, (s - r.s[i]) / ds));
  let tx = r.tx[i] + (r.tx[j] - r.tx[i]) * t, tz = r.tz[i] + (r.tz[j] - r.tz[i]) * t;
  const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
  const cx = r.x[i] + (r.x[j] - r.x[i]) * t, cz = r.z[i] + (r.z[j] - r.z[i]) * t;
  return { i, t, x: cx - tz * off, z: cz + tx * off, y: r.surfaceH(i, t, off), tx, tz, grade: (r.h[j] - r.h[i]) / ds, bank: r.bank[i] + (r.bank[j] - r.bank[i]) * t };
}

const roadV = (r: Road) => (ROAD_V[r.type] ?? 40) / 3.6;
/** 交差点の中を進む速さ [m/s] */
function turnSpeed(m: Move, g: TrafficGraph) {
  if (m.through) return 40;
  if (m.kind === 'normal') return m.turn === 'S' ? (m.from.node.parallel ? 14 : 9) : m.turn === 'L' ? 5.5 : 6.5;
  if (m.kind === 'cont') return Math.min(roadV(m.to.road), g.vmax.get(m.to.road)![idxAt(m.to.road, m.to.startS)]);
  // 合流・分流: 行き先の道路の速さとカーブ
  const vm = g.vmax.get(m.to.road)!, i = idxAt(m.to.road, m.to.startS);
  return Math.min(roadV(m.to.road), vm[i], m.kind === 'merge' ? 40 : 22);
}

/** 信号の向き: 0 = 東西に走る道路 (signals.ts と townscape の灯器と同じ) */
export function signalAxis(app: Approach) { return app.axis ?? (Math.abs(pointAt(app.road, app.s, 0).tx) > 0.7 ? 0 : 1); }

/** 交差点のグラフ */
export class TrafficGraph {
  nodes: TNode[] = [];
  /** 道路 × 向き → 進む順に並んだ流入 */
  private ahead = new Map<string, Approach[]>();
  /** 道路ごとの、点ごとのカーブの制限速度 [m/s] */
  vmax = new Map<Road, Float32Array>();
  /** 湧かせる場所 (40 m ごと) */
  slots: { road: Road; s: number; x: number; z: number; w: number }[] = [];
  readonly roads: Road[];

  constructor(readonly net: RoadNetwork, signalized: (a: Road, b: Road) => boolean, private planAt?: (x: number, z: number) => number) {
    this.roads = net.roads.filter((r) => r.type !== 'railway');
    this.buildNodes(signalized);
    for (const r of this.roads) {
      const vm = new Float32Array(r.n);
      for (let i = 0; i < r.n; i++) {
        const a = Math.max(0, i - 3), b = Math.min(r.n - 1, i + 3);
        const dth = Math.abs(Math.atan2(r.tx[a] * r.tz[b] - r.tz[a] * r.tx[b], r.tx[a] * r.tx[b] + r.tz[a] * r.tz[b]));
        const k = dth / Math.max(1, r.s[b] - r.s[a]);
        vm[i] = Math.min(40, Math.sqrt(LAT_G / Math.max(k, 1e-5)));
      }
      this.vmax.set(r, vm);
      const w = ROAD_W[r.type] ?? 0;
      if (w > 0) for (let s = 20; s < r.length - 20; s += 40) { const p = pointAt(r, s, 0); this.slots.push({ road: r, s, x: p.x, z: p.z, w }); }
    }
  }

  approachesAhead(r: Road, dir: number) { return this.ahead.get(r.index + ':' + dir) ?? []; }

  private buildNodes(signalized: (a: Road, b: Road) => boolean) {
    const net = this.net, roads = this.roads;
    type Touch = { road: Road; s: number };
    const pts: { x: number; z: number; y: number; touches: Touch[] }[] = [];
    const sOf = (r: Road, i: number, t: number) => r.s[i] + (r.s[Math.min(i + 1, r.n - 1)] - r.s[i]) * t;
    // 1) 道路の端が別の道路の舗装の上 (同じ高さ)
    for (const r of roads) for (const e of [0, r.n - 1]) {
      const touches: Touch[] = [{ road: r, s: r.s[e] }];
      const best = new Map<Road, { d: number; s: number }>();
      net.forEachNear(r.x[e], r.z[e], net.maxHw + 2, (o, k, t, d) => {
        if (o === r || o.type === 'railway' || d > o.hw + 0.5) return;
        if (Math.abs(o.h[k] - r.h[e]) > LEVEL_SEP) return;
        const c = best.get(o); if (!c || d < c.d) best.set(o, { d, s: sOf(o, k, t) });
      });
      for (const [o, c] of best) touches.push({ road: o, s: c.s });
      if (touches.length > 1) pts.push({ x: r.x[e], z: r.z[e], y: r.h[e], touches });
    }
    // 2) 中心線どうしの交点
    for (const r of roads) for (let i = 0; i < r.n - 1; i++) {
      const ax = r.x[i], az = r.z[i], bx = r.x[i + 1], bz = r.z[i + 1];
      net.forEachNear((ax + bx) / 2, (az + bz) / 2, Math.hypot(bx - ax, bz - az) / 2 + 1, (o, k) => {
        if (o.index <= r.index || o.type === 'railway') return;
        const cx = o.x[k], cz = o.z[k], ex = o.x[k + 1], ez = o.z[k + 1];
        const ux = bx - ax, uz = bz - az, vx = ex - cx, vz = ez - cz, den = ux * vz - uz * vx;
        if (Math.abs(den) < 1e-9) return;
        const t = ((cx - ax) * vz - (cz - az) * vx) / den, u = ((cx - ax) * uz - (cz - az) * ux) / den;
        if (t < 0 || t > 1 || u < 0 || u > 1) return;
        const hr = r.h[i] + (r.h[i + 1] - r.h[i]) * t, ho = o.h[k] + (o.h[k + 1] - o.h[k]) * u;
        if (Math.abs(hr - ho) > LEVEL_SEP) return;
        pts.push({ x: ax + ux * t, z: az + uz * t, y: hr, touches: [{ road: r, s: sOf(r, i, t) }, { road: o, s: sOf(o, k, u) }] });
      });
    }
    // 3) 15 m 以内をまとめる。側道 (C) が 関わる点は 36 m まで (本線の交差点と 一つの大きな交差点にする)
    const used = new Uint8Array(pts.length);
    const fr = pts.map((p) => p.touches.some((t) => t.road.type === 'frontage'));
    for (let a = 0; a < pts.length; a++) {
      if (used[a]) continue;
      const group = [a]; used[a] = 1;
      for (let q = 0; q < group.length; q++) for (let b = 0; b < pts.length; b++) {
        if (used[b]) continue;
        const P = pts[group[q]], Q = pts[b];
        if (Math.hypot(P.x - Q.x, P.z - Q.z) < (fr[group[q]] || fr[b] ? 36 : 15) && Math.abs(P.y - Q.y) < LEVEL_SEP) { used[b] = 1; group.push(b); }
      }
      const touch = new Map<Road, number[]>();
      let x = 0, z = 0, y = 0;
      for (const g of group) { x += pts[g].x; z += pts[g].z; y += pts[g].y; for (const t of pts[g].touches) { const l = touch.get(t.road) ?? []; l.push(t.s); touch.set(t.road, l); } }
      x /= group.length; z /= group.length; y /= group.length;
      // 端で接している道路は端の位置に (平均すると「通り抜ける道路」に見えてしまう)
      const sOfRoad = (road: Road, ss: number[]) => ss.find((q) => q < 3) ?? ss.find((q) => q > road.length - 3) ?? ss.reduce((p, q) => p + q, 0) / ss.length;
      this.makeNode(x, z, y, [...touch].map(([road, ss]) => ({ road, s: sOfRoad(road, ss) })), signalized);
    }
    for (const n of this.nodes) for (const a of n.approaches) {
      const key = a.road.index + ':' + a.dir, l = this.ahead.get(key) ?? [];
      l.push(a); this.ahead.set(key, l);
    }
    for (const [key, l] of this.ahead) { const dir = +key.split(':')[1]; l.sort((p, q) => (p.s - q.s) * dir); }
  }

  private mergeDecision(a: Approach, e: Exit) {
    const off0 = laneOffset(e.road, e.dir, 0);
    for (let back = 4; back < 150; back += 2) {
      const s = a.s - a.dir * back;
      if (s <= 0 || s >= a.road.length) return Math.max(0, Math.min(a.road.length, s));
      const p = pointAt(a.road, s, 0);
      let best = Infinity, lat = 0;
      this.net.forEachNear(p.x, p.z, e.road.hw + 8, (o, k, _t, d, side) => { if (o === e.road && d < best) { best = d; lat = d * side; } });
      if (best === Infinity || Math.abs(lat - off0) > 3.2) return s;
    }
    return a.s - a.dir * 150;
  }

  private makeNode(x: number, z: number, y: number, touches: { road: Road; s: number }[], signalized: (a: Road, b: Road) => boolean) {
    const node: TNode = { id: this.nodes.length, x, z, y, r: 0, signal: false, plan: 0, approaches: [], exits: [], moves: new Map(), rankMax: 0, occupants: new Set(), parallel: false };
    const tan = (r: Road, s: number) => { const p = pointAt(r, s, 0); return [p.tx, p.tz]; };
    // 道路ごとの「交差点の箱」の半分の長さ: 交わる道路の幅 / sin(角度) + 横断歩道 (合流のように平行なら短く)
    const clear = (r: Road, s: number) => {
      const [tx, tz] = tan(r, s);
      let c = 3;
      for (const o of touches) {
        if (o.road === r) continue;
        const [ox, oz] = tan(o.road, o.s), sin = Math.abs(tx * oz - tz * ox);
        if (sin < 0.35) continue;
        const walk = o.road.sec.sidewalk > 0 ? o.road.sec.sidewalk + 5.5 : 1.5;
        c = Math.max(c, Math.min(30, o.road.hw / sin + walk));
      }
      return c;
    };
    for (const { road: r, s } of touches) {
      node.rankMax = Math.max(node.rankMax, r.rank);
      const atStart = s < 3, atEnd = s > r.length - 3, c = clear(r, s);
      node.r = Math.max(node.r, c);
      for (const dir of [1, -1] as const) {
        if (r.sec.oneWay && dir < 0) continue;
        // 流入: dir に進んで交差点へ着く (始点で終わる道路には −1 で着く)
        if ((dir > 0 && !atStart) || (dir < 0 && !atEnd)) node.approaches.push({ node, road: r, dir, s, stopS: Math.max(0, Math.min(r.length, s - dir * c)) });
        if ((dir > 0 && !atEnd) || (dir < 0 && !atStart)) node.exits.push({ node, road: r, dir, s, startS: Math.max(0, Math.min(r.length, s + dir * c)) });
      }
    }
    for (const a of node.approaches) {
      const list: Move[] = [];
      const [ax, az] = tan(a.road, a.s);
      const hasThrough = node.exits.some((e) => e.road === a.road && e.dir === a.dir);
      for (const e of node.exits) {
        if (e.road === a.road && e.dir !== a.dir) continue;      // Uターン
        const [ex, ez] = tan(e.road, e.s);
        const hx = ax * a.dir, hz = az * a.dir, ox = ex * e.dir, oz = ez * e.dir;
        const ang = Math.atan2(hx * oz - hz * ox, hx * ox + hz * oz);
        if (Math.abs(ang) > 2.4) continue;
        const through = e.road === a.road;
        const par = Math.abs(ang) < 0.35 && !through;
        // 平行な行き先: 続く道路から分かれる = 分流、ランプの終わり = 合流、道路の終わりから別の道路へ = 続き
        const kind = par ? (hasThrough ? 'diverge' : a.road.sec.oneWay ? 'merge' : 'cont') : 'normal';
        list.push({ from: a, to: e, turn: Math.abs(ang) < 0.5 ? 'S' : ang < 0 ? 'L' : 'R', through, kind });
      }
      node.moves.set(a, list);
      // 合流は、ランプが本線の外側車線に 3.2 m より近づく前 (すりつけの始まり) で決める
      if (list.length && list.every((m) => m.kind === 'merge')) a.stopS = this.mergeDecision(a, list[0].to);
    }
    // 信号: 交差する2本がどちらも対象 (街の補助幹線以上どうし)
    for (const a of touches) for (const b of touches) if (a !== b && signalized(a.road, b.road)) node.signal = true;
    if (node.signal && touches.some((t) => t.road.id === 'ic0-stem')) node.plan = 1;
    if (node.signal && this.planAt) node.plan = this.planAt(x, z);
    // 斜めの道路の交差点: 交わる 2 本が 同じ向きの信号になってしまう時は、東西に近い方を 0、もう一方を 1 に
    if (node.signal && touches.length === 2) {
      const ax = touches.map((t) => Math.abs(pointAt(t.road, t.s, 0).tx));
      if ((ax[0] > 0.7) === (ax[1] > 0.7)) for (const a of node.approaches) a.axis = Math.abs(pointAt(a.road, a.s, 0).tx) === Math.max(...ax) ? 0 : 1;
    }
    node.parallel = [...node.moves.values()].every((l) => l.every((m) => m.through || m.kind !== 'normal'));
    // 交わる道路がある交差点では、道路の続きも普通の直進 (信号・一時停止に従う)。信号の交差点では 平行な側道へ分かれる動きも 信号に従う
    if (!node.parallel) for (const l of node.moves.values()) for (const m of l) if (m.kind === 'cont' || (node.signal && m.kind === 'diverge')) m.kind = 'normal';
    if (node.approaches.length) this.nodes.push(node);
  }
}

/** 交通の本体 */
export class TrafficSim {
  agents: Agent[] = [];
  private nextId = 1;
  private rnd: () => number;
  /** 出す車種 (CAR_SPECS の番号) */
  kinds: number[] = ENABLED_KINDS;
  maxAgents = 36;
  /** 交通を止める道路 (峠アタックの区間など) */
  closed = new Set<Road>();
  stats = { spawned: 0, despawned: 0, entered: 0, redRun: 0, pulledOut: 0, pulledIn: 0, busStops: 0 };
  private slotGrid = new Map<string, number[]>();
  private t = 0;
  /** 路上駐車とバス停 (attachCurb で渡す。なければ路肩の出入りはしない) */
  private parked: ParkedIndex | null = null;
  private stopsByRoad = new Map<Road, BusStop[]>();
  private stopBusy = new Map<BusStop, Agent>();
  private claimed = new Set<ParkedCar>();
  private curbT = 0;

  /** 踏切 (attachCrossings で渡す): 道路ごとの踏切 */
  private crossByRoad = new Map<Road, GateRun[]>();
  attachCrossings(sys: CrossingSystem) {
    this.crossByRoad.clear();
    for (const g of sys.gates) { const l = this.crossByRoad.get(g.lc.road) ?? []; l.push(g); this.crossByRoad.set(g.lc.road, l); }
  }
  /**
   * 踏切の手前で止まるか。d = 車の前端から停止線まで (負 = もう越えた)。
   * 警報が鳴ったら止まる (止まりきれない近さなら そのまま渡る)、遮断かんが動いている間・閉じている間は止まる、
   * 開いていても 渡った先に自分が入る長さのすき間がなければ 止まる (踏切の中で止まらない)
   */
  private crossingStop(a: Agent, g: GateRun, d: number) {
    if (d < -0.3) return false;
    const st = g.state;
    if (st === 'lowering' || st === 'closed' || st === 'raising') return true;
    if (st === 'warn') return a.v < 1 || d > (a.v * a.v) / (2 * 6) - 0.5;
    return this.crossingFull(a, g, a.road, a.dir);
  }
  /** 踏切の先 (反対側の停止線から 自分の長さ + 2 m) に 止まっている車がいるか */
  private crossingFull(a: Agent, g: GateRun, road: Road, dir: 1 | -1) {
    const exit = g.lc.stop.find((q) => q.dir === -dir)!.s, entry = g.lc.stop.find((q) => q.dir === dir)!.s;
    const need = KIND_SIZE[a.kind][0] + 2;
    for (const o of this.agents) {
      if (o === a || o.dead || o.turn || o.road !== road || o.dir !== dir) continue;
      const back = (o.s - exit) * dir - KIND_BACK[o.kind];          // 相手の後端が 出口の線からどれだけ先か
      if ((o.s - entry) * dir > 0 && back < need && o.v < 3) return true;
    }
    return false;
  }
  /** 曲がって入る道路の 入口のすぐ先 (45 m 以内) にある踏切が 渡れない状態か */
  private crossingAfterTurn(a: Agent, m: Move) {
    const list = this.crossByRoad.get(m.to.road);
    if (!list) return false;
    for (const g of list) {
      const d = (g.lc.stop.find((q) => q.dir === m.to.dir)!.s - m.to.startS) * m.to.dir;
      if (d < -1 || d > 45) continue;
      if (g.state !== 'open' || this.crossingFull(a, g, m.to.road, m.to.dir)) return true;
    }
    return false;
  }

  attachCurb(parked: ParkedIndex | null, stops: BusStop[]) {
    this.parked = parked; this.stopsByRoad.clear(); this.stopBusy.clear(); this.claimed.clear();
    for (const st of stops) { const l = this.stopsByRoad.get(st.road) ?? []; l.push(st); this.stopsByRoad.set(st.road, l); }
  }

  constructor(readonly g: TrafficGraph, seed = 12345) {
    let a = seed;
    this.rnd = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    g.slots.forEach((sl, k) => { const key = Math.floor(sl.x / 200) + ',' + Math.floor(sl.z / 200); const l = this.slotGrid.get(key) ?? []; l.push(k); this.slotGrid.set(key, l); });
  }

  /** 1 フレーム。t = 時計 [s] (信号と同じ)。visible = その点が画面に映るか */
  update(dt: number, t: number, player: PlayerState | null, visible: (x: number, y: number, z: number) => boolean) {
    this.t = t;
    const steps = Math.max(1, Math.ceil(dt / 0.05)), h = dt / steps;
    for (let k = 0; k < steps; k++) {
      for (const a of this.agents) this.step(a, h, t, player);
    }
    this.agents = this.agents.filter((a) => !a.dead);
    if (player) this.manage(player, visible, dt);
  }

  // ------------------------------------------------------------------ 出し入れ
  private manage(p: PlayerState, visible: (x: number, y: number, z: number) => boolean, dt: number) {
    for (const a of this.agents) {
      const d = Math.hypot(a.x - p.x, a.z - p.z);
      if (d > 520 || (a.stuckT > 25 && d > 120 && !visible(a.x, a.y + 1, a.z)) || this.closed.has(a.road)) this.kill(a);
      // 幹線から出てしまったバス (行き止まりの先など) は 見えない所で消す
      else if (!a.turn && CAR_SPECS[a.kind].bus && !BUS_ROADS.has(a.road.type) && d > 80 && !visible(a.x, a.y + 1, a.z)) this.kill(a);
      else if (!a.turn && CAR_SPECS[a.kind].trailer && !TRAILER_ROADS.has(a.road.type) && d > 80 && !visible(a.x, a.y + 1, a.z)) this.kill(a);
    }
    this.agents = this.agents.filter((a) => !a.dead);
    for (let tries = 0; tries < 12 && this.agents.length < this.maxAgents; tries++) this.trySpawn(p, visible);
    if (this.parked) this.curbManage(p, visible, dt);
  }

  private kill(a: Agent, quiet = false) {
    a.dead = true; if (!quiet) this.stats.despawned++;
    for (const n of this.g.nodes) n.occupants.delete(a);
    const cb = a.curb;
    if (cb?.stop && this.stopBusy.get(cb.stop) === a) this.stopBusy.delete(cb.stop);
    if (cb?.slot) this.claimed.delete(cb.slot);
  }

  private trySpawn(p: PlayerState, visible: (x: number, y: number, z: number) => boolean) {
    // 自車のまわり 55〜450 m のマスから、重み (道路の種類) つきで1か所
    const R = 450, keys: number[] = [];
    for (let gx = Math.floor((p.x - R) / 200); gx <= Math.floor((p.x + R) / 200); gx++)
      for (let gz = Math.floor((p.z - R) / 200); gz <= Math.floor((p.z + R) / 200); gz++) for (const k of this.slotGrid.get(gx + ',' + gz) ?? []) keys.push(k);
    if (!keys.length) return;
    // 近いほど出やすくする (まわりの街が濃く見えるように)
    const wk = (k: number) => { const q = this.g.slots[k], d = Math.hypot(q.x - p.x, q.z - p.z); return q.w * (d < 150 ? 4 : d < 260 ? 2.2 : 1); };
    let tot = 0; for (const k of keys) tot += wk(k);
    let pick = this.rnd() * tot, sl = this.g.slots[keys[0]];
    for (const k of keys) { pick -= wk(k); if (pick <= 0) { sl = this.g.slots[k]; break; } }
    const r = sl.road;
    if (this.closed.has(r)) return;
    const d = Math.hypot(sl.x - p.x, sl.z - p.z);
    if (d < 55 || d > R) return;
    const s = sl.s + (this.rnd() - 0.5) * 30;
    const dir: 1 | -1 = r.sec.oneWay ? 1 : this.rnd() < 0.5 ? 1 : -1;
    const cls = mixClass(r.type), kind: CarKind = pickW(this.kinds, (k) => CAR_SPECS[k].mix[cls] ?? CAR_SPECS[k].mix.local, this.rnd()), spec = CAR_SPECS[kind];
    if (spec.bus && !BUS_ROADS.has(r.type)) return;
    if (spec.trailer && !TRAILER_ROADS.has(r.type)) return;
    // 幹線街路のトレーラーは、この先で大通りへ出られる向きにだけ出す
    if (spec.trailer && !TRAILER_TRUNK.has(r.type) && !this.g.approachesAhead(r, dir).some((ap) => (ap.stopS - s) * dir > 40 && (ap.node.moves.get(ap) ?? []).some((m) => TRAILER_TRUNK.has(m.to.road.type)))) return;
    const nL = laneCount(r), lane = Math.min(Math.floor(this.rnd() * nL), spec.heavy && r.type === 'expressway' ? Math.max(0, nL - 2) : nL - 1);
    const off = laneOffset(r, dir, lane), q = pointAt(r, s, off);
    if (Math.abs(q.y - p.y) < 30 && visible(q.x, q.y + 1, q.z) && d < 380) return;
    // 交差点の中や近くの車のそばには置かない
    for (const n of this.g.nodes) if (Math.hypot(n.x - q.x, n.z - q.z) < n.r + 8 && Math.abs(n.y - q.y) < LEVEL_SEP) return;
    // 停止線の手前は 止まれる距離 (出る速さから 3 m/s² で) + 10 m より近くに置かない (赤で止まれず 進入しないように)
    const vf = spec.vf * (0.93 + this.rnd() * 0.14), v0 = roadV(r) * vf, vS = Math.min(v0, this.g.vmax.get(r)![q.i]) * 0.85;
    for (const ap of this.g.approachesAhead(r, dir)) if ((s - ap.stopS) * dir > -(10 + vS * vS / 6) && (s - ap.s) * dir < 10) return;
    for (const g of this.crossByRoad.get(r) ?? []) if (Math.abs(s - g.lc.roadS) < 40) return;
    for (const o of this.agents) {
      if (Math.abs(o.y - q.y) > LEVEL_SEP) continue;
      if (Math.hypot(o.x - q.x, o.z - q.z) < 30 + (spec.trailer ? 14 : 0) || (o.art && Math.hypot(o.art.x - q.x, o.art.z - q.z) < 26)) return;
    }
    const color = pickW(spec.paints, (p) => p[1], this.rnd())[0];
    const a: Agent = {
      id: this.nextId++, kind, color, odo: 0,
      road: r, dir, lane, s, v: vS, off, i: q.i,
      turn: null, through: null, next: null, stopped: false, v0, vf, accel: 0, brake: 0, crashT: 0, stuckT: 0, laneT: this.rnd() * 4,
      x: q.x, y: q.y, z: q.z, heading: 0, pitch: 0, roll: 0, dead: false, slip: 0, curb: null, art: null,
    };
    this.pose(a);
    this.agents.push(a); this.stats.spawned++;
  }

  // ------------------------------------------------------------------ 1台を進める
  private step(a: Agent, dt: number, t: number, p: PlayerState | null) {
    if (a.dead) return;
    if (a.crashT > 0) { a.crashT -= dt; a.v = Math.max(0, a.v - 9 * dt); a.brake = 1; this.advance(a, dt); return; }
    const cb = a.curb;
    if (cb && (cb.phase === 'stop' || cb.phase === 'wait')) { this.curbHold(a, cb, dt, p); return; }
    if (!a.turn) this.plan(a);
    if (!a.turn && !cb && CAR_SPECS[a.kind].bus && a.lane === 0) this.busStopAhead(a);
    // 望む速度: 人ごとの速度、カーブの手前の減速
    let vWant = a.v0;
    if (a.road.type === 'expressway') vWant *= [1, 1.07, 1.14][Math.min(2, a.lane)] ?? 1;
    if (a.turn) vWant = Math.min(vWant, turnSpeed(a.turn.move, this.g));
    else {
      if (a.next && !a.next.move.through) {
        this.keepLane(a);
        const vt = turnSpeed(a.next.move, this.g), d = (a.next.app.stopS - a.s) * a.dir;
        vWant = Math.min(vWant, Math.sqrt(vt * vt + 2 * 2.2 * Math.max(0, d - 2)));
      }
      const vm = this.g.vmax.get(a.road)!;
      for (const ahead of [0, 10, 25, 45, 70]) {
        const s2 = a.s + a.dir * ahead;
        if (s2 < 0 || s2 > a.road.length) break;
        const v = vm[idxAt(a.road, s2, a.i)];
        vWant = Math.min(vWant, Math.sqrt(v * v + 2 * 2.0 * Math.max(0, ahead - 5)));
      }
    }
    // 前の障害物 (車・止まる位置) までの距離と、その速度
    let gap = Infinity, vLead = 0;
    const lead = (g: number, v: number) => { if (g < gap) { gap = g; vLead = v; } };
    const half = KIND_FRONT[a.kind];
    // 路肩へ寄せる車: 止まる位置を前の障害物として見る (IDM の最小車間 s0 の分だけ先に置く)
    if (a.curb?.phase === 'in') { const d = (a.curb.s - a.s) * a.dir; lead(Math.max(0.05, d + 2.2), 0); vWant = Math.min(vWant, 9); }
    if (!a.turn) {
      // 止まる位置 (信号・一時停止・合流待ち)
      if (a.next && !this.canEnter(a, a.next.move, t, p, false)) lead((a.next.app.stopS - a.s) * a.dir - half, 0);
      // 道路の終わり (行き止まり)
      if (!a.next) lead((a.dir > 0 ? a.road.length - a.s : a.s) - half - 2, 0);
      // 踏切
      const cr = this.crossByRoad.get(a.road);
      if (cr) for (const g of cr) {
        const d = (g.lc.stop.find((q) => q.dir === a.dir)!.s - a.s) * a.dir - half;
        if (d < 160 && this.crossingStop(a, g, d)) lead(Math.max(0.05, d), 0);
      }
    }
    for (const o of this.agents) {
      if (o === a || o.dead) continue;
      if (Math.abs(o.y - a.y) > LEVEL_SEP) continue;
      const oh = KIND_BACK[o.kind];
      // 合流してくる車: 外側車線の車は、合流の後半に入った車を前の車として見る (横に並んでいれば強く減速)
      const om = o.turn?.move;
      if (!a.turn && om && om.kind !== 'normal' && om.to.road === a.road && om.to.dir === a.dir && a.lane === o.turn!.laneOut) {
        const sEst = o.turn!.sOut - a.dir * (o.turn!.len - o.turn!.u), ds = (sEst - a.s) * a.dir;
        if (ds > 0 && ds < 120) { lead(Math.max(0.1, ds - half - oh), o.v); continue; }
      }
      // 合流中の自分: 合流先の車線で前にいる車 (横に並んでいる車も) に合わせる
      const am = a.turn?.move;
      if (am && am.kind !== 'normal' && !o.turn && o.road === am.to.road && o.dir === am.to.dir && o.lane === a.turn!.laneOut) {
        const sEst = a.turn!.sOut - o.dir * (a.turn!.len - a.turn!.u), dso = (o.s - sEst) * o.dir;
        if (dso > 0 && dso < 60) { lead(dso - half - oh, o.v); continue; }
      }
      // 同じ車線の前の車 (路肩に寄った車は横の位置で見る)
      if (!a.turn && !o.turn && o.road === a.road && o.dir === a.dir && ((o.lane === a.lane && !o.curb) || Math.abs(o.off - laneOffset(a.road, a.dir, a.lane)) < 1.6)) {
        const ds = (o.s - a.s) * a.dir;
        if (ds > 0 && ds < 120) lead(ds - half - oh, o.v);
        continue;
      }
      this.fan(a, o.x, o.z, o.heading, KIND_FRONT[o.kind], o.v, lead, undefined, KIND_SIZE[o.kind][1] / 2);
      if (o.art) this.fan(a, o.art.x, o.art.z, o.art.heading, CAR_SPECS[o.kind].trailer!.len / 2, o.v, lead, undefined, KIND_SIZE[o.kind][1] / 2);
    }
    if (p) this.fan(a, p.x, p.z, p.heading, 2.3, Math.hypot(p.vx, p.vz), lead, p.y);
    // IDM
    const sp = CAR_SPECS[a.kind], s0 = 2.2, T = (a.road.type === 'expressway' ? 1.3 : 1.2) * (sp.heavy ? 1.35 : 1), A = sp.accel, B = sp.heavy ? 2.2 : 2.8;
    const v = a.v, vw = Math.max(0.5, vWant);
    const sStar = s0 + Math.max(0, v * T + (v * (v - vLead)) / (2 * Math.sqrt(A * B)));
    let acc = A * (1 - Math.pow(v / vw, 4)) - (gap < Infinity ? A * (sStar / Math.max(0.1, gap)) ** 2 : 0);
    acc = Math.max(-8, Math.min(A, acc));
    if (gap < 0.3) { acc = -8; }
    a.v = Math.max(0, v + acc * dt);
    if (gap < 0.05) a.v = 0;
    a.brake = acc < -0.6 || (a.v < 0.3 && gap < 10) ? 1 : 0;
    a.accel = acc;
    a.stuckT = a.v < 0.5 ? a.stuckT + dt : 0;
    this.laneChange(a, dt, t);
    this.advance(a, dt);
    this.pose(a);
  }

  /** 曲がる車線にいないまま交差点が近づいたら、直進に変える */
  private keepLane(a: Agent) {
    const nx = a.next!, d = (nx.app.stopS - a.s) * a.dir, n = laneCount(a.road);
    if (d > 45 || n < 2) return;
    const m = nx.move, need = m.kind === 'diverge' || m.turn === 'L' ? 0 : m.turn === 'R' ? n - 1 : a.lane;
    if (need === a.lane && Math.abs(a.off - laneOffset(a.road, a.dir, a.lane)) < 0.3) return;
    const thr = (nx.app.node.moves.get(nx.app) ?? []).find((q) => q.through);
    if (thr) a.next = { app: nx.app, move: thr };
  }

  /** 前方の扇形 (曲がる途中の車・自車・合流してくる車) */
  private fan(a: Agent, x: number, z: number, heading: number, oh: number, ov: number, lead: (g: number, v: number) => void, y?: number, ow = 1.0) {
    if (y !== undefined && Math.abs(y - a.y) > LEVEL_SEP) return;
    const hd = a.turn ? a.heading : a.heading + Math.max(-0.6, Math.min(0.6, Math.atan2(a.slip * a.dir, Math.max(1, a.v))));          // 横の動きで傾けた分は戻す (道路の向き)
    const fx = -Math.sin(hd), fz = -Math.cos(hd);
    const dx = x - a.x, dz = z - a.z, f = dx * fx + dz * fz;
    if (f <= 0 || f > LOOK_FAN) return;
    const l = Math.abs(dx * fz - dz * fx);
    const ofx = -Math.sin(heading), ofz = -Math.cos(heading), cos = fx * ofx + fz * ofz;
    // 横の幅: 同じ向きの車は余裕をみて広く。向かい合う車は 両方の半分の幅 + 30 cm (曲がり終わりに 対向車線で止まっている車を前の車と見ない)
    const w = cos < -0.5 ? KIND_SIZE[a.kind][1] / 2 + ow + 0.3 : KIND_SIZE[a.kind][1] / 2 + 1.1 + (a.turn ? 0.4 : 0);
    if (l > w) return;
    // 曲がっている途中: 向きの先ではなく、これから通る経路 (と出た先の車線) からの距離で見る
    if (a.turn && this.turnPathDist(a, x, z) > KIND_SIZE[a.kind][1] / 2 + ow + 0.25) return;
    if (cos < -0.2 && f > 12) return;      // 遠くの対向車
    lead(f - KIND_FRONT[a.kind] - oh * Math.max(0.5, Math.abs(cos)), Math.max(0, ov * cos));
  }

  /** 曲がる経路の残り (+ 出た先へ 25 m) から点までの距離 */
  private turnPathDist(a: Agent, x: number, z: number) {
    const tr = a.turn!, P = tr.pts, N = tr.cum.length - 1;
    let q = 0; while (q < N - 1 && tr.cum[q + 1] < tr.u) q++;
    let best = Infinity;
    for (let k = q; k < N; k++) best = Math.min(best, segProject(x, z, P[k * 2], P[k * 2 + 1], P[k * 2 + 2], P[k * 2 + 3]).d);
    const ex = P[N * 2] - P[N * 2 - 2], ez = P[N * 2 + 1] - P[N * 2 - 1], el = Math.hypot(ex, ez) || 1;
    best = Math.min(best, segProject(x, z, P[N * 2], P[N * 2 + 1], P[N * 2] + (ex / el) * 25, P[N * 2 + 1] + (ez / el) * 25).d);
    return best;
  }

  /** 次の交差点の動きを決める (まだ決めていなければ) */
  private plan(a: Agent) {
    if (a.next && (a.next.app.stopS - a.s) * a.dir > -0.5) return;
    a.next = null; a.stopped = false;
    const list = this.g.approachesAhead(a.road, a.dir);
    for (const app of list) {
      if ((app.stopS - a.s) * a.dir < -0.5) continue;
      if (a.through && app.node === a.through.node) continue;      // いま まっすぐ通り抜けている交差点を 選び直さない
      let moves = (app.node.moves.get(app) ?? []).filter((m) => !this.closed.has(m.to.road));
      if (!moves.length) return;
      const sp = CAR_SPECS[a.kind];
      // バスは幹線だけ、トレーラーは本線をそのまま (分流しない)
      if (sp.bus) { const b = moves.filter((m) => BUS_ROADS.has(m.to.road.type)); if (b.length) moves = b; }
      // トレーラー: 大通り・高速へ出る動きだけ (なければ そのまま直進)
      if (sp.trailer && a.road.type !== 'expressway') { const ok = moves.filter((m) => TRAILER_TRUNK.has(m.to.road.type)); const th = moves.filter((m) => m.through); moves = ok.length ? ok : th.length ? th : moves; }
      if (sp.trailer && a.road.type === 'expressway') { const b = moves.filter((m) => m.through); const c = moves.filter((m) => m.kind !== 'diverge'); moves = b.length ? b : c.length ? c : moves; }
      // トラクター: 田舎道・農道へ出る動きだけ (なければ そのまま)
      if (sp.tractor) { const f = moves.filter((m) => FARM_ROADS.has(m.to.road.type)); if (f.length) moves = f; }
      // 直進 (同じ道路) を優先。高速の分流は 2 割、街の右左折は 3 割ほど
      const thr = moves.find((m) => m.through);
      let pick: Move;
      if (thr && a.road.type === 'expressway') pick = this.rnd() < 0.2 ? (moves.find((m) => m.kind === 'diverge') ?? thr) : thr;
      else if (thr && this.rnd() < 0.68) pick = thr;
      else {
        const ws = moves.map((m) => (m.through ? 0.5 : (ROAD_W[m.to.road.type] ?? 0.3) + 0.2));
        let r = this.rnd() * ws.reduce((p, q) => p + q, 0); pick = moves[moves.length - 1];
        for (let k = 0; k < moves.length; k++) { r -= ws[k]; if (r <= 0) { pick = moves[k]; break; } }
      }
      a.next = { app, move: pick };
      return;
    }
  }

  /** 交差点に入ってよいか */
  private canEnter(a: Agent, m: Move, t: number, p: PlayerState | null, entering: boolean) {
    const n = m.from.node, dist = (m.from.stopS - a.s) * a.dir;
    if (m.kind === 'diverge') return true;
    if (m.kind === 'merge') {
      // 本線の外側車線のすき間: 合流の間 (いま → 合流点に着く時刻) に、本線の車と横に並ぶ瞬間があれば待つ
      const e = m.to, lane = 0, Lm = Math.max(0, dist) + (m.from.s - m.from.stopS) + 3, ac = CAR_SPECS[a.kind].accel * 1.5, T = (-a.v + Math.sqrt(a.v * a.v + 2 * ac * Lm)) / ac;       // 加速しながら合流点へ
      for (const o of this.agents) {
        if (o === a || o.road !== e.road || o.dir !== e.dir || o.turn || ((o.lane !== lane || o.curb) && Math.abs(o.off - laneOffset(e.road, e.dir, lane)) > 1.8)) continue;
        const dNow = (o.s - e.startS) * e.dir;
        const r0 = dNow + Lm, rT = dNow + o.v * T;          // 自分から見た相手の前後位置 (いま・合流点で)
        // 長く待った車は、少し狭いすき間でも入る (本線の後ろの車がブレーキで合わせる)
        const pat = Math.max(0.25, Math.min(1, 1.3 - a.stuckT / 20)), lo = -(7 + o.v * 0.9) * pat, hi = (8 + KIND_SIZE[o.kind][0] + a.v * 0.5) * (0.5 + pat / 2);
        // 25 秒以上待った車は、通り過ぎる途中ではなく 今と合流点の 2 点だけを見る
        if (a.stuckT > 25 ? (r0 > lo && r0 < hi) || (rT > lo && rT < hi) : Math.min(r0, rT) < hi && Math.max(r0, rT) > lo) return false;
      }
      if (p) {
        const pf = this.projectS(e.road, p.x, p.z);
        if (pf !== null && Math.abs(p.y - e.node.y) < 8) {
          const ds = (pf - e.startS) * e.dir + Math.hypot(p.vx, p.vz) * T;
          if (ds > -20 && ds < 15) return false;
        }
      }
      return true;
    }
    if (n.parallel && m.through) return true;
    if (n.parallel && m.kind === 'cont') {
      // 車線が減る所: 同じ行き先へ入った車が近い間は待つ
      for (const o of n.occupants) if (o !== a && o.turn?.move.to === m.to && Math.hypot(o.x - a.x, o.z - a.z) < KIND_SIZE[a.kind][0] + 6) return false;
      // 隣の車線で先に着いた車 (横切ってしまう)
      for (const o of this.agents) {
        if (o === a || o.turn || o.road !== a.road || o.dir !== a.dir || o.lane === a.lane) continue;
        const ds = (o.s - a.s) * a.dir;
        if (ds > 0.5 && ds < 12 || (Math.abs(ds) <= 0.5 && o.id < a.id)) return false;
      }
      for (const o of this.agents) {
        if (o === a || o.turn || o.road !== m.to.road || o.dir !== m.to.dir) continue;
        const ds = (o.s - m.to.startS) * m.to.dir;
        if (ds > -3 && ds < KIND_BACK[o.kind] + 4) return false;
      }
      return true;
    }
    // 曲がった先のすぐの踏切が 閉じている・詰まっている
    if (!m.through && this.crossingAfterTurn(a, m)) return false;
    // 自車が交差点の中にいれば待つ
    if (p && Math.hypot(p.x - n.x, p.z - n.z) < n.r && Math.abs(p.y - n.y) < LEVEL_SEP && !(m.through && dist > 25)) {
      const fx = -Math.sin(a.heading), fz = -Math.cos(a.heading);
      if ((p.x - a.x) * fx + (p.z - a.z) * fz > 0) return false;
    }
    // 出た先が詰まっていれば入らない (交差点の中で止まらない)
    const half = KIND_FRONT[a.kind];
    if (!m.through || m.kind === 'normal') for (const o of this.agents) {
      if (o === a || o.turn || o.road !== m.to.road || o.dir !== m.to.dir) continue;
      if (o.curb && Math.abs(o.off - laneOffset(o.road, o.dir, 0)) > 1.6) continue;
      const ds = (o.s - m.to.startS) * m.to.dir;
      if (ds > -2 && ds < KIND_BACK[o.kind] + half + 2.5 && o.v < 3) return false;
    }
    // 交差点の中の他の車
    for (const o of n.occupants) {
      if (o === a || o.dead) continue;
      // 同じ流入から先に入った車がまだ近い
      if (Math.hypot(o.x - a.x, o.z - a.z) < half + KIND_BACK[o.kind] + 3 && o.v < 4) return false;
      const om = o.turn?.move ?? (o.through ? null : null);
      const sameApp = om ? om.from === m.from : o.road === a.road && o.dir === a.dir;
      if (sameApp) continue;
      // 対向の直進どうし・同じ流出への左折どうしは同時に入ってよい
      if (n.signal && om && om.from.road === m.from.road && om.turn !== 'R' && m.turn !== 'R') continue;
      if (n.signal && !om && o.road === a.road && m.turn !== 'R') continue;
      return false;
    }
    if (n.signal) {
      const ph = signalPhase(signalAxis(m.from), t, n.plan);
      if (ph === 2) return false;
      // 黄: 止まれない車は入る。停止線で待っていた右折の車も 黄のうちに抜ける (交差の向きは 全赤 2 秒と 交差点の中の車で待つ)
      if (ph === 1 && !(entering || a.v * a.v / (2 * 4) > dist || (m.turn === 'R' && a.v < 3 && dist < KIND_FRONT[a.kind] + 4))) return false;
      if (m.turn === 'R') {
        // 対向から直進・左折で来る車が 45 m 以内にいれば待つ
        for (const o of this.agents) {
          if (o.turn || o.road !== m.from.road || o.dir === m.from.dir) continue;
          const opp = n.approaches.find((q) => q.road === o.road && q.dir === o.dir);
          if (!opp) continue;
          const d2 = (opp.stopS - o.s) * o.dir;
          // 黄: 対向は止まるので、止まりきれない (もう入る) 車だけ待つ (右折の車は 黄で抜ける)
          // 青: 対向の 45 m 以内 (長く待った車は 対向の車の 2.5 秒先まで) に車が来ていれば待つ
          const gap = a.stuckT > 20 ? Math.max(12, o.v * 2.5) : 45;
          // 対向の停止線で止まっている車は 先に行く (向かい合う右折どうしは 番号の小さい方から)
          if (d2 > -1 && d2 < 3 && o.v <= 1 && !(o.next?.move.turn === 'R' && o.id > a.id) && !(ph === 1 && o.next?.move.turn !== 'R')) return false;
          if (ph === 1 ? d2 > -1 && o.v * o.v / (2 * 4) > d2 - 1 && o.v > 1 : d2 > -1 && d2 < gap && o.v > 1) return false;
        }
      }
      return true;
    }
    // 信号なし: 格下の道路は一時停止、格上の道路の車が 4 秒以内に来るなら待つ
    const minor = m.from.road.rank < n.rankMax && !m.from.road.sec.oneWay;
    if (minor && !a.stopped) { if (a.v < 0.6 && dist < KIND_FRONT[a.kind] + 4.5) a.stopped = true; else return false; }
    if (minor || (m.turn === 'R' && !m.through)) {
      for (const o of this.agents) {
        if (o === a || o.turn) continue;
        const app = n.approaches.find((q) => q.road === o.road && q.dir === o.dir);
        if (!app || app === m.from || (app.road.rank < m.from.road.rank)) continue;
        if (app.road === m.from.road && m.turn !== 'R') continue;
        if (app.road === m.from.road && o.next?.move.turn === 'R') continue;       // 向かい合う右折どうしは交わらない
        if (o.v < 0.5 && o.next?.app === app && o.id > a.id) continue;              // 止まって待つ車どうしは番号の順
        const d2 = (app.stopS - o.s) * o.dir;
        if (d2 > -1 && d2 < Math.max(12, o.v * 4)) return false;
      }
      if (p) {
        const fx = -Math.sin(p.heading), fz = -Math.cos(p.heading), dx = n.x - p.x, dz = n.z - p.z, dd = Math.hypot(dx, dz);
        const sp = Math.hypot(p.vx, p.vz);
        if (dd < Math.max(15, sp * 4) && (dx * fx + dz * fz) > 0 && Math.abs(p.y - n.y) < LEVEL_SEP && dd > n.r * 0.5) return false;
      }
    }
    return true;
  }

  /** 道路の上の位置 (中心線への射影)。外れていれば null */
  private projectS(r: Road, x: number, z: number) {
    let best = Infinity, bs = 0;
    this.g.net.forEachNear(x, z, r.hw + 3, (o, k, t, d) => { if (o === r && d < best) { best = d; bs = r.s[k] + (r.s[k + 1] - r.s[k]) * t; } });
    return best < r.hw + 3 ? bs : null;
  }

  /** 車線変更 (高速の追い越し・右左折に備えた車線) */
  private laneChange(a: Agent, dt: number, t: number) {
    const off0 = a.off;
    if (a.curb && !a.turn) { this.curbLateral(a, a.curb, dt); a.slip = (a.off - off0) / dt; return; }
    const want = a.turn ? null : laneOffset(a.road, a.dir, a.lane);
    if (want !== null) { const d = want - a.off; a.off += Math.sign(d) * Math.min(Math.abs(d), 1.1 * dt); }
    a.slip = a.turn ? 0 : (a.off - off0) / dt;
    a.laneT -= dt;
    if (a.turn || a.laneT > 0 || laneCount(a.road) < 2) return;
    a.laneT = 1 + this.rnd() * 2;
    if (Math.abs(a.off - laneOffset(a.road, a.dir, a.lane)) > 0.2) return;
    const nLane = laneCount(a.road);
    let target = a.lane;
    const nx = a.next, dist = nx ? (nx.app.stopS - a.s) * a.dir : Infinity;
    if (nx && !nx.move.through && dist < (a.road.type === 'expressway' ? 900 : 220)) {
      target = nx.move.kind === 'diverge' || nx.move.turn === 'L' ? 0 : nx.move.turn === 'R' ? nLane - 1 : a.lane;
      if (nx.move.kind === 'cont' && laneCount(nx.move.to.road) < nLane) {
        // 車線が減る: 行き先の車線にいちばん近い車線へ
        const want = laneOffset(nx.move.to.road, nx.move.to.dir, 0);
        let bk = a.lane, bd = Infinity;
        for (let k = 0; k < nLane; k++) { const d = Math.abs(laneOffset(a.road, a.dir, k) - want); if (d < bd) { bd = d; bk = k; } }
        target = bk;
      }
      target = a.lane + Math.sign(target - a.lane);
    } else if (a.road.type === 'expressway') {
      // 遅い車に追いついたら右へ、空いていれば左へ戻る
      let slow = false;
      for (const o of this.agents) if (o !== a && !o.turn && o.road === a.road && o.dir === a.dir && o.lane === a.lane) { const ds = (o.s - a.s) * a.dir; if (ds > 0 && ds < 70 && o.v < a.v0 - 2.5) slow = true; }
      const top = CAR_SPECS[a.kind].heavy ? Math.max(0, nLane - 2) : nLane - 1;      // 大型寄りは追い越し車線に入らない
      target = a.lane > top ? a.lane - 1 : slow && a.lane < top ? a.lane + 1 : !slow && a.lane > 0 && this.rnd() < (CAR_SPECS[a.kind].keepLeft ? 0.9 : 0.5) ? a.lane - 1 : a.lane;
    } else if (this.rnd() < 0.05 && dist > 120) target = Math.max(0, Math.min(nLane - 1, a.lane + (CAR_SPECS[a.kind].keepLeft ? -1 : this.rnd() < 0.5 ? -1 : 1)));
    if (target === a.lane) return;
    // 移る車線の前後のすき間
    for (const o of this.agents) {
      if (o === a) continue;
      // 合流してくる車も、合流先の車線の車として見る
      const om = o.turn?.move;
      const os = om && om.kind !== 'normal' && om.to.road === a.road && om.to.dir === a.dir && o.turn!.laneOut === target ? o.turn!.sOut - a.dir * (o.turn!.len - o.turn!.u) : null;
      if (os === null && (o.turn || o.road !== a.road || o.dir !== a.dir || o.lane !== target)) continue;
      if (os === null && o.curb && Math.abs(o.off - laneOffset(a.road, a.dir, target)) > 1.8) continue;
      const ds = ((os ?? o.s) - a.s) * a.dir;
      // 前後の車の 端から端まで (普通の車どうしで 後ろ 7.5 m・前 5.5 m)
      if (ds > -(KIND_BACK[a.kind] + KIND_FRONT[o.kind] + 7.5 + Math.max(0, o.v - a.v) * 2.5) && ds < KIND_FRONT[a.kind] + KIND_BACK[o.kind] + 5.5 + Math.max(0, a.v - o.v) * 1.5) return;
    }
    void t;
    a.lane = target;
  }

  /** 位置を進める。交差点の入口・出口の切り替えもここで */
  private advance(a: Agent, dt: number) {
    const d = a.v * dt;
    a.odo += d;
    if (a.turn) {
      const tr = a.turn;
      tr.u += d;
      if (tr.u >= tr.len) {
        const m = tr.move;
        a.road = m.to.road; a.dir = m.to.dir; a.lane = tr.laneOut; a.s = tr.sOut + a.dir * (tr.u - tr.len);
        a.off = laneOffset(a.road, a.dir, a.lane); a.i = idxAt(a.road, a.s, 0);
        a.turn = null; a.next = null; a.v0 = roadV(a.road) * a.vf;
        // トレーラーは 後ろが交差点を出るまで 交差点にいることにする
        const tail = KIND_BACK[a.kind] - KIND_FRONT[a.kind];
        if (tail > 0.5) a.through = { node: m.from.node, untilS: tr.sOut + a.dir * (tail + 2) };
        else m.from.node.occupants.delete(a);
        this.stats.entered++;
      }
      return;
    }
    const s1 = a.s + a.dir * d;
    if (a.through && (s1 - a.through.untilS) * a.dir >= 0) { a.through.node.occupants.delete(a); a.through = null; }
    // 交差点の入口を越える
    if (a.next && (a.next.app.stopS - s1) * a.dir <= 0) {
      const m = a.next.move;
      if (m.from.node.signal) {
        // 赤になってから 1.5 秒より後に入った (検査用)
        const pl = m.from.node.plan, ph = signalPhase(signalAxis(m.from), this.t, pl), ph2 = signalPhase(signalAxis(m.from), this.t - 1.5, pl);
        if (ph === 2 && ph2 === 2) this.stats.redRun++;
      }
      if (a.through) { a.through.node.occupants.delete(a); a.through = null; }
      m.from.node.occupants.add(a);
      if (m.through) {
        a.through = { node: m.from.node, untilS: m.to.startS + a.dir * Math.max(0, KIND_BACK[a.kind] - KIND_FRONT[a.kind]) };
        a.s = s1; a.next = null;
      } else this.startTurn(a, m, (s1 - a.next.app.stopS) * a.dir);
      return;
    }
    a.s = s1;
    if (a.s < 0 || a.s > a.road.length) this.kill(a);
    else a.i = idxAt(a.road, a.s, a.i);
  }

  private startTurn(a: Agent, m: Move, extra: number) {
    const nOut = laneCount(m.to.road);
    // 左折は左の車線へ、右折は右の車線へ
    let laneOut = m.turn === 'R' ? nOut - 1 : 0;
    if (m.kind === 'merge' || m.kind === 'diverge') laneOut = 0;
    if (m.to.road.type === 'expressway' && m.kind !== 'merge') laneOut = 0;
    // トレーラーの左折 (内回り): 後ろの車輪が内側を通るので、1 本外の車線へ大きく回る
    const big = !!CAR_SPECS[a.kind].trailer && m.turn === 'L' && m.kind === 'normal';
    if (big) laneOut = Math.min(1, nOut - 1);
    const p0 = pointAt(a.road, m.from.stopS, a.off);
    let sOut = m.to.startS, p3 = pointAt(m.to.road, sOut, laneOffset(m.to.road, m.to.dir, laneOut));
    {
      // ほぼ同じ向きへつながる所で、出口の点が 入口の点より後ろ・近すぎるときは 先へずらす (折り返す道筋にしない)
      const hx = p0.tx * a.dir, hz = p0.tz * a.dir, dx = p3.x - p0.x, dz = p3.z - p0.z;
      const along = dx * hx + dz * hz, lat = Math.abs(dx * hz - dz * hx);
      const need = Math.max(6, lat * 3);
      if (hx * p3.tx * m.to.dir + hz * p3.tz * m.to.dir > 0.7 && along < need) {
        sOut = Math.max(0, Math.min(m.to.road.length, sOut + m.to.dir * (need - along)));
        p3 = pointAt(m.to.road, sOut, laneOffset(m.to.road, m.to.dir, laneOut));
      }
    }
    const L = Math.hypot(p3.x - p0.x, p3.z - p0.z), k = L * (big ? 0.5 : 0.42);
    const h0x = p0.tx * a.dir, h0z = p0.tz * a.dir, h1x = p3.tx * m.to.dir, h1z = p3.tz * m.to.dir;
    const N = 14, pts = new Float32Array((N + 1) * 2), cum = new Float32Array(N + 1);
    for (let q = 0; q <= N; q++) {
      const u = q / N, w0 = (1 - u) ** 3, w1 = 3 * u * (1 - u) ** 2, w2 = 3 * u * u * (1 - u), w3 = u ** 3;
      pts[q * 2] = w0 * p0.x + w1 * (p0.x + h0x * k) + w2 * (p3.x - h1x * k) + w3 * p3.x;
      pts[q * 2 + 1] = w0 * p0.z + w1 * (p0.z + h0z * k) + w2 * (p3.z - h1z * k) + w3 * p3.z;
      if (q) cum[q] = cum[q - 1] + Math.hypot(pts[q * 2] - pts[q * 2 - 2], pts[q * 2 + 1] - pts[q * 2 - 1]);
    }
    a.turn = { move: m, pts, cum, len: Math.max(0.1, cum[N]), u: extra, laneOut, y0: p0.y, y1: p3.y, sOut };
    a.next = null;
  }

  /** 位置・向き・傾き */
  private pose(a: Agent) {
    if (a.turn) {
      const tr = a.turn, N = tr.cum.length - 1, u = Math.min(tr.u, tr.len);
      let q = 0; while (q < N - 1 && tr.cum[q + 1] < u) q++;
      const f = (u - tr.cum[q]) / Math.max(1e-6, tr.cum[q + 1] - tr.cum[q]);
      const x0 = tr.pts[q * 2], z0 = tr.pts[q * 2 + 1], x1 = tr.pts[q * 2 + 2], z1 = tr.pts[q * 2 + 3];
      a.x = x0 + (x1 - x0) * f; a.z = z0 + (z1 - z0) * f;
      const k = u / tr.len;
      a.y = tr.y0 + (tr.y1 - tr.y0) * k;
      a.heading = Math.atan2(-(x1 - x0), -(z1 - z0));
      a.pitch = 0; a.roll = 0;
    } else {
      const p = pointAt(a.road, a.s, a.off, a.i);
      a.x = p.x; a.z = p.z; a.y = p.y;
      // 横へ動く分だけ向きを傾ける (右 = heading が減る)
      const h0 = Math.atan2(-p.tx * a.dir, -p.tz * a.dir);
      a.heading = h0 - Math.max(-0.6, Math.min(0.6, Math.atan2(a.slip * a.dir, Math.max(1, a.v))));
      // 向きは後ろの車軸のまわりに変わる (長い車の後ろが 隣の車線へ大きく振れないように)
      if (a.heading !== h0) {
        const sp = CAR_SPECS[a.kind], dR = sp.ovF + sp.wb - sp.L / 2;
        a.x += (Math.sin(h0) - Math.sin(a.heading)) * dR; a.z += (Math.cos(h0) - Math.cos(a.heading)) * dR;
      }
      a.pitch = Math.atan(p.grade * a.dir);
      a.roll = -Math.atan(p.bank) * a.dir;
    }
    if (CAR_SPECS[a.kind].trailer) this.trailerPose(a);
  }

  /** トレーラー: キングピンに引かれ、後ろの車軸の点は キングピンへ向かってだけ動く (横へ滑らない) */
  private trailerPose(a: Agent) {
    const c = CAR_SPECS[a.kind], tr = c.trailer!;
    const axle = (tr.axles[0] + tr.axles[tr.axles.length - 1]) / 2, Dk = axle - tr.kingT;
    const kb = tr.kingU - c.L / 2, sh = Math.sin(a.heading), ch = Math.cos(a.heading);
    const kx = a.x + sh * kb, kz = a.z + ch * kb;
    if (!a.art || Math.hypot(kx - a.art.ax, kz - a.art.az) > Dk * 1.5) {
      a.art = { ax: kx + sh * Dk, az: kz + ch * Dk, x: 0, y: 0, z: 0, heading: a.heading, pitch: 0, roll: 0 };
    }
    const A = a.art;
    let dx = kx - A.ax, dz = kz - A.az;
    const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    A.ax = kx - dx * Dk; A.az = kz - dz * Dk;
    A.heading = Math.atan2(-dx, -dz);
    const back = tr.len / 2 - tr.kingT;           // キングピン → トレーラーの中心
    A.x = kx - dx * back; A.z = kz - dz * back;
    // 高さ: キングピンの所 (トラクタ) と 後ろの車軸の所の路面
    const yk = a.y - Math.sin(a.pitch) * kb;
    let ya = yk;
    if (!a.turn) {
      const sb = a.s - a.dir * (kb + Dk);
      if (sb > 0 && sb < a.road.length) ya = pointAt(a.road, sb, a.off, a.i).y;
    }
    A.pitch = Math.atan((yk - ya) / Dk);
    A.y = yk + (ya - yk) * (back / Dk);
    A.roll = a.roll;
  }

  /** 自車がぶつかった: 相手は止まる */
  bump(a: Agent) { a.crashT = 5; }

  // ------------------------------------------------------------------ 路肩 (路上駐車の発進・駐車・バス停)
  /** 路肩の車の横の動き: 寄せる / 出る。横の速さは前へ進む速さに比例 (切れ角 約 31°) */
  private curbLateral(a: Agent, cb: Curb, dt: number) {
    const lane0 = laneOffset(a.road, a.dir, 0);
    if (cb.phase === 'in') {
      const d = (cb.s - a.s) * a.dir, rest = cb.lat - a.off;
      // 寄せ始め: 残りの横の距離を 31° で寄せられる所から
      // 長い車 (バス) は ゆるく (半分の角度で) 寄せる
      const f = CAR_SPECS[a.kind].L > 7 ? 0.5 : 1;
      if (d < Math.abs(rest) * 1.7 / f + 1.5) a.off += Math.sign(rest) * Math.min(Math.abs(rest), Math.min(1.4, Math.max(0.35, a.v * 0.6)) * f * dt);
      const done = Math.abs(cb.lat - a.off) < 0.02;
      if ((done && d < 0.5 && a.v < 0.6) || d < -2.5) this.curbArrive(a, cb);
    } else if (cb.phase === 'out') {
      const rest = lane0 - a.off;
      if (a.v > 0.2) a.off += Math.sign(rest) * Math.min(Math.abs(rest), Math.min(1.4, a.v * 0.6) * (CAR_SPECS[a.kind].L > 7 ? 0.5 : 1) * dt);
      if (Math.abs(lane0 - a.off) < 0.02) { a.off = lane0; a.lane = 0; a.curb = null; }
    }
  }

  /** 止まっている (バス停・発進待ち) */
  private curbHold(a: Agent, cb: Curb, dt: number, p: PlayerState | null) {
    a.v = 0; a.accel = 0; a.brake = 1; a.slip = 0; a.stuckT = 0;
    cb.t -= dt;
    if (cb.phase === 'stop') { if (cb.t <= 0) { cb.phase = 'wait'; cb.t = 1.5 + this.rnd(); cb.waitT = 0; } }
    else {
      cb.waitT += dt;
      if (cb.t <= 0 && this.curbClear(a, p)) {
        cb.phase = 'out';
        if (cb.stop && this.stopBusy.get(cb.stop) === a) this.stopBusy.delete(cb.stop);
        if (cb.slot) { this.claimed.delete(cb.slot); cb.slot = null; }          // 枠は空いた (ほかの車が止められる)
      } else if (cb.waitT > 40 && cb.slot && !cb.stop) this.curbArrive(a, cb);      // あきらめて止めたまま
    }
    this.pose(a);
  }

  /** 発進してよいか: 走行車線の後ろから来る車・前の車・曲がって入ってくる車・自車 */
  private curbClear(a: Agent, p: PlayerState | null) {
    const lane0 = laneOffset(a.road, a.dir, 0);
    for (const o of this.agents) {
      if (o === a || o.dead) continue;
      if (o.turn) {
        const m = o.turn.move;
        if (m.to.road !== a.road || m.to.dir !== a.dir) continue;
        const ds = (o.turn.sOut - a.dir * (o.turn.len - o.turn.u) - a.s) * a.dir;
        if (ds < 4 && ds > -(KIND_BACK[a.kind] + 10 + o.v * 2.5)) return false;
        continue;
      }
      if (o.road !== a.road || o.dir !== a.dir || Math.abs(o.off - lane0) > 1.9) continue;
      const ds = (o.s - a.s) * a.dir;
      if (ds < 0 ? -ds - KIND_BACK[a.kind] - KIND_FRONT[o.kind] < 8 + o.v * 2.5 : ds - KIND_FRONT[a.kind] - KIND_BACK[o.kind] < 3) return false;
    }
    if (p && Math.abs(p.y - a.y) < 4) {
      const ps = this.projectS(a.road, p.x, p.z);
      if (ps !== null) {
        const ds = (ps - a.s) * a.dir, pv = Math.hypot(p.vx, p.vz);
        if (ds < 0 ? -ds < KIND_BACK[a.kind] + 12 + pv * 2.5 : ds < KIND_FRONT[a.kind] + 6) return false;
      }
    }
    return true;
  }

  /** 寄せ終わった: バスは止まる、ほかの車は路上駐車に戻る */
  private curbArrive(a: Agent, cb: Curb) {
    if (cb.stop) { a.curb = { ...cb, phase: 'stop', t: 8 + this.rnd() * 8 }; a.v = 0; a.off = cb.lat; this.stats.busStops++; this.pose(a); return; }
    const c = cb.slot!, P = this.parked!;
    const fwd = c.side < 0 ? 1 : -1, p = pointAt(c.road, c.s, cb.lat);
    c.kind = a.kind; c.color = a.color; c.odo = a.odo; c.off = cb.lat;
    c.x = p.x; c.y = p.y; c.z = p.z;
    c.heading = Math.atan2(-p.tx * fwd, -p.tz * fwd); c.pitch = Math.atan(p.grade * fwd); c.roll = -Math.atan(p.bank) * fwd;
    P.add(c);
    if (cb.phase === 'in') this.stats.pulledIn++;
    this.kill(a, true);
  }

  /** バス: 前のバス停に寄せるか */
  private busStopAhead(a: Agent) {
    for (const st of this.stopsByRoad.get(a.road) ?? []) {
      if (st.dir !== a.dir || this.stopBusy.has(st)) continue;
      const d = (st.s - a.s) * a.dir;
      if (d < 25 || d > 80) continue;
      if (a.next && (a.next.app.stopS - st.s) * a.dir < 0) continue;
      this.stopBusy.set(st, a);
      a.curb = { phase: 'in', s: st.s, lat: st.lat, t: 0, waitT: 0, slot: null, stop: st };
      return;
    }
  }

  /** 路上駐車の発進と、空いた枠への駐車 (1 秒ごと) */
  private curbManage(p: PlayerState, visible: (x: number, y: number, z: number) => boolean, dt: number) {
    this.curbT -= dt;
    if (this.curbT > 0) return;
    this.curbT = 1;
    const P = this.parked!;
    // 空いた枠: 遠くで しばらく経ったら元に戻す
    for (const c of [...P.free]) {
      if (this.claimed.has(c) || this.t - c.freeT < 40 || Math.hypot(c.x - p.x, c.z - p.z) < 300) continue;
      if (this.agents.some((o) => !o.dead && Math.hypot(o.x - c.x, o.z - c.z) < 12)) continue;
      P.add(c);
    }
    let busy = 0;
    for (const a of this.agents) if (a.curb && !a.curb.stop) busy++;
    if (busy >= 3) return;
    // 発進 (まわりの枠が 3 割以上空いていれば しない: 駐車と釣り合わせる)
    let freeNear = 0, parkedNear = 0;
    for (const c of P.free) if (Math.hypot(c.x - p.x, c.z - p.z) < 170) freeNear++;
    P.near(p.x, p.z, 170, (c) => { if (Math.hypot(c.x - p.x, c.z - p.z) < 170) parkedNear++; });
    if (this.rnd() < 0.35 && freeNear < 0.3 * (freeNear + parkedNear) && this.agents.length < this.maxAgents + 3) {
      const cand: ParkedCar[] = [], seen: ParkedCar[] = [];
      P.near(p.x, p.z, 170, (c) => {
        const d = Math.hypot(c.x - p.x, c.z - p.z);
        if (d < 35 || d > 170 || Math.abs(c.y - p.y) > 40 || this.closed.has(c.road)) return;
        if (P.room(c, 1) < 5.5) return;
        cand.push(c); if (visible(c.x, c.y + 1, c.z)) seen.push(c);
      });
      const pool = seen.length ? seen : cand;
      if (pool.length) this.pullOut(pool[Math.floor(this.rnd() * pool.length)]);
    }
    // 駐車
    if (this.rnd() < 0.8 && P.free.size) {
      for (const a of this.agents) {
        if (a.dead || a.curb || a.turn || a.lane !== 0 || a.v > 16 || a.crashT > 0) continue;
        const sp = CAR_SPECS[a.kind];
        if (sp.bus || sp.trailer || Math.hypot(a.x - p.x, a.z - p.z) > 220) continue;
        for (const c of P.free) {
          if (c.road !== a.road || (c.side < 0 ? 1 : -1) !== a.dir || this.claimed.has(c)) continue;
          if (sp.L > CAR_SPECS[c.kind0].L + 0.2) continue;
          const d = (c.s - a.s) * a.dir;
          if (d < 30 || d > 90 || (a.next && (a.next.app.stopS - c.s) * a.dir < 0)) continue;
          if (P.room(c, -1) < 5.5 || this.agents.some((o) => o !== a && !o.dead && Math.hypot(o.x - c.x, o.z - c.z) < 7 && Math.abs(o.off - laneOffset(a.road, a.dir, 0)) > 1.6)) continue;
          // 縁石の位置は同じ。車の幅で横の位置を変える
          const edge = Math.abs(c.off) + CAR_SPECS[c.kind].W / 2, lat = Math.sign(c.off) * (edge - sp.W / 2);
          this.claimed.add(c);
          a.curb = { phase: 'in', s: c.s, lat, t: 0, waitT: 0, slot: c, stop: null };
          return;
        }
      }
    }
  }

  /** 路上駐車を 走る車に変える (発進待ち) */
  private pullOut(c: ParkedCar) {
    const r = c.road, dir: 1 | -1 = c.side < 0 ? 1 : -1, spec = CAR_SPECS[c.kind];
    const vf = spec.vf * (0.93 + this.rnd() * 0.14), i = idxAt(r, c.s, 0);
    this.parked!.remove(c, this.t);
    const a: Agent = {
      id: this.nextId++, kind: c.kind, color: c.color, odo: c.odo,
      road: r, dir, lane: 0, s: c.s, v: 0, off: c.off, i,
      turn: null, through: null, next: null, stopped: false, v0: roadV(r) * vf, vf, accel: 0, brake: 1, crashT: 0, stuckT: 0, laneT: 4,
      x: c.x, y: c.y, z: c.z, heading: c.heading, pitch: c.pitch, roll: c.roll, dead: false, slip: 0,
      curb: { phase: 'wait', s: c.s, lat: c.off, t: 1.5 + this.rnd() * 2.5, waitT: 0, slot: c, stop: null }, art: null,
    };
    this.claimed.add(c);
    this.pose(a);
    this.agents.push(a); this.stats.pulledOut++;
  }
}

/** 街の信号のある交差点: 中央大通り・南北の街路 (sx*) と 東西の街路 (sz*) が、どちらも補助幹線以上 */
export function townSignalized(a: Road, b: Road) {
  const ns = (r: Road) => r.id === 'avenue' || /^sx-?\d+$/.test(r.id), ew = (r: Road) => /^sz-?\d+$/.test(r.id);
  // 田舎道の環状線が IC の取付道路を横切る所も 信号 (取付道路は車が多く、止まれでは渡れない)
  const stem = (p: Road, q: Road) => p.id === 'ic0-stem' && q.type === 'rural';
  return (((ns(a) && ew(b)) || (ns(b) && ew(a))) && a.rank >= 3 && b.rank >= 3) || stem(a, b) || stem(b, a);
}

export function nearestRoadDistance(r: Road, x: number, z: number) {
  let best = Infinity;
  for (let i = 0; i < r.n - 1; i++) best = Math.min(best, segProject(x, z, r.x[i], r.z[i], r.x[i + 1], r.z[i + 1]).d);
  return best;
}

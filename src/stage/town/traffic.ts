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
 *  - 自車のまわり 180〜550 m の道路に、見えない所から湧かせ、650 m より遠くなったら消す (台数は画質で決める)。
 *  - 行き止まり (地図の端のトンネルの奥) に着いた車と、長く動けない遠くの車は消す。
 */
import { LEVEL_SEP, type Road, type RoadNetwork } from '../roads';
import { segProject } from '../geom';
import { signalPhase } from './signals';
import { CAR_SPECS, type CarSpec } from './car-types';

export type Turn = 'S' | 'L' | 'R';

export interface Approach { node: TNode; road: Road; dir: 1 | -1; s: number; /** 止まる位置 (前端) */ stopS: number }
export interface Exit { node: TNode; road: Road; dir: 1 | -1; s: number; /** 交差点を出て車線に戻る位置 */ startS: number }
export interface Move { from: Approach; to: Exit; turn: Turn; /** 同じ道路をそのまま進む */ through: boolean; kind: 'normal' | 'merge' | 'diverge' | 'cont' }
export interface TNode {
  id: number; x: number; z: number; y: number; r: number;
  signal: boolean;
  approaches: Approach[]; exits: Exit[];
  moves: Map<Approach, Move[]>;
  rankMax: number;
  occupants: Set<Agent>;
  /** 合流・分流だけの所 (本線は止めない) */
  parallel: boolean;
}

/** 車種 = CAR_SPECS の番号 */
export type CarKind = number;
/** 車種ごとの 全長・全幅・全高 */
export const KIND_SIZE: [number, number, number][] = CAR_SPECS.map((c) => [c.L, c.W, c.H]);
/** 走らせる車種 (すべて) */
export const ENABLED_KINDS = CAR_SPECS.map((_, i) => i);
/** 道路の種類 → 車種表の出やすさの区分 */
function mixClass(t: string): keyof CarSpec['mix'] {
  if (t === 'expressway' || t === 'link' || t === 'ramp') return 'exp';
  if (t === 'avenue' || t === 'arterial' || t === 'collector') return 'town';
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
  turn: { move: Move; pts: Float32Array; cum: Float32Array; len: number; u: number; laneOut: number; y0: number; y1: number } | null;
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
}

export interface PlayerState { x: number; z: number; y: number; vx: number; vz: number; heading: number }

const ROAD_V: Record<string, number> = { expressway: 92, avenue: 50, arterial: 45, collector: 40, local: 30, coast: 55, touge: 40, 'touge-wide': 50, link: 55, ramp: 50 };
const ROAD_W: Record<string, number> = { expressway: 2, avenue: 3, arterial: 2.6, collector: 2, local: 1.1, coast: 1.2, touge: 0.25, 'touge-wide': 0.4, link: 0.8, ramp: 0.4 };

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
export function signalAxis(app: Approach) { return Math.abs(pointAt(app.road, app.s, 0).tx) > 0.7 ? 0 : 1; }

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

  constructor(readonly net: RoadNetwork, signalized: (a: Road, b: Road) => boolean) {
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
    // 3) 15 m 以内をまとめる
    const used = new Uint8Array(pts.length);
    for (let a = 0; a < pts.length; a++) {
      if (used[a]) continue;
      const group = [a]; used[a] = 1;
      for (let q = 0; q < group.length; q++) for (let b = 0; b < pts.length; b++) {
        if (used[b]) continue;
        const P = pts[group[q]], Q = pts[b];
        if (Math.hypot(P.x - Q.x, P.z - Q.z) < 15 && Math.abs(P.y - Q.y) < LEVEL_SEP) { used[b] = 1; group.push(b); }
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
    const node: TNode = { id: this.nodes.length, x, z, y, r: 0, signal: false, approaches: [], exits: [], moves: new Map(), rankMax: 0, occupants: new Set(), parallel: false };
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
    node.parallel = [...node.moves.values()].every((l) => l.every((m) => m.through || m.kind !== 'normal'));
    // 交わる道路がある交差点では、道路の続きも普通の直進 (信号・一時停止に従う)
    if (!node.parallel) for (const l of node.moves.values()) for (const m of l) if (m.kind === 'cont') m.kind = 'normal';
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
  stats = { spawned: 0, despawned: 0, entered: 0, redRun: 0 };
  private slotGrid = new Map<string, number[]>();
  private t = 0;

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
    if (player) this.manage(player, visible);
  }

  // ------------------------------------------------------------------ 出し入れ
  private manage(p: PlayerState, visible: (x: number, y: number, z: number) => boolean) {
    for (const a of this.agents) {
      const d = Math.hypot(a.x - p.x, a.z - p.z);
      if (d > 520 || (a.stuckT > 25 && d > 120 && !visible(a.x, a.y + 1, a.z)) || this.closed.has(a.road)) this.kill(a);
    }
    this.agents = this.agents.filter((a) => !a.dead);
    for (let tries = 0; tries < 12 && this.agents.length < this.maxAgents; tries++) this.trySpawn(p, visible);
  }

  private kill(a: Agent) {
    a.dead = true; this.stats.despawned++;
    for (const n of this.g.nodes) n.occupants.delete(a);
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
    const cls = mixClass(r.type), kind: CarKind = pickW(this.kinds, (k) => CAR_SPECS[k].mix[cls], this.rnd()), spec = CAR_SPECS[kind];
    const nL = laneCount(r), lane = Math.min(Math.floor(this.rnd() * nL), spec.heavy && r.type === 'expressway' ? Math.max(0, nL - 2) : nL - 1);
    const off = laneOffset(r, dir, lane), q = pointAt(r, s, off);
    if (Math.abs(q.y - p.y) < 30 && visible(q.x, q.y + 1, q.z) && d < 380) return;
    // 交差点の中や近くの車のそばには置かない
    for (const n of this.g.nodes) if (Math.hypot(n.x - q.x, n.z - q.z) < n.r + 8 && Math.abs(n.y - q.y) < LEVEL_SEP) return;
    for (const ap of this.g.approachesAhead(r, dir)) if ((s - ap.stopS) * dir > -10 && (s - ap.s) * dir < 10) return;
    for (const o of this.agents) if (Math.hypot(o.x - q.x, o.z - q.z) < 30 && Math.abs(o.y - q.y) < LEVEL_SEP) return;
    const vf = spec.vf * (0.93 + this.rnd() * 0.14), v0 = roadV(r) * vf;
    const color = pickW(spec.paints, (p) => p[1], this.rnd())[0];
    const a: Agent = {
      id: this.nextId++, kind, color, odo: 0,
      road: r, dir, lane, s, v: Math.min(v0, this.g.vmax.get(r)![q.i]) * 0.85, off, i: q.i,
      turn: null, through: null, next: null, stopped: false, v0, vf, accel: 0, brake: 0, crashT: 0, stuckT: 0, laneT: this.rnd() * 4,
      x: q.x, y: q.y, z: q.z, heading: 0, pitch: 0, roll: 0, dead: false,
    };
    this.pose(a);
    this.agents.push(a); this.stats.spawned++;
  }

  // ------------------------------------------------------------------ 1台を進める
  private step(a: Agent, dt: number, t: number, p: PlayerState | null) {
    if (a.dead) return;
    if (a.crashT > 0) { a.crashT -= dt; a.v = Math.max(0, a.v - 9 * dt); a.brake = 1; this.advance(a, dt); return; }
    if (!a.turn) this.plan(a);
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
    const half = KIND_SIZE[a.kind][0] / 2;
    if (!a.turn) {
      // 止まる位置 (信号・一時停止・合流待ち)
      if (a.next && !this.canEnter(a, a.next.move, t, p, false)) lead((a.next.app.stopS - a.s) * a.dir - half, 0);
      // 道路の終わり (行き止まり)
      if (!a.next) lead((a.dir > 0 ? a.road.length - a.s : a.s) - half - 2, 0);
    }
    for (const o of this.agents) {
      if (o === a || o.dead) continue;
      if (Math.abs(o.y - a.y) > LEVEL_SEP) continue;
      const oh = KIND_SIZE[o.kind][0] / 2;
      // 合流してくる車: 外側車線の車は、合流の後半に入った車を前の車として見る (横に並んでいれば強く減速)
      const om = o.turn?.move;
      if (!a.turn && om && om.kind !== 'normal' && om.to.road === a.road && om.to.dir === a.dir && a.lane === o.turn!.laneOut) {
        const sEst = om.to.startS - a.dir * (o.turn!.len - o.turn!.u), ds = (sEst - a.s) * a.dir;
        if (ds > 0 && ds < 120) { lead(Math.max(0.1, ds - half - oh), o.v); continue; }
      }
      // 合流中の自分: 合流先の車線で前にいる車 (横に並んでいる車も) に合わせる
      const am = a.turn?.move;
      if (am && am.kind !== 'normal' && !o.turn && o.road === am.to.road && o.dir === am.to.dir && o.lane === a.turn!.laneOut) {
        const sEst = am.to.startS - o.dir * (a.turn!.len - a.turn!.u), dso = (o.s - sEst) * o.dir;
        if (dso > 0 && dso < 60) { lead(dso - half - oh, o.v); continue; }
      }
      if (!a.turn && !o.turn && o.road === a.road && o.dir === a.dir && (o.lane === a.lane || Math.abs(o.off - laneOffset(a.road, a.dir, a.lane)) < 1.6)) {
        const ds = (o.s - a.s) * a.dir;
        if (ds > 0 && ds < 120) lead(ds - half - oh, o.v);
        continue;
      }
      this.fan(a, o.x, o.z, o.heading, oh, o.v, lead);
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
  private fan(a: Agent, x: number, z: number, heading: number, oh: number, ov: number, lead: (g: number, v: number) => void, y?: number) {
    if (y !== undefined && Math.abs(y - a.y) > LEVEL_SEP) return;
    const fx = -Math.sin(a.heading), fz = -Math.cos(a.heading);
    const dx = x - a.x, dz = z - a.z, f = dx * fx + dz * fz;
    if (f <= 0 || f > LOOK_FAN) return;
    const l = Math.abs(dx * fz - dz * fx);
    const w = KIND_SIZE[a.kind][1] / 2 + 1.1 + (a.turn ? 0.4 : 0);
    if (l > w) return;
    const ofx = -Math.sin(heading), ofz = -Math.cos(heading), cos = fx * ofx + fz * ofz;
    if (cos < -0.2 && f > 12) return;      // 遠くの対向車
    lead(f - KIND_SIZE[a.kind][0] / 2 - oh * Math.max(0.5, Math.abs(cos)), Math.max(0, ov * cos));
  }

  /** 次の交差点の動きを決める (まだ決めていなければ) */
  private plan(a: Agent) {
    if (a.next && (a.next.app.stopS - a.s) * a.dir > -0.5) return;
    a.next = null; a.stopped = false;
    const list = this.g.approachesAhead(a.road, a.dir);
    for (const app of list) {
      if ((app.stopS - a.s) * a.dir < -0.5) continue;
      const moves = (app.node.moves.get(app) ?? []).filter((m) => !this.closed.has(m.to.road));
      if (!moves.length) return;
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
        if (o === a || o.road !== e.road || o.dir !== e.dir || o.turn || (o.lane !== lane && Math.abs(o.off - laneOffset(e.road, e.dir, lane)) > 1.8)) continue;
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
        if (ds > -3 && ds < KIND_SIZE[o.kind][0] / 2 + 4) return false;
      }
      return true;
    }
    // 自車が交差点の中にいれば待つ
    if (p && Math.hypot(p.x - n.x, p.z - n.z) < n.r && Math.abs(p.y - n.y) < LEVEL_SEP && !(m.through && dist > 25)) {
      const fx = -Math.sin(a.heading), fz = -Math.cos(a.heading);
      if ((p.x - a.x) * fx + (p.z - a.z) * fz > 0) return false;
    }
    // 出た先が詰まっていれば入らない (交差点の中で止まらない)
    const half = KIND_SIZE[a.kind][0] / 2;
    if (!m.through || m.kind === 'normal') for (const o of this.agents) {
      if (o === a || o.turn || o.road !== m.to.road || o.dir !== m.to.dir) continue;
      const ds = (o.s - m.to.startS) * m.to.dir;
      if (ds > -2 && ds < KIND_SIZE[o.kind][0] / 2 + half + 2.5 && o.v < 3) return false;
    }
    // 交差点の中の他の車
    for (const o of n.occupants) {
      if (o === a || o.dead) continue;
      // 同じ流入から先に入った車がまだ近い
      if (Math.hypot(o.x - a.x, o.z - a.z) < half + KIND_SIZE[o.kind][0] / 2 + 3 && o.v < 4) return false;
      const om = o.turn?.move ?? (o.through ? null : null);
      const sameApp = om ? om.from === m.from : o.road === a.road && o.dir === a.dir;
      if (sameApp) continue;
      // 対向の直進どうし・同じ流出への左折どうしは同時に入ってよい
      if (n.signal && om && om.from.road === m.from.road && om.turn !== 'R' && m.turn !== 'R') continue;
      if (n.signal && !om && o.road === a.road && m.turn !== 'R') continue;
      return false;
    }
    if (n.signal) {
      const ph = signalPhase(signalAxis(m.from), t);
      if (ph === 2) return false;
      if (ph === 1 && !(entering || a.v * a.v / (2 * 4) > dist)) return false;
      if (m.turn === 'R') {
        // 対向から直進・左折で来る車が 45 m 以内にいれば待つ
        for (const o of this.agents) {
          if (o.turn || o.road !== m.from.road || o.dir === m.from.dir) continue;
          const opp = n.approaches.find((q) => q.road === o.road && q.dir === o.dir);
          if (!opp) continue;
          const d2 = (opp.stopS - o.s) * o.dir;
          if (d2 > -1 && d2 < 45 && o.v > 1) return false;
        }
      }
      return true;
    }
    // 信号なし: 格下の道路は一時停止、格上の道路の車が 4 秒以内に来るなら待つ
    const minor = m.from.road.rank < n.rankMax && !m.from.road.sec.oneWay;
    if (minor && !a.stopped) { if (a.v < 0.6 && dist < KIND_SIZE[a.kind][0] / 2 + 4.5) a.stopped = true; else return false; }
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
    const want = a.turn ? null : laneOffset(a.road, a.dir, a.lane);
    if (want !== null) { const d = want - a.off; a.off += Math.sign(d) * Math.min(Math.abs(d), 1.1 * dt); }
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
      const os = om && om.kind !== 'normal' && om.to.road === a.road && om.to.dir === a.dir && o.turn!.laneOut === target ? om.to.startS - a.dir * (o.turn!.len - o.turn!.u) : null;
      if (os === null && (o.turn || o.road !== a.road || o.dir !== a.dir || o.lane !== target)) continue;
      const ds = ((os ?? o.s) - a.s) * a.dir;
      if (ds > -(12 + Math.max(0, o.v - a.v) * 2.5) && ds < 10 + Math.max(0, a.v - o.v) * 1.5) return;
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
        m.from.node.occupants.delete(a);
        a.road = m.to.road; a.dir = m.to.dir; a.lane = tr.laneOut; a.s = m.to.startS + a.dir * (tr.u - tr.len);
        a.off = laneOffset(a.road, a.dir, a.lane); a.i = idxAt(a.road, a.s, 0);
        a.turn = null; a.next = null; a.v0 = roadV(a.road) * a.vf;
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
        const ph = signalPhase(signalAxis(m.from), this.t), ph2 = signalPhase(signalAxis(m.from), this.t - 1.5);
        if (ph === 2 && ph2 === 2) this.stats.redRun++;
      }
      if (a.through) { a.through.node.occupants.delete(a); a.through = null; }
      m.from.node.occupants.add(a);
      if (m.through) {
        a.through = { node: m.from.node, untilS: m.to.startS };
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
    const p0 = pointAt(a.road, m.from.stopS, a.off), p3 = pointAt(m.to.road, m.to.startS, laneOffset(m.to.road, m.to.dir, laneOut));
    const L = Math.hypot(p3.x - p0.x, p3.z - p0.z), k = L * 0.42;
    const h0x = p0.tx * a.dir, h0z = p0.tz * a.dir, h1x = p3.tx * m.to.dir, h1z = p3.tz * m.to.dir;
    const N = 14, pts = new Float32Array((N + 1) * 2), cum = new Float32Array(N + 1);
    for (let q = 0; q <= N; q++) {
      const u = q / N, w0 = (1 - u) ** 3, w1 = 3 * u * (1 - u) ** 2, w2 = 3 * u * u * (1 - u), w3 = u ** 3;
      pts[q * 2] = w0 * p0.x + w1 * (p0.x + h0x * k) + w2 * (p3.x - h1x * k) + w3 * p3.x;
      pts[q * 2 + 1] = w0 * p0.z + w1 * (p0.z + h0z * k) + w2 * (p3.z - h1z * k) + w3 * p3.z;
      if (q) cum[q] = cum[q - 1] + Math.hypot(pts[q * 2] - pts[q * 2 - 2], pts[q * 2 + 1] - pts[q * 2 - 1]);
    }
    a.turn = { move: m, pts, cum, len: Math.max(0.1, cum[N]), u: extra, laneOut, y0: p0.y, y1: p3.y };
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
      return;
    }
    const p = pointAt(a.road, a.s, a.off, a.i);
    a.x = p.x; a.z = p.z; a.y = p.y;
    a.heading = Math.atan2(-p.tx * a.dir, -p.tz * a.dir);
    a.pitch = Math.atan(p.grade * a.dir);
    a.roll = -Math.atan(p.bank) * a.dir;
  }

  /** 自車がぶつかった: 相手は止まる */
  bump(a: Agent) { a.crashT = 5; }
}

/** 街の信号のある交差点: 中央大通り・南北の街路 (sx*) と 東西の街路 (sz*) が、どちらも補助幹線以上 */
export function townSignalized(a: Road, b: Road) {
  const ns = (r: Road) => r.id === 'avenue' || /^sx-?\d+$/.test(r.id), ew = (r: Road) => /^sz-?\d+$/.test(r.id);
  return ((ns(a) && ew(b)) || (ns(b) && ew(a))) && a.rank >= 3 && b.rank >= 3;
}

export function nearestRoadDistance(r: Road, x: number, z: number) {
  let best = Infinity;
  for (let i = 0; i < r.n - 1; i++) best = Math.min(best, segProject(x, z, r.x[i], r.z[i], r.x[i + 1], r.z[i + 1]).d);
  return best;
}

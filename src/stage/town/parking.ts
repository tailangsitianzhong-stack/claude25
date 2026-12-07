/**
 * 路上駐車 (three.js 非依存)。補助幹線以上の街路の路肩 (停車帯) に、止まっている車を置く。
 *  - 左側通行: 道路の左右とも、進む向きに向けて縁石の側に寄せて止める
 *  - 交差点の中心から (交差点の半径 + 16 m) 以内、流入の停止線の 16 m 手前までには置かない
 *  - ほかの道路の舗装にかかる所 (T 字路の取付道路など) には置かない
 *  - 連なって止まる所と、あいている所が混ざる。車種は 生活道路の出やすさ (軽・ワゴン・バンが多め)
 * 位置は決まった乱数で決める (毎回同じ)。
 *
 * バス停 (planBusStops): バスが走る道路 (大通り・幹線街路・補助幹線) の両側に およそ 280〜380 m ごと。
 *   交差点・停止線から 25 m 以上離し、バスが止まる所の前後 (12 m / 10 m) は路上駐車を置かない。標柱は歩道の車道寄り。
 */
import { mulberry32 } from '../geom';
import type { Road, RoadNetwork } from '../roads';
import { CAR_SPECS } from './car-types';
import { pointAt, type TrafficGraph } from './traffic';
import type { LevelCrossing } from './blocks';

export interface ParkedCar {
  id: number; kind: number; color: number;
  /** 描画 (traffic-scene) が動いている車と同じ形で扱えるように */
  odo: number; v: number; brake: number; crashT: number; turn: null; next: null;
  x: number; y: number; z: number; heading: number; pitch: number; roll: number;
  road: Road; s: number; side: 1 | -1;
  /** 道路の中心線からの横の位置 (右 +) */
  off: number;
  /** はじめに置いた車種 (枠の長さの目安) */
  kind0: number;
  /** 枠が空いた時刻 (走り出した後) */
  freeT: number;
}

export interface BusStop {
  road: Road; s: number; dir: 1 | -1;
  /** 止まったバスの中心の横の位置 (右 +) */
  lat: number;
  /** 標柱の位置と、道路の進む向き (標柱の板の向き) */
  x: number; y: number; z: number; heading: number;
  /** 屋根つきの待合所を置く (歩道が広い所) */
  shelter: boolean;
}

const BUS_L = 10.43, BUS_W = 2.485;
const STOP_TYPES = new Set(['boulevard', 'avenue', 'arterial', 'collector']);

/** バス停 */
export function planBusStops(net: RoadNetwork, g: TrafficGraph, avoid: (x: number, z: number) => boolean = () => false, seed = 7351, levels: LevelCrossing[] = []): BusStop[] {
  const rnd = mulberry32(seed), out: BusStop[] = [];
  for (const r of net.roads) {
    if (!STOP_TYPES.has(r.type) || r.sec.oneWay || r.sec.outerShoulder < 2.5 || r.sec.sidewalk < 2) continue;
    const sec = r.sec, inner = sec.median / 2 + sec.innerShoulder + sec.lanesPerSide * sec.laneWidth;
    const stops: number[] = [];
    for (const n of g.nodes) for (const a of n.approaches) if (a.road === r) stops.push(a.stopS);
    // 踏切の前後は 停止線と同じように避ける (踏切の中心の前後 10 m に 停止線があるものとして)
    for (const lc of levels) if (lc.road === r) stops.push(lc.roadS - 10, lc.roadS + 10);
    for (const dir of [1, -1] as const) {
      const side = -dir;           // 左側通行: +s へ進む車線は左 (off < 0)
      let s = 60 + rnd() * 160;
      while (s < r.length - 40) {
        const p = pointAt(r, s, 0);
        let ok = true;
        for (const n of g.nodes) if (Math.hypot(n.x - p.x, n.z - p.z) < n.r + 25 + BUS_L / 2) { ok = false; break; }
        if (ok) for (const st of stops) if (Math.abs(st - s) < 25 + BUS_L / 2) { ok = false; break; }
        // ほかの道路の舗装・トンネル・高架の上は避ける
        if (ok && r.struct[p.i]) ok = false;
        // 標柱: バスの前の扉のあたり、歩道の車道寄り
        const sp = s + dir * (BUS_L / 2 - 1.2), pole = pointAt(r, sp, side * (r.hw + 0.55));
        if (ok) net.forEachNear(pole.x, pole.z, 4, (o, i, t, d) => { if (o !== r && o.type !== 'railway' && Math.abs(o.level(i, t) - p.y) < 3 && d < o.hw + 3) ok = false; });
        if (ok && avoid(pole.x, pole.z)) ok = false;
        if (!ok) { s += 15; continue; }
        out.push({
          road: r, s, dir, lat: side * (inner + sec.outerShoulder - 0.35 - BUS_W / 2),
          x: pole.x, y: pole.y + 0.15, z: pole.z, heading: Math.atan2(-pole.tx * dir, -pole.tz * dir), shelter: sec.sidewalk >= 3.5 && rnd() < 0.6,
        });
        s += 340 + rnd() * 160;
      }
    }
  }
  return out;
}

/** 路肩に止める道路 (種類 → 路肩のどのくらいが埋まるか) */
const FILL: Record<string, number> = { boulevard: 0.4, avenue: 0.5, arterial: 0.55, collector: 0.45 };
const NODE_CLEAR = 16, STOP_CLEAR = 16, EDGE_CLEAR = 0.6;

export function buildParking(net: RoadNetwork, g: TrafficGraph, busStops: BusStop[] = [], seed = 20240611, levels: LevelCrossing[] = []): ParkedCar[] {
  const rnd = mulberry32(seed), out: ParkedCar[] = [];
  // 駐車に向く車 (大きい車・箱車・タクシーは少なめ)
  const wk = (k: number) => { const c = CAR_SPECS[k]; return c.mix.local * (c.id === 'truck-2t-box' ? 0.5 : c.id === 'taxi' ? 0.3 : 1); };
  const pick = () => {
    let tot = 0; for (let k = 0; k < CAR_SPECS.length; k++) tot += wk(k);
    let p = rnd() * tot;
    for (let k = 0; k < CAR_SPECS.length; k++) { p -= wk(k); if (p <= 0) return k; }
    return 0;
  };
  const color = (k: number) => { const pa = CAR_SPECS[k].paints; let t = 0; for (const q of pa) t += q[1]; let p = rnd() * t; for (const q of pa) { p -= q[1]; if (p <= 0) return q[0]; } return pa[0][0]; };
  let id = 1;
  for (const r of net.roads) {
    const fill = FILL[r.type];
    if (!fill || r.sec.oneWay || r.sec.outerShoulder < 2.5) continue;
    const sec = r.sec, inner = sec.median / 2 + sec.innerShoulder + sec.lanesPerSide * sec.laneWidth;
    // この道路の流入の停止線 (s)
    const stops: number[] = [];
    for (const n of g.nodes) for (const a of n.approaches) if (a.road === r) stops.push(a.stopS);
    // 踏切の前後は 停止線と同じように避ける (踏切の中心の前後 10 m に 停止線があるものとして)
    for (const lc of levels) if (lc.road === r) stops.push(lc.roadS - 10, lc.roadS + 10);
    for (const side of [-1, 1] as const) {
      // バス停の前後 (バスが寄せて止まり、また出る所)
      const busZones = busStops.filter((b) => b.road === r && -b.dir === side).map((b) => [b.s - b.dir * (BUS_L / 2 + 12), b.s + b.dir * (BUS_L / 2 + 10)].sort((p, q) => p - q));
      let s = 12 + rnd() * 20, lastEnd = -1e9;
      while (s < r.length - 12) {
        const k = pick(), c = CAR_SPECS[k];
        const half = c.L / 2;
        s = Math.max(s, lastEnd + 0.5 + half);       // 前の車の後ろ + すき間
        // 止める位置の決め方: 連続 (fill の確率) か、あいている
        if (rnd() > fill) { s += 6 + rnd() * 22; continue; }
        const lat = inner + sec.outerShoulder - 0.35 - c.W / 2 + (rnd() - 0.5) * 0.16;
        const off = side * lat, yaw = (rnd() - 0.5) * 0.05;
        const p = pointAt(r, s, off);
        const fwd = side < 0 ? 1 : -1;        // 左 (off < 0) は +s 向きの車線
        let ok = true;
        // 交差点・停止線から離す
        for (const n of g.nodes) if (Math.hypot(n.x - p.x, n.z - p.z) < n.r + NODE_CLEAR + half) { ok = false; break; }
        if (ok) for (const st of stops) if (Math.abs(st - s) < STOP_CLEAR + half) { ok = false; break; }
        if (ok) for (const [z0, z1] of busZones) if (s + half > z0 && s - half < z1) { ok = false; break; }
        // 車体の 4 隅がほかの道路の舗装にかからない
        if (ok) {
          const hd = Math.atan2(-p.tx * fwd, -p.tz * fwd) + yaw, fx = -Math.sin(hd), fz = -Math.cos(hd), rx = -fz, rz = fx;
          for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
            const qx = p.x + fx * a * half + rx * b * c.W / 2, qz = p.z + fz * a * half + rz * b * c.W / 2;
            net.forEachNear(qx, qz, 3, (o, i, t, d) => { if (o !== r && o.type !== 'railway' && Math.abs(o.level(i, t) - p.y) < 3 && d - o.hw < EDGE_CLEAR) ok = false; });
            if (!ok) break;
          }
          if (ok) {
            out.push({ id: 1e6 + id++, kind: k, color: color(k), odo: rnd() * 6, v: 0, brake: 0, crashT: 0, turn: null, next: null, x: p.x, y: p.y, z: p.z, heading: hd, pitch: Math.atan(p.grade * fwd), roll: -Math.atan(p.bank) * fwd, road: r, s, side, off, kind0: k, freeT: 0 });
          }
        }
        lastEnd = s + half;
        s += c.L + 0.5 + (rnd() < 0.4 ? rnd() * 1.2 : 3 + rnd() * 14);
      }
    }
  }
  return out;
}

/**
 * 駐車車両の空間索引 (50 m のマス)。list はすべての枠、いま止まっている車だけがマスに入る。
 * 枠のおよそ 8 % は はじめから空き (走ってきた車が止める所)。
 */
export class ParkedIndex {
  private cells = new Map<number, ParkedCar[]>();
  /** 空いている枠 */
  readonly free = new Set<ParkedCar>();
  /** 道路 × 側ごとの枠 (s の順) */
  private rows = new Map<string, ParkedCar[]>();
  constructor(readonly list: ParkedCar[], freeShare = 0.08) {
    const rnd = mulberry32(99173);
    for (const c of list) {
      const key = c.road.index + ':' + c.side, row = this.rows.get(key) ?? [];
      row.push(c); this.rows.set(key, row);
      if (rnd() < freeShare) { c.freeT = -1e9; this.free.add(c); } else this.cell(c).push(c);
    }
    for (const row of this.rows.values()) row.sort((p, q) => p.s - q.s);
  }
  private static key(gx: number, gz: number) { return gx * 100003 + gz; }
  private cell(c: ParkedCar) {
    const k = ParkedIndex.key(Math.floor(c.x / 50), Math.floor(c.z / 50));
    let l = this.cells.get(k); if (!l) { l = []; this.cells.set(k, l); }
    return l;
  }
  /** 車が走り出した (枠が空く) */
  remove(c: ParkedCar, t: number) {
    const l = this.cell(c), i = l.indexOf(c);
    if (i >= 0) l.splice(i, 1);
    c.freeT = t; this.free.add(c);
  }
  /** 枠に車が止まった */
  add(c: ParkedCar) {
    if (!this.free.delete(c)) return;
    this.cell(c).push(c);
  }
  /** 前 (sgn = 1) か後ろ (−1) の、止まっている車までのあき [m] (車の向きで) */
  room(c: ParkedCar, sgn: 1 | -1) {
    const fwd = c.side < 0 ? 1 : -1, half = CAR_SPECS[c.kind].L / 2;
    let best = Infinity;
    for (const o of this.rows.get(c.road.index + ':' + c.side) ?? []) {
      if (o === c || this.free.has(o)) continue;
      const ds = (o.s - c.s) * fwd * sgn;
      if (ds > 0) best = Math.min(best, ds - half - CAR_SPECS[o.kind].L / 2);
    }
    return best;
  }
  /** (x, z) から rad 以内のマスの車を呼ぶ (マス単位なので、距離はあとで見る) */
  near(x: number, z: number, rad: number, cb: (c: ParkedCar) => void) {
    for (let gx = Math.floor((x - rad) / 50); gx <= Math.floor((x + rad) / 50); gx++)
      for (let gz = Math.floor((z - rad) / 50); gz <= Math.floor((z + rad) / 50); gz++) { const l = this.cells.get(ParkedIndex.key(gx, gz)); if (l) for (const c of l) cb(c); }
  }
}

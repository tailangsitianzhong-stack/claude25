/**
 * 路上駐車 (three.js 非依存)。補助幹線以上の街路の路肩 (停車帯) に、止まっている車を置く。
 *  - 左側通行: 道路の左右とも、進む向きに向けて縁石の側に寄せて止める
 *  - 交差点の中心から (交差点の半径 + 16 m) 以内、流入の停止線の 16 m 手前までには置かない
 *  - ほかの道路の舗装にかかる所 (T 字路の取付道路など) には置かない
 *  - 連なって止まる所と、あいている所が混ざる。車種は 生活道路の出やすさ (軽・ワゴン・バンが多め)
 * 位置は決まった乱数で決める (毎回同じ)。
 */
import { mulberry32 } from '../geom';
import type { Road, RoadNetwork } from '../roads';
import { CAR_SPECS } from './car-types';
import { pointAt, type TrafficGraph } from './traffic';

export interface ParkedCar {
  id: number; kind: number; color: number;
  /** 描画 (traffic-scene) が動いている車と同じ形で扱えるように */
  odo: number; v: number; brake: number; crashT: number; turn: null; next: null;
  x: number; y: number; z: number; heading: number; pitch: number; roll: number;
  road: Road; s: number; side: 1 | -1;
}

/** 路肩に止める道路 (種類 → 路肩のどのくらいが埋まるか) */
const FILL: Record<string, number> = { avenue: 0.5, arterial: 0.55, collector: 0.45 };
const NODE_CLEAR = 16, STOP_CLEAR = 16, EDGE_CLEAR = 0.6;

export function buildParking(net: RoadNetwork, g: TrafficGraph, seed = 20240611): ParkedCar[] {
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
    for (const side of [-1, 1] as const) {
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
        // 車体の 4 隅がほかの道路の舗装にかからない
        if (ok) {
          const hd = Math.atan2(-p.tx * fwd, -p.tz * fwd) + yaw, fx = -Math.sin(hd), fz = -Math.cos(hd), rx = -fz, rz = fx;
          for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
            const qx = p.x + fx * a * half + rx * b * c.W / 2, qz = p.z + fz * a * half + rz * b * c.W / 2;
            net.forEachNear(qx, qz, 3, (o, i, t, d) => { if (o !== r && o.type !== 'railway' && Math.abs(o.level(i, t) - p.y) < 3 && d - o.hw < EDGE_CLEAR) ok = false; });
            if (!ok) break;
          }
          if (ok) {
            out.push({ id: 1e6 + id++, kind: k, color: color(k), odo: rnd() * 6, v: 0, brake: 0, crashT: 0, turn: null, next: null, x: p.x, y: p.y, z: p.z, heading: hd, pitch: Math.atan(p.grade * fwd), roll: -Math.atan(p.bank) * fwd, road: r, s, side });
          }
        }
        lastEnd = s + half;
        s += c.L + 0.5 + (rnd() < 0.4 ? rnd() * 1.2 : 3 + rnd() * 14);
      }
    }
  }
  return out;
}

/** 駐車車両の空間索引 (50 m のマス) */
export class ParkedIndex {
  private cells = new Map<number, ParkedCar[]>();
  constructor(readonly list: ParkedCar[]) {
    for (const c of list) { const k = ParkedIndex.key(Math.floor(c.x / 50), Math.floor(c.z / 50)); const l = this.cells.get(k); if (l) l.push(c); else this.cells.set(k, [c]); }
  }
  private static key(gx: number, gz: number) { return gx * 100003 + gz; }
  /** (x, z) から rad 以内のマスの車を呼ぶ (マス単位なので、距離はあとで見る) */
  near(x: number, z: number, rad: number, cb: (c: ParkedCar) => void) {
    for (let gx = Math.floor((x - rad) / 50); gx <= Math.floor((x + rad) / 50); gx++)
      for (let gz = Math.floor((z - rad) / 50); gz <= Math.floor((z + rad) / 50); gz++) { const l = this.cells.get(ParkedIndex.key(gx, gz)); if (l) for (const c of l) cb(c); }
  }
}

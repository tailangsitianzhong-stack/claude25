/**
 * 街なかの 擁壁 (B): 掘割 (アンダーパス) と 盛土 (ランプ) を 土の法面ではなく 垂直のコンクリートの壁で 受ける。
 *
 *   掘割                       盛土
 *   ┃柵                        ┃高欄
 *   ┃▔▔▔▔ 街の高さ (天端)     ▁▁▁▁┃ 路面
 *   ┃                             ┃
 *   ┃  ← 路面                 街 →┃
 *   ▔▔▔▔▔▔                         ▔▔▔▔▔
 *
 * 壁の線は 歩道 (路肩) の外 W = hw + 歩道 + 0.3 m。内側の地形は 路面の高さ、外側は 街の高さ (法面なし)。
 * 4 m 格子の地形は 壁の線にかかる格子を 抜き、壁の両側の 細い帯 (路面側の側溝・街側の天端) で ふさぐ。
 * 他の道路が 同じ高さで 接する所 (交差・合流) は 開口、橋が上を渡る所は 床版の下まで (橋台)。
 * THREE を使わない (地形・当たり判定・検査からも使う)。
 */
import type { Heightfield } from './terrain';
import type { Road, RoadNetwork, Wall } from './roads';
import { SCALE } from './scale';

export const RET = {
  /** 路面と 外の高さの差が これ以上で 擁壁 */
  minDiff: 0.4,
  /** 壁の線の位置: 歩道 (路肩) の外へ */
  margin: 0.3,
  /** 天端・側溝の帯の幅 (抜いた格子の 対角 5.7 m を ふさぐ) */
  band: 6.0,
  /** 天端の柵 (掘割) / 高欄 (盛土) の高さ */
  rail: 1.1,
  /** 壁の厚さ (天端の見えている幅) */
  thick: 0.45,
  /** 橋の床版の下面 = 路面 − これ */
  deck: 1.6,
};

export interface RetPoint {
  x: number; z: number;
  /** 道路の側 (路面) と 外 (街) の高さ */
  yIn: number; yOut: number;
  /** 壁の天端 (橋の下は 床版の下面まで) */
  top: number;
  /** 上を 橋か 街の道路が渡る (柵・天端の帯を置かない) */
  over: boolean;
  /** 外の帯の幅 (壁に沿う側道があれば その歩道の下まで) */
  band: number;
}
export interface RetWall {
  road: Road;
  /** 道路の右 (+1) / 左 (−1) */
  side: 1 | -1;
  /** 中心線から 壁の線まで */
  W: number;
  /** 道路の点 i0..i1 */
  i0: number; i1: number;
  pts: RetPoint[];
}

export function wallOffset(r: Road) {
  return r.hw + Math.max(SCALE.verge, r.sec.sidewalk) + RET.margin;
}

/** 壁を置く所を決める。base = 切土・盛土の前の地形 (街の高さ)、zone = 擁壁にする範囲 */
export function planWalls(net: RoadNetwork, base: Heightfield, zone: { x0: number; x1: number; z0: number; z1: number }): RetWall[] {
  const out: RetWall[] = [];
  for (const r of net.roads) {
    if (r.type === 'railway') continue;
    const W = wallOffset(r);
    for (const side of [-1, 1] as const) {
      const pts: (RetPoint | null)[] = [];
      for (let i = 0; i < r.n; i++) {
        const s = Math.min(i, r.n - 2), t = i === r.n - 1 ? 1 : 0;
        const nx = -r.tz[i] * side, nz = r.tx[i] * side;
        const x = r.x[i] + nx * W, z = r.z[i] + nz * W;
        let near = false;
        for (let k = Math.max(0, i - 3); k <= Math.min(r.n - 1, i + 3); k++) if (r.struct[k]) near = true;
        if (near || x < zone.x0 || x > zone.x1 || z < zone.z0 || z > zone.z1) { pts.push(null); continue; }
        const yIn = r.surfaceH(s, t, side * r.hw);
        let yOut = base.sample(x + nx * RET.band, z + nz * RET.band), top = Infinity, open = false, over = false, band: number = RET.band;
        if (Math.abs(yOut - yIn) < RET.minDiff) { pts.push(null); continue; }     // 先に 高さの差だけで ふるう (速さ)
        // 他の道路: 同じ高さで接する → 開口、橋が上 → 床版の下まで、街の道路が上を通る → その高さ
        for (const [qx, qz] of [[x, z], [x + nx * 2, z + nz * 2]]) {
          net.forEachNear(qx, qz, 45, (o, k, tt, d, sd) => {
            if (o === r || d > o.hw + Math.max(SCALE.verge, o.sec.sidewalk) + 0.5) return;
            const oh = o.surfaceH(k, tt, sd * Math.min(d, o.hw));
            if (o.struct[k] === 1 && o.struct[Math.min(k + 1, o.n - 1)] === 1) return;
            if (o.struct[k] === 2 && o.struct[Math.min(k + 1, o.n - 1)] === 2) { top = Math.min(top, oh - RET.deck); over = true; return; }
            if (o.type === 'railway') { over = true; yOut = Math.max(yOut, oh); return; }
            // 壁に沿って並ぶ道路 (側道): 外の高さは その路面。柵は残し、帯は その歩道の下まで
            if (Math.abs(o.tx[k] * r.tx[i] + o.tz[k] * r.tz[i]) > 0.9 && Math.abs(oh - yIn) >= 1.5) {
              const dP = qx === x ? d : d + 2;          // 壁の線から その中心線まで
              yOut = oh; band = Math.min(band, Math.max(RET.thick + 0.3, dP - o.hw - 0.3)); return;
            }
            if (Math.abs(oh - yIn) < 1.5) open = true;
            else { over = true; yOut = oh; }
          });
        }
        if (open || Math.abs(yOut - yIn) < RET.minDiff) { pts.push(null); continue; }
        pts.push({ x, z, yIn, yOut, top: Math.min(top, Math.max(yIn, yOut)), over, band });
      }
      // 2 点以下の 切れ目は つなぐ (開口は つながない)、3 点未満の 壁は 置かない
      for (let i = 1; i < r.n - 1; i++) if (!pts[i] && pts[i - 1] && (pts[i + 1] || (i + 2 < r.n && pts[i + 2]))) {
        const j = pts[i + 1] ? i + 1 : i + 2, a = pts[i - 1]!, b = pts[j]!;
        const nx = -r.tz[i] * side, nz = r.tx[i] * side, x = r.x[i] + nx * W, z = r.z[i] + nz * W;
        // 開口 (他の道路の舗装) の上なら つながない
        let paved = false;
        net.forEachNear(x, z, 45, (o, _k, _t, d) => { if (o !== r && d <= o.hw + 1) paved = true; });
        if (paved) continue;
        const yIn = r.surfaceH(Math.min(i, r.n - 2), 0, side * r.hw), f = 0.5;
        const yOut = a.yOut + (b.yOut - a.yOut) * f;
        pts[i] = { x, z, yIn, yOut, top: Math.min(a.top, b.top, Math.max(yIn, yOut)), over: a.over || b.over, band: Math.min(a.band, b.band) };
      }
      let i = 0;
      while (i < r.n) {
        if (!pts[i]) { i++; continue; }
        let j = i; while (j + 1 < r.n && pts[j + 1]) j++;
        if (j - i >= 2) out.push({ road: r, side, W, i0: i, i1: j, pts: pts.slice(i, j + 1) as RetPoint[] });
        i = j + 1;
      }
    }
  }
  return out;
}

/** 当たり判定の壁: 低い側 (掘割の中・盛土の外の街) と 高い側 (柵・高欄) の両方。橋の上の車には 当たらない */
export function retainingCollision(walls: RetWall[]): Wall[] {
  const out: Wall[] = [];
  for (const w of walls) for (let k = 0; k + 1 < w.pts.length; k++) {
    const a = w.pts[k], b = w.pts[k + 1];
    const lo = Math.min(a.yIn, a.yOut, b.yIn, b.yOut) - 3, top = Math.max(a.top, b.top);
    const y1 = a.over || b.over ? Math.min(top, Math.min(a.top, b.top)) - 0.5 : top + RET.rail + 1.5;
    out.push({ ax: a.x, az: a.z, bx: b.x, bz: b.z, y0: lo, y1 });
  }
  return out;
}

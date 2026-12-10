/** マップ移動の出入口を 道路の上に置くための道具 */
import type { Road } from '../roads';
import type { Gate, Pose } from '../stage';

/** 道路 r の距離 s の、向き dir (+1 = s の増える向き) に進む 左の端の車線 (左側通行) の姿勢 */
export function lanePose(r: Road, s: number, dir: 1 | -1): Pose & { y: number } {
  const sv = Math.max(1, Math.min(r.s[r.n - 1] - 1, s));
  let i = 0; while (i < r.n - 2 && r.s[i + 1] <= sv) i++;
  const u = (sv - r.s[i]) / ((r.s[i + 1] - r.s[i]) || 1), tx = r.tx[i] * dir, tz = r.tz[i] * dir;
  const sc = r.sec, off = sc.oneWay ? 0 : sc.median / 2 + sc.innerShoulder + (sc.lanesPerSide - 0.5) * sc.laneWidth;
  const cx = r.x[i] + (r.x[i + 1] - r.x[i]) * u, cz = r.z[i] + (r.z[i + 1] - r.z[i]) * u;
  // 左側通行: 進む向きの左 = (tz, −tx)
  return { x: cx + tz * off, z: cz - tx * off, heading: Math.atan2(-tx, -tz), y: r.h[i] + (r.h[i + 1] - r.h[i]) * u };
}

/**
 * 道路の上の 出入口: 距離 sGate を 向き dir に過ぎると 移動。到着は 距離 sArrive に 反対向き (外へ) で出てくる。
 * 横の範囲は 舗装の幅 (歩道は除く) + 1 m
 */
export function roadGate(r: Road, id: string, name: string, sGate: number, dir: 1 | -1, sArrive: number, to: Gate['to']): Gate {
  let i = 0; while (i < r.n - 2 && r.s[i + 1] <= sGate) i++;
  const u = (sGate - r.s[i]) / ((r.s[i + 1] - r.s[i]) || 1);
  return {
    id, name, to,
    x: r.x[i] + (r.x[i + 1] - r.x[i]) * u, z: r.z[i] + (r.z[i + 1] - r.z[i]) * u,
    dx: r.tx[i] * dir, dz: r.tz[i] * dir, hw: r.hw + 1,
    arrive: lanePose(r, sArrive, dir > 0 ? -1 : 1),
  };
}

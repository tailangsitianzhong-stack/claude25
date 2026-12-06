/**
 * 信号の周期 (街と交通で共通)。60 秒: 東西 青25 黄3 赤32 / 南北 赤30 青25 黄3 赤2 (全赤 2 秒ずつ)。
 * axis 0 = 東西に走る車 (z 一定の道路)、1 = 南北に走る車
 */
export const SIGNAL_CYCLE = 60;
/** 0 = 青, 1 = 黄, 2 = 赤 */
export function signalPhase(axis: number, tSec: number): 0 | 1 | 2 {
  const t = ((tSec % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
  return axis === 0 ? (t < 25 ? 0 : t < 28 ? 1 : 2) : (t < 30 ? 2 : t < 55 ? 0 : t < 58 ? 1 : 2);
}

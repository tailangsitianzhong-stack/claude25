import { GroundInfo, Stage, newGround } from './stage';

/** 車体の姿勢 (描画用): 4輪の接地点から面を当てはめる */
export const STANCE = { front: 1.25, rear: 1.45, half: 0.78 };

export interface Stance { y: number; pitch: number; roll: number }

const tmp = newGround();
const hts = [0, 0, 0, 0];

/**
 * 4輪の接地点 (前左・前右・後左・後右) の路面の高さから、車体の高さ・ピッチ・ロールを決める。
 * 回転の順は 向き→ピッチ→ロール (Euler 'YXZ') を前提。ピッチ正=鼻上げ、ロール正=右側が高い。
 * 路外でも stage.ground が地形の高さを返すので同じ扱い。
 */
export function fitStance(stage: Stage, x: number, z: number, heading: number, out: Stance, g: GroundInfo = tmp): Stance {
  const fx = -Math.sin(heading), fz = -Math.cos(heading);
  const rx = -fz, rz = fx;
  const { front, rear, half } = STANCE;
  let i = 0;
  for (const a of [front, -rear]) {
    for (const s of [-half, half]) {
      stage.ground(x + fx * a + rx * s, z + fz * a + rz * s, g);
      hts[i++] = g.y;
    }
  }
  const yF = (hts[0] + hts[1]) / 2, yR = (hts[2] + hts[3]) / 2;
  const yL = (hts[0] + hts[2]) / 2, yRt = (hts[1] + hts[3]) / 2;
  out.pitch = Math.atan2(yF - yR, front + rear);
  out.roll = Math.atan2(yRt - yL, 2 * half);
  // 4点の平均は面の中心 (前後・左右の重みが非対称なぶんだけ重心位置へ補正)
  const yMid = (yF * rear + yR * front) / (front + rear);
  out.y = yMid;
  return out;
}

/** 4輪それぞれの、車体の面から見た浮き(+)・沈み(-) [m] (検査用) */
export function wheelGaps(stage: Stage, x: number, z: number, heading: number, st: Stance): number[] {
  const fx = -Math.sin(heading), fz = -Math.cos(heading);
  const rx = -fz, rz = fx;
  const { front, rear, half } = STANCE;
  const res: number[] = [];
  for (const a of [front, -rear]) for (const s of [-half, half]) {
    stage.ground(x + fx * a + rx * s, z + fz * a + rz * s, tmp);
    res.push(st.y + a * Math.tan(st.pitch) + s * Math.tan(st.roll) - tmp.y);
  }
  return res;
}

/** ピッチ・ロールの目標へ、ばね+ダンパーで追従する (固有 34 rad/s、減衰比 0.9)。高さは遅らせず路面に合わせる (遅らせるとタイヤが沈む/浮く) */
export class StanceFollower {
  y = 0; pitch = 0; roll = 0;
  private v = [0, 0, 0];
  private readonly target: Stance = { y: 0, pitch: 0, roll: 0 };
  snap(stage: Stage, x: number, z: number, heading: number) {
    fitStance(stage, x, z, heading, this.target);
    this.y = this.target.y; this.pitch = this.target.pitch; this.roll = this.target.roll;
    this.v.fill(0);
  }
  update(stage: Stage, x: number, z: number, heading: number, dt: number) {
    fitStance(stage, x, z, heading, this.target);
    const w = 34, w2 = w * w, c = 2 * 0.9 * w;
    const n = Math.max(1, Math.ceil(Math.min(dt, 0.1) / (1 / 240))), h = Math.min(dt, 0.1) / n;   // 細かく刻んで安定させる
    this.y = this.target.y;
    const t = [0, this.target.pitch, this.target.roll];
    const s = [0, this.pitch, this.roll];
    for (let k = 0; k < n; k++) for (let i = 1; i < 3; i++) {
      this.v[i] += (w2 * (t[i] - s[i]) - c * this.v[i]) * h;
      s[i] += this.v[i] * h;
    }
    this.pitch = s[1]; this.roll = s[2];
  }
}

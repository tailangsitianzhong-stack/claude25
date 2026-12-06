/**
 * 踏切の動き (three.js 非依存)。踏切ごとに
 *   開 → 警報 (赤色灯の交互点滅・警報音) 5 秒 → 降下 6 秒 → 閉 → (列車が抜けたら) 上昇 4 秒 → 開
 * 列車は「線路の上の区間」(railS の 先頭・最後尾、向き、速さ) で渡す。先頭が 速さ × 25 秒 (最低 250 m) 手前に来たら警報。
 * 上昇の途中で次の列車が来たら、その角度からまた降ろす。
 * 列車がまだ無い (R1) 間は test() で踏切を動かして確かめる。
 */
import type { Crossing, LevelCrossing } from './blocks';

export type GateState = 'open' | 'warn' | 'lowering' | 'closed' | 'raising';
/** 遮断かんの軸 (柱の位置・向きからの 横・高さ・前) */
export const HINGE_X = 0.36, HINGE_Y = 1.0, HINGE_Z = 0.42;
export const WARN_T = 5, LOWER_T = 6, RAISE_T = 4, LEAD_T = 25;
/** 止まっている電車が発車して踏切に着くまでの時間が これより短くなったら 警報を始める (警報 5 + 降下 6 + 余裕 3) */
export const ETA_T = 14, START_ACC = 1.0;

export interface TrainSpan {
  /** 先頭と最後尾の線路上の位置 (railS)、進む向き (railS が増える = +1)、速さ [m/s] */
  head: number; tail: number; dir: 1 | -1; v: number;
  /** 駅などで止まる予定なら 止まった時の先頭の s と、停車の残り時間 (止まる所より先の踏切は、発車の少し前まで閉じない) */
  stopS?: number; hold?: number;
}

export interface GateRun {
  lc: LevelCrossing;
  state: GateState;
  /** 今の状態になってからの時間 */
  t: number;
  /** 遮断かんの角度 (0 = 立っている、1 = 水平) */
  arm: number;
  /** 警報中か (灯・音) */
  alarm: boolean;
  /** 来る列車の向き (矢印の灯。0 = なし、両方なら 2) */
  from: 0 | 1 | -1 | 2;
  /** 試験: この時刻まで列車が来ているものとして閉じる */
  testUntil: number;
  testFrom: 1 | -1;
  /** 折れた遮断かん (lc.posts の番号のビット)。踏切が開いたら直る */
  broken: number;
}

const sm = (x: number) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };

export class CrossingSystem {
  readonly gates: GateRun[];
  /** ゲーム内の時刻 [s] */
  time = 0;
  /** 状態が変わった回数 (検査用) */
  readonly log: { id: number; t: number; state: GateState }[] = [];
  logOn = false;

  constructor(levels: LevelCrossing[]) {
    this.gates = levels.map((lc) => ({ lc, state: 'open', t: 0, arm: 0, alarm: false, from: 0, testUntil: -1, testFrom: 1, broken: 0 }));
  }

  /** 試験: 踏切 id を sec 秒のあいだ「列車が来る」ことにする (警報 + 降下の 11 秒も含めて) */
  test(id: number, sec = 26, from: 1 | -1 = 1) {
    const g = this.gates[id];
    if (!g) return;
    g.testUntil = this.time + sec; g.testFrom = from;
  }
  /** (x,z) にいちばん近い踏切 */
  nearest(x: number, z: number) {
    let best: GateRun | null = null, bd = Infinity;
    for (const g of this.gates) { const d = Math.hypot(g.lc.x - x, g.lc.z - z); if (d < bd) { bd = d; best = g; } }
    return best ? { gate: best, d: bd } : null;
  }

  /** 列車が この踏切を「求めている」か (近づいている・上にいる) と、来る向き */
  private demand(g: GateRun, trains: TrainSpan[]): 0 | 1 | -1 | 2 {
    let f = 0;
    const s = g.lc.railS, pad = g.lc.half + 3;
    for (const tr of trains) {
      // 先頭が踏切の手前 (lead) から、最後尾が踏切を抜けるまで
      const lead = Math.max(250, tr.v * LEAD_T);
      const ahead = (s - tr.head) * tr.dir;            // 先頭から踏切まで (前が +)
      const past = (tr.tail - s) * tr.dir;             // 最後尾が踏切を過ぎた距離
      let want = ahead < lead && past < pad;
      if (tr.stopS !== undefined) {
        const dStop = (tr.stopS - tr.head) * tr.dir;                 // 先頭から 止まる所まで
        if (ahead > dStop + 0.5) {                                    // 踏切は 止まる所より先: 発車の見込み時刻で決める
          const tStop = tr.v > 0.3 ? (2 * Math.max(0, dStop)) / tr.v : 0;
          const eta = tStop + (tr.hold ?? 0) + Math.sqrt((2 * (ahead - Math.max(0, dStop))) / START_ACC);
          want = eta < ETA_T;
        }
      }
      if (want) f = f === 0 || f === tr.dir ? tr.dir : 2;
    }
    if (g.testUntil > this.time) f = f === 0 || f === g.testFrom ? g.testFrom : 2;
    return f as 0 | 1 | -1 | 2;
  }

  private set(g: GateRun, st: GateState) {
    g.state = st; g.t = 0;
    if (this.logOn) this.log.push({ id: g.lc.id, t: this.time, state: st });
  }

  update(dt: number, trains: TrainSpan[] = []) {
    this.time += dt;
    for (const g of this.gates) {
      const want = this.demand(g, trains);
      g.t += dt;
      if (want) g.from = want;
      switch (g.state) {
        case 'open': if (want) this.set(g, 'warn'); break;
        case 'warn': if (g.t >= WARN_T) this.set(g, 'lowering'); break;
        case 'lowering':
          g.arm = Math.min(1, g.arm + dt / LOWER_T);
          if (g.arm >= 1) this.set(g, 'closed');
          break;
        case 'closed': if (!want) this.set(g, 'raising'); break;
        case 'raising':
          if (want) { this.set(g, 'lowering'); break; }
          g.arm = Math.max(0, g.arm - dt / RAISE_T);
          if (g.arm <= 0) { this.set(g, 'open'); g.from = 0; g.broken = 0; }
          break;
      }
      g.alarm = g.state === 'warn' || g.state === 'lowering' || g.state === 'closed';
    }
  }

  /** 柱 p の遮断かんが水平になった時の 根元と先端 (x, z) */
  static armLine(p: Crossing): [number, number, number, number] {
    const th = Math.atan2(p.dx, p.dz), rx = Math.cos(th), rz = -Math.sin(th), fl = Math.hypot(p.dx, p.dz) || 1, fx = p.dx / fl, fz = p.dz / fl;
    const ax = p.x + rx * p.armSide * HINGE_X + fx * HINGE_Z, az = p.z + rz * p.armSide * HINGE_X + fz * HINGE_Z;
    return [ax, az, ax + rx * p.armSide * p.arm, az + rz * p.armSide * p.arm];
  }
  /** 遮断かんの見た目の角度 (動き始めと終わりをなめらかに) [rad、0 = 真上、π/2 = 水平] */
  static armAngle(g: GateRun) { return (Math.PI / 2) * sm(g.arm); }
  /** 赤色灯: 左右が交互に 1 秒周期 (0 か 1 の明るさ) */
  static lamp(g: GateRun, side: 0 | 1, now: number) {
    if (!g.alarm) return 0;
    return (Math.floor(now * 2) + side) % 2 === 0 ? 1 : 0;
  }
  /** 車が停止線で止まるべきか (警報が始まったら) */
  static stops(g: GateRun) { return g.state !== 'open'; }
}

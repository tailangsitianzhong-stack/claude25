/**
 * 電車の運行 (three.js 非依存)。電車は「線路の上の距離 s」と向き・速さだけで決まる。
 * 複線の左側通行: 進む向きが +s の電車は線路の北側 (中心線から −方向)、−s の電車は南側 (+方向) の線路を通る。
 * ダイヤ: 方向ごとに 一定の間隔 (多め 100 s / ふつう 150 s / 少なめ 240 s) で、反対側のトンネルの奥から 70 km/h で出てきて、
 * 潮見駅の手前で 0.9 m/s² で止まり 20 秒停車、1.0 m/s² で発車して反対のトンネルへ抜ける。
 */
import { CAR } from './train-model';
import { SCALE } from '../scale';
import type { TrainSpan } from './crossings';

export const TRAIN_LEN = CAR.pitch * CAR.consists;       // 80 m (先頭の車の先端から 最後尾の車の端)
export const VMAX = 70 / 3.6, DWELL = 20, ACC = 1.0, DEC = 0.9;
export type Frequency = 'many' | 'normal' | 'few' | 'off';
export const HEADWAY: Record<Exclude<Frequency, 'off'>, number> = { many: 100, normal: 150, few: 240 };
export type Phase = 'cruise' | 'brake' | 'dwell' | 'depart';

export interface Train {
  id: number;
  dir: 1 | -1;
  /** 先頭の先端の s */
  head: number;
  v: number;
  /** 車輪の回転の元になる走った距離 [m] */
  odo: number;
  phase: Phase;
  /** 駅で止まる時の 先頭の s (止まらない試験運転は undefined) */
  stopHead?: number;
  /** 停車の残り時間 [s] */
  dwell: number;
  /** 走る線: 0 = 本線、1 = 駅の外側の線 (瑞都駅の 島式 2 面 4 線)。潮見は いつも 0 */
  lane: 0 | 1;
  /** 線の横位置 (地図ごと)。なければ trackOffset */
  plan?: LanePlan;
}

/** 進む向き・線・線路の距離 s から 線の横位置 */
export type LanePlan = (dir: 1 | -1, lane: 0 | 1, s: number) => number;

/** 進む向き dir の電車が走る線路の、線路の中心線からの横位置 */
export const trackOffset = (dir: 1 | -1) => -dir * SCALE.rail.trackSpacing / 2;
/** 電車 t の 線路の距離 s での 横位置 (駅の外側の線へ 分かれる所を含む) */
export const trainLat = (t: Train, s: number) => (t.plan ? t.plan(t.dir, t.lane, s) : trackOffset(t.dir));

/**
 * 地図ごとの運行: lanes があれば 方向ごとに 各駅停車 (外側の線、駅に止まる) と 快速 (本線、通過) が 交互
 */
export interface TrainOpts { lanes?: LanePlan }

export class TrainSystem {
  readonly trains: Train[] = [];
  freq: Frequency = 'normal';
  clock = 0;
  private nextId = 1;
  private next: Record<string, number> = { '1': 4, '-1': 40 };
  private count: Record<string, number> = { '1': 0, '-1': 0 };
  constructor(private railLength: number, private stationS = railLength / 2, private opts: TrainOpts = {}) {}

  private spawn(dir: 1 | -1, stop: boolean) {
    const L = this.railLength, lanes = this.opts.lanes;
    // 4 線の駅: 各駅停車 (外側の線・止まる) と 快速 (本線・通過) を 交互に
    const local = !lanes || this.count[dir]++ % 2 === 0;
    this.trains.push({
      id: this.nextId++, dir, head: dir > 0 ? -480 : L + 480, v: VMAX, odo: 0, phase: 'cruise', dwell: 0,
      stopHead: stop && local ? this.stationS + dir * TRAIN_LEN / 2 : undefined,
      lane: lanes && local ? 1 : 0, plan: lanes,
    });
  }

  /** 試験運転: 駅に止まらず 反対側まで走る (先頭がトンネルから 300 m 奥から) */
  test(dir: 1 | -1, v = 20) {
    this.trains.push({ id: this.nextId++, dir, head: dir > 0 ? -300 : this.railLength + 300, v, odo: 0, phase: 'cruise', dwell: 0, lane: 0, plan: this.opts.lanes });
  }

  update(dt: number) {
    this.clock += dt;
    if (this.freq !== 'off') {
      const H = HEADWAY[this.freq];
      for (const d of [1, -1] as const) {
        if (this.clock >= this.next[d]) { this.spawn(d, true); this.next[d] = this.clock + H; }
        // 間隔を縮めた時は、次の出発を新しい間隔に合わせる
        else if (this.next[d] - this.clock > H) this.next[d] = this.clock + H;
      }
    }
    for (const t of this.trains) {
      if (t.stopHead === undefined || t.phase === 'depart') {
        if (t.phase === 'depart') t.v = Math.min(VMAX, t.v + ACC * dt);
      } else if (t.phase === 'cruise') {
        const rem = (t.stopHead - t.head) * t.dir;
        if (rem <= (t.v * t.v) / (2 * DEC) + 0.5) t.phase = 'brake';
      }
      if (t.phase === 'brake') {
        const rem = Math.max(0.01, (t.stopHead! - t.head) * t.dir);
        const a = Math.min(2.0, Math.max(0.2, (t.v * t.v) / (2 * rem)));
        t.v = Math.max(0, t.v - a * dt);
      }
      if (t.phase === 'dwell') {
        t.dwell -= dt;
        if (t.dwell <= 0) t.phase = 'depart';
        continue;
      }
      t.head += t.dir * t.v * dt; t.odo += t.v * dt;
      if (t.phase === 'brake' && (((t.stopHead! - t.head) * t.dir) < 0.15 || t.v < 0.05)) { t.head = t.stopHead!; t.v = 0; t.phase = 'dwell'; t.dwell = DWELL; }
    }
    // 出口の奥へ全部抜けたら消す
    for (let i = this.trains.length - 1; i >= 0; i--) {
      const t = this.trains[i], tail = t.head - t.dir * TRAIN_LEN;
      if ((t.dir > 0 && tail > this.railLength + 30) || (t.dir < 0 && tail < -30)) this.trains.splice(i, 1);
    }
  }

  spans(): TrainSpan[] {
    return this.trains.map((t) => ({
      head: t.head, tail: t.head - t.dir * TRAIN_LEN, dir: t.dir, v: t.v,
      stopS: t.stopHead !== undefined && t.phase !== 'depart' ? t.stopHead : undefined,
      hold: t.phase === 'dwell' ? t.dwell : DWELL,
    }));
  }
}

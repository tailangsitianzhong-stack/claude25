/**
 * 電車の運行 (three.js 非依存)。電車は「線路の上の距離 s」と向き・速さだけで決まる。
 * 複線の左側通行: 進む向きが +s の電車は線路の北側 (中心線から −方向)、−s の電車は南側 (+方向) の線路を通る。
 * R2 では 試験運転 (test) だけ。ダイヤ・駅は R3。
 */
import { CAR } from './train-model';
import { SCALE } from '../scale';
import type { TrainSpan } from './crossings';

export const TRAIN_LEN = CAR.pitch * CAR.consists;       // 80 m (先頭の車の先端から 最後尾の車の端)

export interface Train {
  id: number;
  dir: 1 | -1;
  /** 先頭の先端の s */
  head: number;
  v: number;
  /** 車輪の回転の元になる走った距離 [m] */
  odo: number;
}

/** 進む向き dir の電車が走る線路の、線路の中心線からの横位置 */
export const trackOffset = (dir: 1 | -1) => -dir * SCALE.rail.trackSpacing / 2;

export class TrainSystem {
  readonly trains: Train[] = [];
  private nextId = 1;
  constructor(private railLength: number) {}

  /** 試験運転: 反対側のトンネルの奥から出て、もう一方の端まで一定の速さで走る */
  test(dir: 1 | -1, v = 20) {
    const L = this.railLength;
    // 全体がトンネルの中 (ポータルから 300 m 奥 (先頭が着くまでに 踏切が閉じきる)) から始める
    this.trains.push({ id: this.nextId++, dir, head: dir > 0 ? -300 : L + 300, v, odo: 0 });
  }

  update(dt: number) {
    for (const t of this.trains) { t.head += t.dir * t.v * dt; t.odo += t.v * dt; }
    // 出口の奥へ全部抜けたら消す
    for (let i = this.trains.length - 1; i >= 0; i--) {
      const t = this.trains[i], tail = t.head - t.dir * TRAIN_LEN;
      if ((t.dir > 0 && tail > this.railLength + 30) || (t.dir < 0 && tail < -30)) this.trains.splice(i, 1);
    }
  }

  spans(): TrainSpan[] {
    return this.trains.map((t) => ({ head: t.head, tail: t.head - t.dir * TRAIN_LEN, dir: t.dir, v: t.v }));
  }
}

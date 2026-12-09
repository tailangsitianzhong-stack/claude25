import type * as THREE from 'three';
import { SUSP, type Body3D } from './body3d';

/**
 * 車輪の 上下 (P4): 4 輪の 縮み (Body3D.comp) に 合わせて 車輪を 車体に 対して 上下させる。
 * 縮めば 車輪は 車体の 中へ 上がり (路面に 付いたまま 車体が 沈む)、浮けば 伸び切って 垂れ下がる。
 * 車輪は 押し上げられる ときは すぐ、伸びる ときは ばね下の 重さの ぶん 少し 遅れて 下がる (約 40 ms)。
 * どの 車体 (carbody*.ts) でも wheels の 子 = 車輪ごとの 軸 (pivot)。前後 = z の 符号 (前 = −)、左右 = x の 符号 (左 = −)
 */
const G = 9.81;
const UP = 0.09;      // 車体へ 入る 上限 [m] (フェンダーを 突き抜けない)
const DOWN = 0.11;    // 垂れ下がる 下限 [m]

export class WheelTravel {
  private pivots: { o: THREE.Object3D; base: number; i: number }[] = [];
  private dy = [0, 0, 0, 0];
  private owner: THREE.Object3D | null = null;

  /** 車体 (wheels の Group) が 変わったら 置き直す */
  attach(wheels: THREE.Object3D) {
    if (this.owner === wheels) return;
    for (const p of this.pivots) p.o.position.y = p.base;
    this.owner = wheels;
    this.pivots = wheels.children.map((o) => {
      const base = (o.userData.baseY as number | undefined) ?? o.position.y;
      o.userData.baseY = base;
      return { o, base, i: (o.position.z < 0 ? 0 : 2) + (o.position.x < 0 ? 0 : 1) };
    });
    this.dy.fill(0);
  }

  update(dt: number, s: Body3D) {
    const w = 2 * Math.PI * SUSP.hz, sag = G / (w * w);
    const k = Math.min(1, dt * 25);
    for (let i = 0; i < 4; i++) {
      const want = Math.max(-DOWN, Math.min(UP, s.comp[i] - sag));
      this.dy[i] = want > this.dy[i] ? want : this.dy[i] + (want - this.dy[i]) * k;
    }
    for (const p of this.pivots) p.o.position.y = p.base + this.dy[p.i];
  }

  /** 検証用: いまの 4 輪の 上下 [m] */
  get offsets() { return this.dy.slice(); }
}

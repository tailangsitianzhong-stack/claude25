/**
 * 地図全体に置いたインスタンス (デリニエーター・消波ブロックなど) のうち、カメラの近くのものだけを描く (C8)。
 * 作った後の行列と色を 1 回だけ写し取り、カメラが step m 動くたびに 半径の内側のものを前へ詰め直す。
 * 位置は行列の平行移動の成分で判断する。あとから 行列や色を変えるメッシュ (船など) には使わない
 */
import * as THREE from 'three';

interface Item {
  mesh: THREE.InstancedMesh;
  mats: Float32Array; cols: Float32Array | null;
  xs: Float32Array; zs: Float32Array; n: number;
  /** 描く半径 = 基準の半径 × k (大きな物は遠くまで) */
  k: number;
}

export class NearInstances {
  private items: Item[] = [];
  private lx = 1e9; private lz = 1e9;
  private radius = 400;
  constructor(private step = 20) {}

  /** mesh の今の行列・色を 写し取る (count までが 本当のインスタンス) */
  add(mesh: THREE.InstancedMesh, k = 1) {
    const n = mesh.count, mats = mesh.instanceMatrix.array.slice(0, n * 16) as Float32Array;
    const cols = mesh.instanceColor ? (mesh.instanceColor.array.slice(0, n * 3) as Float32Array) : null;
    const xs = new Float32Array(n), zs = new Float32Array(n);
    for (let i = 0; i < n; i++) { xs[i] = mats[i * 16 + 12]; zs[i] = mats[i * 16 + 14]; }
    this.items.push({ mesh, mats, cols, xs, zs, n, k });
    mesh.count = 0;
    this.lx = 1e9;
  }

  setRadius(r: number) { this.radius = r; this.lx = 1e9; }

  update(x: number, z: number) {
    if (Math.hypot(x - this.lx, z - this.lz) < this.step) return;
    this.lx = x; this.lz = z;
    for (const it of this.items) {
      const R = this.radius * it.k, R2 = R * R, m = it.mesh, dst = m.instanceMatrix.array as Float32Array, dc = m.instanceColor?.array as Float32Array | undefined;
      let k = 0;
      for (let i = 0; i < it.n; i++) {
        const dx = it.xs[i] - x, dz = it.zs[i] - z;
        if (dx * dx + dz * dz > R2) continue;
        dst.set(it.mats.subarray(i * 16, i * 16 + 16), k * 16);
        if (it.cols && dc) dc.set(it.cols.subarray(i * 3, i * 3 + 3), k * 3);
        k++;
      }
      m.count = k;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  /** 検査用: 描いている数 / 全部 */
  stats() { let shown = 0, all = 0; for (const it of this.items) { shown += it.mesh.count; all += it.n; } return { shown, all }; }
}

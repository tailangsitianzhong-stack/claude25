import * as THREE from 'three';

/**
 * ダメージ (P5): ぶつけた 所の 車体を へこませ、ライトと ガラスを 割る。
 *
 * どの 車体 (carbody*.ts・glTF) でも 使える よう、車体と 内装の group の 中の 全 メッシュの 頂点を 直接 動かす:
 *  - 当たった 点 P から 押された 向き N に 沿った 筒 (半径 R・奥行き 0.4 m まで 同じ、0.9 m で 0) の 中の 頂点を N へ 深さ × (1 − (r/R)²)² × 凸凹 だけ 動かす。
 *    筒なので 外板と すぐ 内側の 内張りが 同じだけ 動く (外板が 内張りを 追い越して 突き抜けない)。反対側は へこまない。
 *    凸凹 (しわ) は 筒の 断面の 位置で 決まる (同じ 位置の 頂点は 同じだけ 動く → 継ぎ目が 開かない)。元の 位置から 最大 35 cm まで。
 *  - 大きな 三角形の 平らな 板 (内張り・グリル) は 当たりの 付近を 20 cm 以下に 割ってから 動かす (角しか 動かず 突き抜けるのを 防ぐ)。
 *  - 動いた 所の 法線は 作り直した ものへ 寄せる (へこみが 陰で 見える。触っていない 所は 元の なめらかさの まま)。
 *  - 形は 最初に 触る ときに 複製する (左右で 共有している 形を 両方 へこませない)。reset で 元の 形・材質へ 戻す。
 *  - ライト (光る 材質) は 当たりの 付近の 面だけ 割れて 暗くなる。ガラス (透けた 材質) は とても 強い 当たりで 付近が 白く ひび割れる。内装は へこむ だけ。
 *  - 重い 計算は 予約して 1 フレーム 4 ms ずつ 進める (ぶつかった 瞬間に 止まらない)。
 * 走りには 影響しない (見た目だけ)。
 */
const MAX_OFFSET = 0.35;

interface MeshState {
  mesh: THREE.Mesh;
  origGeom: THREE.BufferGeometry;
  geom: THREE.BufferGeometry | null;     // へこませる 複製 (最初に 触った とき)
  base: Float32Array | null;             // 元の 頂点 (メッシュの 座標)
  baseN: Float32Array | null;
  w: Float32Array | null;                // 動いた 度合い 0..1 (法線を 寄せる)
  origMat: THREE.Material | THREE.Material[];
  broken: boolean;                       // ライト: 割れた / ガラス: ひび (面の 一部)
  origIndex: Uint32Array | null;         // 元の 面 (割れた 面を 後ろの 組へ 並べ替える)
  bad: Uint8Array | null;                // 面ごとの 割れ
  breakable: boolean;                    // ライト・ガラスが 割れる (車体。内装は へこむ だけ)
}

const isLamp = (m: THREE.Material) => {
  const s = m as THREE.MeshStandardMaterial;
  return !!s.emissive && s.emissive.getHex() !== 0 && !s.transparent;
};
const isGlass = (m: THREE.Material) => m.name === 'glass' || (m.transparent && m.opacity < 0.8 && !(m as THREE.MeshStandardMaterial).map);

export class Damage {
  private states: MeshState[] = [];
  private clones: [THREE.Material, THREE.Material][] = [];   // [元, 差し替え] (表示・映り込みを 毎フレーム 合わせる)
  private m = new THREE.Matrix4();
  private mi = new THREE.Matrix4();
  private gi = new THREE.Matrix4();
  private sph = new THREE.Sphere();
  /** たまった ダメージ (へこみの 深さの 合計 [m]) */
  total = 0;
  /** 割れた 前の ライト: 左・右 (前照灯の 明るさに 使う) */
  frontLampsOut = [false, false];
  /** 走りへの 影響 (P6, 軽め): 部位ごとの 傷み 0..1 と、前輪の 向きの ずれ (−1..1, + = 右) */
  wear = { front: 0, rear: 0, left: 0, right: 0 };
  private pullAcc = 0;

  /**
   * group = 車体 (この 座標で 当たりを 測る)。inner = 同じ 位置に 重なる 内装 (運転席まわり): いっしょに へこませる
   * (外板だけ へこむと 内装の 側面が 突き抜けて 見える)。内装の 光る もの (メーター) や ガラスは 割らない
   */
  constructor(private group: THREE.Object3D, inner?: THREE.Object3D) {
    const add = (root: THREE.Object3D, breakable: boolean) => root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh || !mesh.geometry?.getAttribute('position')) return;
      this.states.push({ mesh, origGeom: mesh.geometry, geom: null, base: null, baseN: null, w: null, origMat: mesh.material, broken: false, origIndex: null, bad: null, breakable });
    });
    add(group, true);
    if (inner) add(inner, false);
  }

  private jobs: { P: THREE.Vector3; N: THREE.Vector3; depth: number; R: number; v: number; i: number }[] = [];

  /**
   * 当たり: 点 pw・押された 向き nw (世界座標、車の 内側へ)・速さ v [m/s]。3 m/s 未満は 何もしない。
   * 形を 変える 仕事は 予約だけ して、update で 1 フレーム 4 ms ずつ 進める (ぶつかった 瞬間に 止まらない。数フレームで へこむ)
   */
  hit(pw: THREE.Vector3, nw: THREE.Vector3, v: number) {
    if (v < 3) return;
    this.group.updateWorldMatrix(true, true);
    this.gi.copy(this.group.matrixWorld).invert();
    const P = pw.clone().applyMatrix4(this.gi);
    // 傷み: 当たりの 強さ (約 110 km/h で 当たる 速さ = 30 m/s で 1 回 0.6)。前 = −z
    const sev = Math.min(1, (v - 3) / 27) * 0.6, w = this.wear;
    if (P.z < -0.6) w.front = Math.min(1, w.front + sev);
    else if (P.z > 0.6) w.rear = Math.min(1, w.rear + sev);
    else if (P.x < 0) w.left = Math.min(1, w.left + sev); else w.right = Math.min(1, w.right + sev);
    // 前輪の まわり (車体の 前半分) を 横から・角に 当てると 足回りが 曲がって その側へ 取られる
    if (P.z < 0.3 && Math.abs(P.x) > 0.35) this.pullAcc = Math.max(-1, Math.min(1, this.pullAcc + Math.sign(P.x) * sev));
    this.jobs.push({ P, N: nw.clone().transformDirection(this.gi), depth: Math.min(0.22, (v - 3) * 0.018), R: Math.min(1.1, 0.3 + v * 0.035), v, i: 0 });
  }

  /** 予約した 仕事を 進める (ms まで)。戻り値 = 残りが あるか */
  process(ms: number) {
    if (!this.jobs.length) return false;
    const t0 = performance.now();
    this.group.updateWorldMatrix(true, true);
    this.gi.copy(this.group.matrixWorld).invert();
    while (this.jobs.length) {
      const j = this.jobs[0];
      while (j.i < this.states.length) {
        this.apply(j, this.states[j.i++]);
        if (performance.now() - t0 > ms) return true;
      }
      this.jobs.shift();
    }
    return false;
  }

  /** 検証用: 予約を すべて 済ませる */
  flush() { while (this.process(1e9)); }

  private apply(j: { P: THREE.Vector3; N: THREE.Vector3; depth: number; R: number; v: number }, s: MeshState) {
    const { P, N, depth, R, v } = j, R2 = R * R;
    {
      const mesh = s.mesh;
      this.m.multiplyMatrices(this.gi, mesh.matrixWorld);       // メッシュ → 車体
      const g0 = s.origGeom;
      if (!g0.boundingSphere) g0.computeBoundingSphere();
      this.sph.copy(g0.boundingSphere!).applyMatrix4(this.m);
      if (this.sph.center.distanceTo(P) > Math.hypot(R, 0.9) + this.sph.radius) return;
      if (!s.geom) {
        // まだ 触っていない 形: 筒に 入る 頂点が なければ 複製しない (複製と 法線の 作り直しは 重い)
        const a0 = g0.getAttribute('position'), em = this.m.elements;
        let hitAny = false;
        for (let i = 0; i < a0.count && !hitAny; i++) {
          const x = a0.getX(i), y = a0.getY(i), z = a0.getZ(i);
          const dx = em[0] * x + em[4] * y + em[8] * z + em[12] - P.x, dy = em[1] * x + em[5] * y + em[9] * z + em[13] - P.y, dz = em[2] * x + em[6] * y + em[10] * z + em[14] - P.z;
          const t = dx * N.x + dy * N.y + dz * N.z;
          if (t > -0.4 && t < 0.9 && dx * dx + dy * dy + dz * dz - t * t < R2) hitAny = true;
        }
        if (!hitAny && this.sph.center.distanceTo(P) > R + this.sph.radius) return;
        s.geom = g0.clone(); mesh.geometry = s.geom;
        s.base = (s.geom.getAttribute('position').array as Float32Array).slice();
        if (!s.geom.getAttribute('normal')) s.geom.computeVertexNormals();
        s.baseN = (s.geom.getAttribute('normal').array as Float32Array).slice();
        s.w = new Float32Array(s.base.length / 3);
      }
      // 内装は 大きな 三角形の 平らな 板が 多い (角しか 動かない → へこんだ 外板が 追い越して 突き抜ける): 当たりの 付近を 細かく 割ってから 動かす。
      // 外板は もともと 細かいので ほとんど 割られない
      this.tessellate(s, P, N, R);
      const pos = s.geom.getAttribute('position') as THREE.BufferAttribute;
      const a = pos.array as Float32Array, base = s.base!, w = s.w!;
      const e = this.m.elements, ie = this.mi.copy(this.m).invert().elements;
      let minD2 = Infinity, moved = 0;
      if (this.d2.length < pos.count) { this.d2 = new Float32Array(pos.count * 2); this.gz = new Float32Array(pos.count * 2); this.gx = new Float32Array(pos.count * 2); }
      const D2 = this.d2, GX = this.gx, GZ = this.gz;
      for (let i = 0, k = 0; i < pos.count; i++, k += 3) {
        const x = a[k], y = a[k + 1], z = a[k + 2];
        const gx = e[0] * x + e[4] * y + e[8] * z + e[12], gy = e[1] * x + e[5] * y + e[9] * z + e[13], gz = e[2] * x + e[6] * y + e[10] * z + e[14];
        const dx = gx - P.x, dy = gy - P.y, dz = gz - P.z, d2 = dx * dx + dy * dy + dz * dz;
        D2[i] = d2; GX[i] = gx; GZ[i] = gz;
        if (d2 < minD2) minD2 = d2;
        // 押す 向きに 沿った 筒で 測る: 外板と その すぐ 内側の 内張りが 同じだけ 動く (外板が 内張りを 追い越して 突き抜けない)。
        // 奥行き 0.4 m までは 同じ、0.9 m で 0 (反対側は へこまない)
        const t = dx * N.x + dy * N.y + dz * N.z, l2 = d2 - t * t;
        if (l2 >= R2 || t < -0.4 || t > 0.9) continue;
        const fN = t < 0.4 ? 1 : 1 - ((t - 0.4) / 0.5) ** 2;
        const f = (1 - l2 / R2) ** 2 * fN;
        // 凸凹 (しわ): 筒の 断面の 位置で 決まる (奥行きに よらない)
        const qx = dx - t * N.x, qy = dy - t * N.y, qz = dz - t * N.z;
        const wob = 0.7 + 0.3 * Math.sin(qx * 17.3 + qy * 11.1) * Math.cos(qz * 13.7 - qy * 7.3);
        const m = depth * f * wob;
        const bx = base[k], by = base[k + 1], bz = base[k + 2];
        const nx = gx + N.x * m, ny = gy + N.y * m + depth * f * 0.15 * Math.sin(qx * 9.1 + qz * 6.7), nz = gz + N.z * m;
        let lx = ie[0] * nx + ie[4] * ny + ie[8] * nz + ie[12], ly = ie[1] * nx + ie[5] * ny + ie[9] * nz + ie[13], lz = ie[2] * nx + ie[6] * ny + ie[10] * nz + ie[14];
        const ox = lx - bx, oy = ly - by, oz = lz - bz, ol = Math.hypot(ox, oy, oz);
        if (ol > MAX_OFFSET) { const c = MAX_OFFSET / ol; lx = bx + ox * c; ly = by + oy * c; lz = bz + oz * c; }
        a[k] = lx; a[k + 1] = ly; a[k + 2] = lz;
        w[i] = Math.max(w[i], Math.min(1, f * 2.5));
        moved++;
      }
      if (moved) {
        pos.needsUpdate = true;
        s.geom.computeVertexNormals();
        const nA = s.geom.getAttribute('normal') as THREE.BufferAttribute, na = nA.array as Float32Array, bn = s.baseN!;
        for (let i = 0, k = 0; i < w.length; i++, k += 3) {
          const t = w[i];
          let x = na[k], y = na[k + 1], z = na[k + 2];
          if (t <= 0 || x * x + y * y + z * z < 1e-12) { na[k] = bn[k]; na[k + 1] = bn[k + 1]; na[k + 2] = bn[k + 2]; continue; }
          if (x * bn[k] + y * bn[k + 1] + z * bn[k + 2] < 0) { x = -x; y = -y; z = -z; }   // 面の 向きが 逆に 作られた 部品 (両面) でも 外向きに
          x = bn[k] * (1 - t) + x * t; y = bn[k + 1] * (1 - t) + y * t; z = bn[k + 2] * (1 - t) + z * t;
          const l = Math.hypot(x, y, z) || 1; na[k] = x / l; na[k + 1] = y / l; na[k + 2] = z / l;
        }
        nA.needsUpdate = true;
        s.geom.computeBoundingSphere(); s.geom.computeBoundingBox();
        this.total += depth * moved / pos.count;
      }
      // ライト・ガラス: 近くで 強く 当たったら その 付近の 面だけ 割る (左右が 一つの 部品でも 当たった 側だけ)
      if (!s.breakable || Array.isArray(s.origMat) || Math.sqrt(minD2) > R * 0.6) return;
      const om = s.origMat;
      if (v > 5 && isLamp(om)) {
        const out = this.breakFaces(s, (R * 0.6) ** 2, () => { const c = om.clone() as THREE.MeshStandardMaterial; c.emissive.setHex(0); c.emissiveIntensity = 0; c.color.multiplyScalar(0.3); c.roughness = 0.9; c.metalness = 0; return c; });
        if (out.some(([, z]) => z < -0.5)) this.frontLampsOut[P.x < 0 ? 0 : 1] = true;   // 前の ライト (車体の 前 = −z)。左右は 当たった 側
      } else if (v > 12 && isGlass(om)) {
        this.breakFaces(s, (R * 0.7) ** 2, () => { const c = om.clone() as THREE.MeshStandardMaterial; c.color.setHex(0x8a9398); c.opacity = Math.max(0.82, c.opacity); c.roughness = 0.6; c.metalness = 0; return c; });
      }
    }
  }

  /**
   * 当たりの 筒 (軸 P・向き N・半径 R、奥行き −0.4〜0.35 m: 外板の すぐ 内側) に かかる 三角形を、辺が 20 cm 以下に なるまで 4 分割する (最大 3 回)。
   * 形は 索引なしに 直す。頂点の 値 (位置・法線・UV・色) と 元の 位置・法線・動いた 度合いは 辺の 中点で 補間。1 回で 1.2 万・全体で 6 万 頂点 まで
   */
  private tessellate(s: MeshState, P: THREE.Vector3, N: THREE.Vector3, R: number) {
    let g = s.geom!;
    const e = this.m.elements;
    const T = [new Float64Array(3), new Float64Array(3), new Float64Array(3)];
    const G = (a: Float32Array, i: number, o: Float64Array) => {
      const x = a[i * 3], y = a[i * 3 + 1], z = a[i * 3 + 2];
      o[0] = e[0] * x + e[4] * y + e[8] * z + e[12]; o[1] = e[1] * x + e[5] * y + e[9] * z + e[13]; o[2] = e[2] * x + e[6] * y + e[10] * z + e[14];
      return o;
    };
    const posA = g.getAttribute('position').array as Float32Array;
    const vcount = g.getAttribute('position').count;
    const triIdx = g.getIndex() ? (g.getIndex()!.array as ArrayLike<number>) : null;
    const nTri = (triIdx ? triIdx.length : vcount) / 3;
    const vi = (t: number, c: number) => (triIdx ? triIdx[t * 3 + c] : t * 3 + c);
    // 筒に かかって 辺が 長い 三角形が あるか
    const need = (p0: ArrayLike<number>, p1: ArrayLike<number>, p2: ArrayLike<number>) => {
      const cx = (p0[0] + p1[0] + p2[0]) / 3, cy = (p0[1] + p1[1] + p2[1]) / 3, cz = (p0[2] + p1[2] + p2[2]) / 3;
      const L = Math.max(Math.hypot(p0[0] - p1[0], p0[1] - p1[1], p0[2] - p1[2]), Math.hypot(p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]), Math.hypot(p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]));
      if (L <= 0.2) return false;
      const dx = cx - P.x, dy = cy - P.y, dz = cz - P.z, t = dx * N.x + dy * N.y + dz * N.z;
      const l = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - t * t));
      return l < R + L * 0.5 && t > -0.4 - L * 0.5 && t < 0.35 + L * 0.5;   // 外板の すぐ 内側 (35 cm) だけ
    };
    let any = false;
    for (let t = 0; t < nTri && !any; t++) if (need(G(posA, vi(t, 0), T[0]), G(posA, vi(t, 1), T[1]), G(posA, vi(t, 2), T[2]))) any = true;
    if (!any) return;
    // 索引なしへ (元の 位置などの 配列も 同じ 並びに)
    const chans: { a: Float32Array; size: number; attr?: string; norm?: boolean }[] = [];
    for (const name of Object.keys(g.attributes)) {
      const at = g.getAttribute(name) as THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
      if ((at as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute || !(at.array instanceof Float32Array)) return;   // 想定外の 形は 割らない
      chans.push({ a: at.array, size: at.itemSize, attr: name, norm: name === 'normal' });
    }
    chans.push({ a: s.base!, size: 3 }, { a: s.baseN!, size: 3, norm: true }, { a: s.w!, size: 1 });
    const groups = g.groups.length ? g.groups.map((q) => ({ ...q })) : [{ start: 0, count: nTri * 3, materialIndex: 0 }];
    // 出力: 型付き配列を 伸ばしながら 書く (割らない 三角形は そのまま 写す)
    const outs = chans.map((ch) => ({ a: new Float32Array(Math.max(16, ch.a.length * 2)), n: 0, size: ch.size }));
    const put = (c: number, src: ArrayLike<number>, off: number) => {
      const o = outs[c];
      if (o.n + o.size > o.a.length) { const b = new Float32Array(o.a.length * 2); b.set(o.a); o.a = b; }
      for (let k = 0; k < o.size; k++) o.a[o.n++] = src[off + k];
    };
    const copyV = (i: number) => { for (let c = 0; c < chans.length; c++) put(c, chans[c].a, i * chans[c].size); };
    const read = (i: number) => chans.map((ch) => Array.from(ch.a.subarray(i * ch.size, i * ch.size + ch.size)));
    const mid = (A: number[][], B: number[][]) => A.map((v, c) => { const r = v.map((x, k) => (x + B[c][k]) / 2); if (chans[c].norm) { const l = Math.hypot(...r) || 1; for (let k = 0; k < r.length; k++) r[k] /= l; } return r; });
    const posC = chans.findIndex((c) => c.attr === 'position');
    const gp = (V: number[][]) => { const [x, y, z] = V[posC]; return [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]]; };
    let budget = Math.min(12000, 60000 - vcount);
    const emit = (A: number[][], B: number[][], C: number[][], depth: number) => {
      if (depth < 3 && budget > 9 && need(gp(A), gp(B), gp(C))) {
        budget -= 9;
        const ab = mid(A, B), bc = mid(B, C), ca = mid(C, A);
        emit(A, ab, ca, depth + 1); emit(ab, B, bc, depth + 1); emit(ca, bc, C, depth + 1); emit(ab, bc, ca, depth + 1);
        return;
      }
      for (let c = 0; c < chans.length; c++) { put(c, A[c], 0); put(c, B[c], 0); put(c, C[c], 0); }
    };
    const ng = new THREE.BufferGeometry();
    let start = 0;
    for (const gr of groups) {
      const before = outs[0].n / outs[0].size;
      for (let k = gr.start; k < gr.start + gr.count; k += 3) {
        const t = k / 3, i0 = vi(t, 0), i1 = vi(t, 1), i2 = vi(t, 2);
        if (need(G(posA, i0, T[0]), G(posA, i1, T[1]), G(posA, i2, T[2]))) emit(read(i0), read(i1), read(i2), 0);
        else { copyV(i0); copyV(i1); copyV(i2); }
      }
      const cnt = outs[0].n / outs[0].size - before;
      if (g.groups.length) ng.addGroup(start, cnt, gr.materialIndex ?? 0);
      start += cnt;
    }
    const out = outs.map((o) => o.a.subarray(0, o.n));
    chans.forEach((ch, c) => { if (ch.attr) ng.setAttribute(ch.attr, new THREE.BufferAttribute(out[c].slice(), ch.size)); });
    const ci = chans.length - 3;
    s.base = out[ci].slice(); s.baseN = out[ci + 1].slice(); s.w = out[ci + 2].slice();
    g.dispose();
    g = ng; s.geom = g; s.mesh.geometry = g;
    s.origIndex = null; s.bad = null;
  }

  private d2 = new Float32Array(0); private gx = new Float32Array(0); private gz = new Float32Array(0);

  /**
   * 面の 一部を 割れた 材質に: 頂点の 1 つでも 当たりから lim2 (距離²) 以内の 面を 後ろの 組 (材質 1) へ 並べ替える。
   * 戻り値 = 新しく 割れた 面の 中心 (車体の x, z)
   */
  private breakFaces(s: MeshState, lim2: number, make: () => THREE.Material) {
    const g = s.geom!, D2 = this.d2, GX = this.gx, GZ = this.gz;
    if (!s.origIndex) {
      const idx = g.getIndex();
      s.origIndex = idx ? Uint32Array.from(idx.array as ArrayLike<number>) : Uint32Array.from({ length: g.getAttribute('position').count }, (_, i) => i);
      s.bad = new Uint8Array(s.origIndex.length / 3);
      for (const gr of g.groups) if (gr.materialIndex === 1) for (let f = gr.start / 3; f < (gr.start + gr.count) / 3; f++) s.bad[f] = 1;   // 割った あとに 細かく 割り直した 形
    }
    const I = s.origIndex, bad = s.bad!, out: [number, number][] = [];
    for (let f = 0; f < bad.length; f++) {
      if (bad[f]) continue;
      const i0 = I[f * 3], i1 = I[f * 3 + 1], i2 = I[f * 3 + 2];
      if (D2[i0] < lim2 || D2[i1] < lim2 || D2[i2] < lim2) { bad[f] = 1; out.push([(GX[i0] + GX[i1] + GX[i2]) / 3, (GZ[i0] + GZ[i1] + GZ[i2]) / 3]); }
    }
    if (!out.length) return out;
    const good: number[] = [], broke: number[] = [];
    for (let f = 0; f < bad.length; f++) (bad[f] ? broke : good).push(I[f * 3], I[f * 3 + 1], I[f * 3 + 2]);
    g.setIndex([...good, ...broke]);
    g.clearGroups(); g.addGroup(0, good.length, 0); g.addGroup(good.length, broke.length, 1);
    if (!s.broken) {
      const c = make();
      this.clones.push([s.origMat as THREE.Material, c]);
      s.mesh.material = [s.origMat as THREE.Material, c];
      s.broken = true;
    }
    return out;
  }

  /** 毎フレーム: 差し替えた 材質の 表示・映り込みを 元に 合わせる (車内視点で 隠す ガラス など) */
  update() {
    this.process(4);
    for (const [o, c] of this.clones) {
      if (c.visible !== o.visible) c.visible = o.visible;
      const os = o as THREE.MeshStandardMaterial, cs = c as THREE.MeshStandardMaterial;
      if (cs.envMap !== os.envMap) { cs.envMap = os.envMap; cs.needsUpdate = true; }
    }
  }

  /** 前照灯の 明るさの 倍率 (片方 割れると 半分) */
  /** エンジンの 力の 倍率 (前を 潰すと ラジエーターが 傷んで 最大 −12%) */
  get power() { return 1 - 0.12 * this.wear.front; }
  /** 空気抵抗の 倍率 (めくれた・へこんだ 外板で 最大 +11%) */
  get drag() { const w = this.wear; return 1 + 0.05 * w.front + 0.02 * (w.rear + w.left + w.right); }
  /** 前輪の 向きの ずれ [rad] (最大 0.35°: まっすぐ 走るには ほんの少し 当て舵) */
  get pull() { return this.pullAcc * 0.006; }
  /** 傷みの 合計 0..1 (表示用) */
  get level() { const w = this.wear; return Math.min(1, (w.front + w.rear + w.left + w.right) / 2); }

  get headlight() { return 1 - 0.5 * (+this.frontLampsOut[0]) - 0.5 * (+this.frontLampsOut[1]); }

  /** 直す: 形・材質を すべて 元へ */
  reset() {
    this.jobs = [];
    for (const s of this.states) {
      if (s.geom) { s.mesh.geometry = s.origGeom; s.geom.dispose(); s.geom = null; s.base = s.baseN = s.w = null; }
      if (s.broken) { s.mesh.material = s.origMat; s.broken = false; }
      s.origIndex = null; s.bad = null;
    }
    for (const [, c] of this.clones) c.dispose();
    this.clones = [];
    this.total = 0; this.frontLampsOut = [false, false];
    this.wear = { front: 0, rear: 0, left: 0, right: 0 }; this.pullAcc = 0;
  }

  /** 検証用: へこんだ メッシュの 数・割れた 部品の 数 */
  get stats() { return { dented: this.states.filter((s) => s.geom).length, broken: this.states.filter((s) => s.broken).length, total: this.total }; }
}

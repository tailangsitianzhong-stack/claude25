import * as THREE from 'three';
import { asphaltTexture, checkerBanner } from './textures';

export interface TrackQuery {
  s: number;        // 中心線上の進行距離 [m]
  offset: number;   // 中心線からの横ずれ (右が+) [m]
  index: number;
  tx: number; tz: number;   // 進行方向の単位ベクトル
  cx: number; cz: number;   // 中心線上の最近点
}

const CTRL: [number, number][] = [
  [0, 0], [130, -12], [235, 35], [285, 140], [240, 250], [130, 300], [20, 262],
  [-45, 175], [-130, 140], [-215, 185], [-285, 110], [-250, 5], [-160, -65], [-70, -55],
];

export class Track {
  readonly width = 12;
  readonly railOffset = 9.6;
  readonly wallOffset = 9.2;
  pts: THREE.Vector3[] = [];
  tan: THREE.Vector3[] = [];
  right: THREE.Vector3[] = [];
  cum: number[] = [];
  N = 0;
  length = 0;
  private hint = 0;

  constructor() {
    const curve = new THREE.CatmullRomCurve3(CTRL.map(([x, z]) => new THREE.Vector3(x, 0, z)), true, 'catmullrom', 0.5);
    const n = Math.round(curve.getLength() / 3);
    const sp = curve.getSpacedPoints(n);
    sp.pop();
    this.pts = sp;
    this.N = sp.length;
    let acc = 0;
    for (let i = 0; i < this.N; i++) {
      this.cum.push(acc);
      acc += sp[i].distanceTo(sp[(i + 1) % this.N]);
    }
    this.length = acc;
    for (let i = 0; i < this.N; i++) {
      const a = sp[(i - 1 + this.N) % this.N], b = sp[(i + 1) % this.N];
      const t = new THREE.Vector3().subVectors(b, a).setY(0).normalize();
      this.tan.push(t);
      this.right.push(new THREE.Vector3(-t.z, 0, t.x));
    }
  }

  /** スタート地点の姿勢 */
  startPose(index = 3) {
    const p = this.pts[index], t = this.tan[index];
    return { x: p.x, z: p.z, heading: Math.atan2(-t.x, -t.z) };
  }

  query(x: number, z: number, useHint = true): TrackQuery {
    const N = this.N;
    let best = -1, bd = Infinity;
    const scan = (from: number, to: number) => {
      for (let k = from; k <= to; k++) {
        const i = ((k % N) + N) % N;
        const dx = x - this.pts[i].x, dz = z - this.pts[i].z;
        const d = dx * dx + dz * dz;
        if (d < bd) { bd = d; best = i; }
      }
    };
    if (useHint) scan(this.hint - 20, this.hint + 20);
    if (!useHint || bd > 30 * 30) { bd = Infinity; scan(0, N - 1); }
    this.hint = best;

    let res: TrackQuery | null = null, rd = Infinity;
    for (const a of [(best - 1 + N) % N, best]) {
      const b = (a + 1) % N;
      const pa = this.pts[a], pb = this.pts[b];
      const abx = pb.x - pa.x, abz = pb.z - pa.z;
      const l2 = abx * abx + abz * abz;
      const t = Math.max(0, Math.min(1, ((x - pa.x) * abx + (z - pa.z) * abz) / l2));
      const cx = pa.x + abx * t, cz = pa.z + abz * t;
      const d = (x - cx) ** 2 + (z - cz) ** 2;
      if (d < rd) {
        rd = d;
        const ta = this.tan[a], tb = this.tan[b];
        let tx = ta.x + (tb.x - ta.x) * t, tz = ta.z + (tb.z - ta.z) * t;
        const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        const off = (x - cx) * -tz + (z - cz) * tx;
        res = { s: this.cum[a] + Math.sqrt(l2) * t, offset: off, index: a, tx, tz, cx, cz };
      }
    }
    return res!;
  }

  /** 道路・ガードレール・スタートゲートのメッシュを作る */
  buildMeshes(aniso: number): THREE.Group {
    const g = new THREE.Group();
    const N = this.N, hw = this.width / 2;


    // 路面 (左端→右端)
    {
      const pos: number[] = [], uv: number[] = [], idx: number[] = [];
      for (let i = 0; i <= N; i++) {
        const p = this.pts[i % N], r = this.right[i % N];
        const v = (i === N ? this.length : this.cum[i]) / 20;
        pos.push(p.x - r.x * hw, 0.03, p.z - r.z * hw, p.x + r.x * hw, 0.03, p.z + r.z * hw);
        uv.push(0, v, 1, v);
        if (i < N) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      }
      // 面の向きが上を向くように(右手系)並びを調整
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      const m = new THREE.MeshStandardMaterial({ map: asphaltTexture(aniso), roughness: 0.92, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      const mesh = new THREE.Mesh(geo, m);
      mesh.receiveShadow = true;
      g.add(mesh);
    }

    // 路肩 (砂利)
    for (const side of [-1, 1]) {
      const pos: number[] = [], idx: number[] = [];
      for (let i = 0; i <= N; i++) {
        const p = this.pts[i % N], r = this.right[i % N];
        const a = hw - 0.05, b = hw + 3.2;
        pos.push(p.x + r.x * side * a, 0.02, p.z + r.z * side * a, p.x + r.x * side * b, 0.02, p.z + r.z * side * b);
        if (i < N) { const k = i * 2; if (side > 0) idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); else idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setIndex(idx); geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x8a8578, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
      mesh.receiveShadow = true;
      g.add(mesh);
    }

    // ガードレール
    const dummy = new THREE.Object3D();
    const rails = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 0.32, 1), new THREE.MeshStandardMaterial({ color: 0xc4c8cc, metalness: 0.4, roughness: 0.45 }), N * 2);
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.8, 0.14), new THREE.MeshStandardMaterial({ color: 0x777b80, roughness: 0.7 }), N * 2);
    let k = 0;
    for (let i = 0; i < N; i++) {
      const p = this.pts[i], r = this.right[i], t = this.tan[i];
      const segLen = p.distanceTo(this.pts[(i + 1) % N]);
      for (const side of [-1, 1]) {
        dummy.position.set(p.x + r.x * side * this.railOffset, 0.62, p.z + r.z * side * this.railOffset);
        dummy.rotation.set(0, Math.atan2(t.x, t.z), 0);
        dummy.scale.set(1, 1, segLen + 0.05);
        dummy.updateMatrix(); rails.setMatrixAt(k, dummy.matrix);
        dummy.position.y = 0.4; dummy.scale.set(1, 1, 1);
        dummy.updateMatrix(); posts.setMatrixAt(k, dummy.matrix);
        k++;
      }
    }
    rails.castShadow = true; posts.castShadow = true;
    g.add(rails, posts);

    // スタートゲート
    const p0 = this.pts[0], t0 = this.tan[0];
    const gate = new THREE.Group();
    const postGeo = new THREE.BoxGeometry(0.5, 6.4, 0.5);
    const mat = new THREE.MeshStandardMaterial({ color: 0xdddddd, roughness: 0.6 });
    for (const s of [-1, 1]) {
      const m = new THREE.Mesh(postGeo, mat); m.position.set(s * (hw + 1.3), 3.2, 0); m.castShadow = true; gate.add(m);
    }
    const banner = new THREE.Mesh(new THREE.BoxGeometry(this.width + 2.6, 1.3, 0.4), [mat, mat, mat, mat,
      new THREE.MeshBasicMaterial({ map: checkerBanner(aniso) }), new THREE.MeshBasicMaterial({ map: checkerBanner(aniso) })]);
    banner.position.set(0, 6.1, 0); banner.castShadow = true; gate.add(banner);
    gate.position.set(p0.x, 0, p0.z);
    gate.rotation.y = Math.atan2(t0.x, t0.z);
    g.add(gate);
    return g;
  }
}

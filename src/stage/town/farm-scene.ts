/**
 * 田舎の部品の描画 (F4): 農家 (母屋・納屋・物置・屋敷林)・ビニールハウス・かかし・ポンプ小屋。
 * 配置は farm.ts。形は 箱・切妻屋根・円すい・かまぼこ形だけを積んだ 1 つのメッシュ (+ ハウスの半透明の膜 1 つ)。
 */
import * as THREE from 'three';
import { Buf } from './buf';
import { rectCorners, type Farm, type Part, type Rect } from './farm';

const C = (h: number) => new THREE.Color(h);
const WINDOW = C(0x39444f), DOOR = C(0x5a4630), WOODD = C(0x5e4a34), TRUNK = C(0x5a4630), FRAME = C(0xe6e8e4), PLANT = C(0x3f7f2c);
const GREENS = [C(0x1f4a2c), C(0x25552f), C(0x2c5e34)], BROAD = [C(0x4f8a35), C(0x5d9a3c), C(0x467e30)];
const NIGHT_WIN = C(0xffd08a), NIGHT_LAMP = C(0xfff2d0);
const STRAW = C(0xd8bd6a), CLOTH = C(0x4a6fa0), SKIN = C(0xd9b48a);

export class FarmScene {
  readonly group = new THREE.Group();
  /** 三角形の数 (検査用) */
  readonly triangles: number;
  private winMat: THREE.MeshBasicMaterial;
  private lampMat: THREE.MeshBasicMaterial;
  private poolMat: THREE.MeshBasicMaterial;
  private poolMesh: THREE.Mesh;

  constructor(farm: Farm, ground: (x: number, z: number) => number) {
    const b = new Buf(), glass = new Buf(), win = new Buf(), lamp = new Buf(), pool = new Buf();
    let wk = 0;
    const P = (r: Rect, u: number, v: number, y: number) => [r.x + r.ux * u - r.uz * v, y, r.z + r.uz * u + r.ux * v];

    // 切妻の建物 (長さ方向 u、棟も u)
    const building = (p: Part, y: number) => {
      const wall = C(p.color), roof = C(p.roof), y0 = y - 0.8, e = y + p.h, o = 0.55;
      b.box([p.x, 0, p.z], p.ux, p.uz, p.hl, p.hw, y0, e, wall);
      // 屋根: 軒を 0.55 m 出す
      const q = (u: number, v: number, yy: number) => P(p, u, v, yy);
      b.quad(q(-p.hl - o, -p.hw - o, e), q(p.hl + o, -p.hw - o, e), q(p.hl + o, 0, e + p.ridge), q(-p.hl - o, 0, e + p.ridge), roof);
      b.quad(q(-p.hl - o, 0, e + p.ridge), q(p.hl + o, 0, e + p.ridge), q(p.hl + o, p.hw + o, e), q(-p.hl - o, p.hw + o, e), roof);
      for (const su of [-1, 1]) b.tri(q(su * p.hl, -p.hw, e), q(su * p.hl, p.hw, e), q(su * p.hl, 0, e + p.ridge), wall);
      if (p.kind === 'house') {
        // 道路側 (v < 0) の窓と玄関、棟の端の窓
        for (const u of [-3.8, -1.4, 3.6]) {
          // 窓 (夜に灯る。部屋ごとに 明るさを変え、ときどき消えている)
          const k = wk++, on = Math.sin(k * 12.9898 + p.x * 0.1) * 43758.5453 % 1, lit = Math.abs(on) < 0.25 ? 0.08 : 0.55 + 0.45 * Math.abs(on);
          win.quad(q(u - 0.7, -p.hw - 0.03, y + 1.0), q(u + 0.7, -p.hw - 0.03, y + 1.0), q(u + 0.7, -p.hw - 0.03, y + 2.3), q(u - 0.7, -p.hw - 0.03, y + 2.3), new THREE.Color(lit, lit * 0.92, lit * 0.8));
        }
        // 庭の灯り: 母屋の角に 柱と灯具
        const lp = P(p, p.hl + 3, -p.hw - 2, 0);
        b.box(lp, 1, 0, 0.07, 0.07, y - 0.3, y + 4.2, C(0x6f7377));
        lamp.box([lp[0], 0, lp[2]], p.ux, p.uz, 0.26, 0.16, y + 3.98, y + 4.16, C(0xffffff));
        // 地面に落ちる光の輪 (夜だけ 足し算で明るくする)
        const R = 7, pc = (dx: number, dz: number) => [lp[0] + dx, ground(lp[0] + dx, lp[2] + dz) + 0.12, lp[2] + dz];
        pool.quad(pc(-R, R), pc(R, R), pc(R, -R), pc(-R, -R), null, [0, 0, 1, 0, 1, 1, 0, 1]);
        b.quad(q(1.0, -p.hw - 0.03, y), q(2.2, -p.hw - 0.03, y), q(2.2, -p.hw - 0.03, y + 2.1), q(1.0, -p.hw - 0.03, y + 2.1), DOOR);
        // 縁側の庇
        b.box(P(p, 0, -p.hw - 0.7, 0), p.ux, p.uz, p.hl - 0.4, 0.7, y + 2.5, y + 2.58, roof);
      } else if (p.kind === 'barn') {
        b.quad(q(-1.6, -p.hw - 0.03, y), q(1.6, -p.hw - 0.03, y), q(1.6, -p.hw - 0.03, y + 2.4), q(-1.6, -p.hw - 0.03, y + 2.4), WOODD);     // 大戸
      } else if (p.kind === 'pump') {
        b.quad(q(-0.5, -p.hw - 0.03, y), q(0.5, -p.hw - 0.03, y), q(0.5, -p.hw - 0.03, y + 1.9), q(-0.5, -p.hw - 0.03, y + 1.9), DOOR);
      }
    };
    for (const s of farm.steads) for (const p of s.parts) building(p, ground(p.x, p.z));
    for (const p of farm.pumps) building(p, ground(p.x, p.z));

    // 屋敷林
    const cone = (x: number, y: number, z: number, r: number, h: number, n: number, col: THREE.Color, rot: number) => {
      for (let k = 0; k < n; k++) {
        const a0 = rot + (k / n) * Math.PI * 2, a1 = rot + ((k + 1) / n) * Math.PI * 2;
        b.tri([x + Math.cos(a0) * r, y, z + Math.sin(a0) * r], [x, y + h, z], [x + Math.cos(a1) * r, y, z + Math.sin(a1) * r], col);
      }
    };
    let ti = 0;
    for (const s of farm.steads) for (const t of s.trees) {
      const y = ground(t.x, t.z), k = ti++, rot = k * 0.7;
      b.box([t.x, 0, t.z], 1, 0, 0.22, 0.22, y - 0.3, y + t.h * 0.3, TRUNK);
      if (t.conifer) {
        const col = GREENS[k % 3];
        cone(t.x, y + t.h * 0.18, t.z, t.r, t.h * 0.5, 6, col, rot);
        cone(t.x, y + t.h * 0.45, t.z, t.r * 0.72, t.h * 0.4, 6, col, rot + 0.3);
        cone(t.x, y + t.h * 0.68, t.z, t.r * 0.45, t.h * 0.32, 6, col, rot + 0.6);
      } else {
        const col = BROAD[k % 3], cy = y + t.h * 0.62, rr = t.r * 1.3, hh = t.h * 0.4;
        // 下・中・上の 3 つの輪と 頂点 (丸みのある形)
        const ring = [[-0.55, 0.62], [0, 1], [0.5, 0.72]].map(([dy, k]) => ({ y: cy + hh * dy, r: rr * k }));
        const pt = (i: number, q: { y: number; r: number }): number[] => { const a0 = rot + (i / 7) * Math.PI * 2; return [t.x + Math.cos(a0) * q.r, q.y, t.z + Math.sin(a0) * q.r]; };
        for (let i = 0; i < 7; i++) {
          const j = i + 1;
          b.tri(pt(i, ring[0]), pt(j, ring[0]), [t.x, cy - hh * 0.95, t.z], col);
          for (let q = 0; q < 2; q++) b.quad(pt(i, ring[q]), pt(j, ring[q]), pt(j, ring[q + 1]), pt(i, ring[q + 1]), col);
          b.tri(pt(i, ring[2]), pt(j, ring[2]), [t.x, cy + hh * 0.95, t.z], col);
        }
      }
    }

    // かかし
    for (const s of farm.scarecrows) {
      const y = ground(s.x, s.z), ux = Math.cos(s.yaw), uz = Math.sin(s.yaw);
      b.box([s.x, 0, s.z], ux, uz, 0.05, 0.05, y - 0.2, y + 1.9, WOODD);
      b.box([s.x, 0, s.z], ux, uz, 0.05, 0.8, y + 1.35, y + 1.42, WOODD);
      b.box([s.x, 0, s.z], ux, uz, 0.16, 0.3, y + 1.0, y + 1.65, CLOTH);
      b.box([s.x, 0, s.z], ux, uz, 0.12, 0.12, y + 1.68, y + 1.92, SKIN);
      cone(s.x, y + 1.9, s.z, 0.42, 0.28, 8, STRAW, 0);
    }

    // ビニールハウス: かまぼこ形の膜 (半透明) と 土台・畝・骨組み
    const N = 8;
    for (const g of farm.greenhouses) {
      const y = ground(g.x, g.z), H = 2.9;
      const arc = (a: number, u: number) => P(g, u, -Math.cos(a) * g.hw, y + Math.sin(a) * H);
      for (let k = 0; k < N; k++) {
        const a0 = (k / N) * Math.PI, a1 = ((k + 1) / N) * Math.PI;
        glass.quad(arc(a0, -g.hl), arc(a0, g.hl), arc(a1, g.hl), arc(a1, -g.hl), null);
        for (const su of [-1, 1]) glass.tri(P(g, su * g.hl, 0, y), arc(su > 0 ? a0 : a1, su * g.hl), arc(su > 0 ? a1 : a0, su * g.hl), null);
      }
      b.box([g.x, 0, g.z], g.ux, g.uz, g.hl, g.hw - 0.4, y - 0.2, y + 0.9, PLANT);                                    // 中の作物
      for (const sv of [-1, 1]) b.box(P(g, 0, sv * g.hw, 0), g.ux, g.uz, g.hl, 0.07, y - 0.1, y + 0.3, FRAME);   // 土台
      for (let u = -g.hl; u <= g.hl + 0.01; u += g.hl / 4) {                                                       // 骨組み (アーチの柱)
        for (let k = 0; k < N; k++) {
          const a0 = (k / N) * Math.PI, a1 = ((k + 1) / N) * Math.PI;
          const A = arc(a0, u), B = arc(a1, u);
          b.quad(A, B, [B[0], B[1] + 0.07, B[2]], [A[0], A[1] + 0.07, A[2]], FRAME);
        }
      }
    }

    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(b.geometry(), mat);
    mesh.castShadow = true; mesh.receiveShadow = true;
    this.group.add(mesh);
    const gmesh = new THREE.Mesh(glass.geometry(), new THREE.MeshStandardMaterial({ color: 0xe4f1ea, roughness: 0.25, metalness: 0, transparent: true, opacity: 0.33, side: THREE.DoubleSide, depthWrite: false }));
    gmesh.renderOrder = 1;
    this.group.add(gmesh);
    this.winMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: WINDOW, side: THREE.DoubleSide });
    this.lampMat = new THREE.MeshBasicMaterial({ color: 0x8a8d90 });
    this.group.add(new THREE.Mesh(win.geometry(), this.winMat), new THREE.Mesh(lamp.geometry(), this.lampMat));
    // 光の輪: 中心が明るく 縁で 0 になる 丸い模様
    const n = 32, tex = new Uint8Array(n * n * 4);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const d = Math.min(1, Math.hypot(i + 0.5 - n / 2, j + 0.5 - n / 2) / (n / 2)), v = Math.round(255 * (1 - d) ** 2);
      tex.set([v, v, v, 255], (j * n + i) * 4);
    }
    const map = new THREE.DataTexture(tex, n, n); map.needsUpdate = true; map.magFilter = THREE.LinearFilter;
    this.poolMat = new THREE.MeshBasicMaterial({ map, color: 0x000000, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    this.poolMesh = new THREE.Mesh(pool.geometry(), this.poolMat);
    this.poolMesh.visible = false; this.poolMesh.renderOrder = 2;
    this.group.add(this.poolMesh);
    this.triangles = (b.idx.length + glass.idx.length + win.idx.length + lamp.idx.length + pool.idx.length) / 3;
    void rectCorners;
  }

  /** 夜: 窓が灯り、庭の灯りがつく (windows: 0..1 = 建物の窓と同じ、lamps: 街灯の明るさ) */
  setNight(windows: number, lamps: number) {
    const n = Math.min(1, windows / 2.2);      // 夜 2.2・夕方 0.5
    this.winMat.color.copy(WINDOW).lerp(NIGHT_WIN, n);
    const l = Math.min(1, lamps / 5);
    this.lampMat.color.set(0x8a8d90).lerp(NIGHT_LAMP, l);
    this.poolMat.color.setRGB(0.55, 0.48, 0.36).multiplyScalar(l);
    this.poolMesh.visible = l > 0.3;
  }
}

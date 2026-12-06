/**
 * ほかの車の描画。車種ごとに 車体 (塗装は instanceColor、ガラス・タイヤは頂点色) と
 * 前照灯・尾灯の板 (MeshBasic、明るさを instanceColor で) を InstancedMesh で描く (車種 4 × 3 = 12 回の描画)。
 */
import * as THREE from 'three';
import { KIND_SIZE, type Agent, type TrafficSim } from './traffic';

const MAX = 64;
type Col = [number, number, number];
const PAINT: Col = [1, 1, 1], GLASS: Col = [0.06, 0.07, 0.08], TIRE: Col = [0.05, 0.05, 0.05], DARK: Col = [0.16, 0.16, 0.17], CARGO: Col = [0.86, 0.87, 0.88];

/** 底面と上面の長方形 (x0,x1,z0,z1) をつないだ六面体。前が −z */
class Geo {
  pos: number[] = []; col: number[] = [];
  hexa(b: [number, number, number, number], y0: number, t: [number, number, number, number], y1: number, c: Col) {
    const P = [
      [b[0], y0, b[2]], [b[1], y0, b[2]], [b[1], y0, b[3]], [b[0], y0, b[3]],
      [t[0], y1, t[2]], [t[1], y1, t[2]], [t[1], y1, t[3]], [t[0], y1, t[3]],
    ];
    const F = [[0, 1, 2, 3], [7, 6, 5, 4], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]];
    for (const [a, b2, c2, d] of F) for (const k of [a, b2, c2, a, c2, d]) { this.pos.push(...P[k]); this.col.push(...c); }
  }
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, c: Col) { this.hexa([x0, x1, z0, z1], y0, [x0, x1, z0, z1], y1, c); }
  quad(x: number, y: number, z: number, w: number, h: number, facing: 1 | -1) {
    const x0 = x - w / 2, x1 = x + w / 2, y0 = y - h / 2, y1 = y + h / 2;
    const v = facing > 0 ? [[x0, y0], [x1, y0], [x1, y1], [x0, y0], [x1, y1], [x0, y1]] : [[x0, y0], [x1, y1], [x1, y0], [x0, y0], [x0, y1], [x1, y1]];
    for (const [px, py] of v) { this.pos.push(px, py, z); this.col.push(1, 1, 1); }
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeVertexNormals();
    return g;
  }
}

function bodyGeo(kind: number) {
  const [L, W] = KIND_SIZE[kind], g = new Geo(), hw = W / 2, hl = L / 2;
  const wheels = (r: number, zf: number, zr: number) => {
    for (const z of [zf, zr]) { g.box(-hw + 0.02, -hw + 0.28, 0, r * 2, z - r, z + r, TIRE); g.box(hw - 0.28, hw - 0.02, 0, r * 2, z - r, z + r, TIRE); }
  };
  if (kind === 0) {               // セダン
    g.box(-hw, hw, 0.28, 0.78, -hl, hl, PAINT);
    g.box(-hw + 0.05, hw - 0.05, 0.12, 0.3, -hl + 0.3, hl - 0.3, DARK);
    g.hexa([-hw + 0.04, hw - 0.04, -0.85, 1.25], 0.78, [-hw + 0.2, hw - 0.2, -0.3, 0.85], 1.36, GLASS);
    g.box(-hw + 0.21, hw - 0.21, 1.36, 1.43, -0.28, 0.83, PAINT);
    wheels(0.31, -hl + 0.85, hl - 0.85);
  } else if (kind === 1) {        // 軽 (背の高い箱)
    g.box(-hw, hw, 0.26, 0.85, -hl, hl, PAINT);
    g.box(-hw + 0.05, hw - 0.05, 0.12, 0.28, -hl + 0.25, hl - 0.25, DARK);
    g.hexa([-hw + 0.03, hw - 0.03, -hl + 0.65, hl - 0.08], 0.85, [-hw + 0.1, hw - 0.1, -hl + 1.0, hl - 0.12], 1.56, GLASS);
    g.box(-hw + 0.1, hw - 0.1, 1.56, 1.64, -hl + 1.0, hl - 0.12, PAINT);
    wheels(0.27, -hl + 0.55, hl - 0.55);
  } else if (kind === 2) {        // ミニバン
    g.box(-hw, hw, 0.3, 0.92, -hl, hl, PAINT);
    g.box(-hw + 0.05, hw - 0.05, 0.14, 0.32, -hl + 0.3, hl - 0.3, DARK);
    g.hexa([-hw + 0.03, hw - 0.03, -hl + 1.0, hl - 0.1], 0.92, [-hw + 0.12, hw - 0.12, -hl + 1.55, hl - 0.15], 1.76, GLASS);
    g.box(-hw + 0.12, hw - 0.12, 1.76, 1.85, -hl + 1.55, hl - 0.15, PAINT);
    wheels(0.32, -hl + 0.9, hl - 0.85);
  } else {                        // 小型トラック (箱車)
    g.box(-hw + 0.05, hw - 0.05, 0.35, 0.65, -hl + 0.2, hl - 0.1, DARK);
    g.box(-hw, hw, 0.6, 1.55, -hl, -hl + 1.75, PAINT);
    g.hexa([-hw, hw, -hl + 0.05, -hl + 1.75], 1.55, [-hw + 0.08, hw - 0.08, -hl + 0.25, -hl + 1.75], 2.5, GLASS);
    g.box(-hw + 0.08, hw - 0.08, 2.5, 2.6, -hl + 0.25, -hl + 1.75, PAINT);
    g.box(-hw - 0.02, hw + 0.02, 0.75, 3.0, -hl + 1.9, hl, CARGO);
    wheels(0.42, -hl + 1.05, hl - 1.5);
  }
  return g.build();
}

function lampGeo(kind: number, front: boolean) {
  const [L, W] = KIND_SIZE[kind], g = new Geo(), hw = W / 2, hl = L / 2;
  const y = kind === 3 ? (front ? 0.95 : 0.55) : kind === 1 ? 0.72 : 0.68;
  const z = front ? -hl - 0.012 : hl + 0.012, w = front ? 0.34 : 0.3, h = front ? 0.14 : 0.16;
  for (const s of [-1, 1]) g.quad(s * (hw - 0.27), y, z, w, h, front ? -1 : 1);
  return g.build();
}

export class TrafficScene {
  readonly group = new THREE.Group();
  private bodies: THREE.InstancedMesh[] = [];
  private heads: THREE.InstancedMesh[] = [];
  private tails: THREE.InstancedMesh[] = [];
  private night = false;
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private e = new THREE.Euler(0, 0, 0, 'YXZ');
  private p = new THREE.Vector3(); private one = new THREE.Vector3(1, 1, 1); private c = new THREE.Color();
  private bodyMat: THREE.MeshStandardMaterial;

  constructor() {
    this.bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.25 });
    const lampMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    for (let k = 0; k < 4; k++) {
      const b = new THREE.InstancedMesh(bodyGeo(k), this.bodyMat, MAX);
      b.castShadow = true; b.receiveShadow = true;
      const h = new THREE.InstancedMesh(lampGeo(k, true), lampMat, MAX), t = new THREE.InstancedMesh(lampGeo(k, false), lampMat, MAX);
      for (const o of [b, h, t]) { o.frustumCulled = false; o.count = 0; o.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.group.add(o); }
      // instanceColor を作っておく
      b.setColorAt(0, this.c.set(0xffffff)); h.setColorAt(0, this.c); t.setColorAt(0, this.c);
      this.bodies.push(b); this.heads.push(h); this.tails.push(t);
    }
  }

  setNight(on: boolean) { this.night = on; }
  setEnvMap(env: THREE.Texture | null) { this.bodyMat.envMap = env; this.bodyMat.envMapIntensity = 0.6; this.bodyMat.needsUpdate = true; }

  update(sim: TrafficSim | null, nowMs: number) {
    const n = [0, 0, 0, 0];
    const blink = Math.floor(nowMs / 400) % 2 === 0;
    if (sim) for (const a of sim.agents) {
      const k = a.kind;
      if (n[k] >= MAX) continue;
      this.pose(a);
      const i = n[k]++;
      this.bodies[k].setMatrixAt(i, this.m); this.heads[k].setMatrixAt(i, this.m); this.tails[k].setMatrixAt(i, this.m);
      this.bodies[k].setColorAt(i, this.c.setHex(a.color));
      // 前照灯: 夜は明るく、昼は消えた灯器の色。尾灯: 夜は点灯、ブレーキで明るく。止まった車はハザード
      const hazard = a.crashT > 0 && blink;
      if (hazard) this.heads[k].setColorAt(i, this.c.setRGB(1.0, 0.55, 0.1));
      else if (this.night) this.heads[k].setColorAt(i, this.c.setRGB(1.6, 1.55, 1.35));
      else this.heads[k].setColorAt(i, this.c.setRGB(0.55, 0.57, 0.6));
      const tail = hazard ? [1.0, 0.5, 0.08] : a.brake ? [1.6, 0.08, 0.05] : this.night ? [0.75, 0.04, 0.03] : [0.32, 0.03, 0.03];
      this.tails[k].setColorAt(i, this.c.setRGB(tail[0], tail[1], tail[2]));
    }
    for (let k = 0; k < 4; k++) for (const o of [this.bodies[k], this.heads[k], this.tails[k]]) {
      o.count = n[k];
      o.instanceMatrix.needsUpdate = true;
      if (o.instanceColor) o.instanceColor.needsUpdate = true;
    }
  }

  private pose(a: Agent) {
    this.e.set(a.pitch, a.heading, a.roll, 'YXZ');
    this.q.setFromEuler(this.e);
    this.m.compose(this.p.set(a.x, a.y, a.z), this.q, this.one);
  }
}

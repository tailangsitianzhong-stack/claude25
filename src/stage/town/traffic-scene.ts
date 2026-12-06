/**
 * ほかの車の描画。車種 × 詳細度 (近く / 中 / 遠く) ごとに InstancedMesh。
 *  - 車体は car-model.ts で作る。塗装の色は instanceColor、灯火の明るさは インスタンスの lampOn 属性。
 *  - タイヤは近く・中の車だけ、全車種で共通の InstancedMesh (回転と前輪の切れ角つき)。遠くは車体に焼き込み。
 *  - 近く: カメラから 45 m 以内の近い順に 12 台、中: 120 m 以内、遠く: それより先。
 */
import * as THREE from 'three';
import { CAR_SPECS } from './car-types';
import { buildCarGeometry, buildWheelGeometry, carMaterial, wheelSlots, type Lod, type WheelSlot } from './car-model';
import type { Agent, TrafficSim } from './traffic';
import type { ParkedCar, ParkedIndex } from './parking';

const CAP: Record<Lod, number> = { 0: 12, 1: 64, 2: 64 };
const NEAR_D = 45, MID_D = 120;

interface Slot { mesh: THREE.InstancedMesh; lamp: THREE.InstancedBufferAttribute; n: number }
interface Track { heading: number; yaw: number; t: number }

export class TrafficScene {
  readonly group = new THREE.Group();
  private slots: Slot[][] = [];            // [車種][詳細度]
  private wheels: THREE.InstancedMesh[] = [];
  private wheelN = [0, 0];
  private wheelSlots: WheelSlot[][];
  private night = false;
  /** 路上駐車を描く距離 (画質で変える) */
  parkDist = 260;
  private mat = carMaterial();
  private wheelMat = carMaterial();
  private track = new Map<number, Track>();
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private e = new THREE.Euler(0, 0, 0, 'YXZ');
  private p = new THREE.Vector3(); private one = new THREE.Vector3(1, 1, 1); private c = new THREE.Color();
  private mw = new THREE.Matrix4(); private mt = new THREE.Matrix4(); private mr = new THREE.Matrix4(); private ms = new THREE.Matrix4();
  private order: { a: Agent | ParkedCar; d: number }[] = [];

  constructor() {
    this.wheelSlots = CAR_SPECS.map((c) => wheelSlots(c));
    for (const spec of CAR_SPECS) {
      const row: Slot[] = [];
      for (const lod of [0, 1, 2] as Lod[]) {
        const g = buildCarGeometry(spec, lod), cap = CAP[lod];
        const lamp = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
        lamp.setUsage(THREE.DynamicDrawUsage);
        g.setAttribute('lampOn', lamp);
        const mesh = new THREE.InstancedMesh(g, this.mat, cap);
        mesh.castShadow = lod < 2; mesh.receiveShadow = lod === 0;
        this.prep(mesh);
        mesh.setColorAt(0, this.c.set(0xffffff));
        row.push({ mesh, lamp, n: 0 });
      }
      this.slots.push(row);
    }
    for (const lod of [0, 1] as const) {
      const cap = CAP[lod] * 6, w = new THREE.InstancedMesh(buildWheelGeometry(lod), this.wheelMat, cap);
      w.castShadow = lod === 0;
      this.prep(w);
      this.wheels.push(w);
    }
  }

  private prep(o: THREE.InstancedMesh) {
    o.frustumCulled = false; o.count = 0; o.visible = false;
    o.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(o);
  }

  setNight(on: boolean) { this.night = on; }
  setEnvMap(env: THREE.Texture | null) {
    for (const m of [this.mat, this.wheelMat]) { m.envMap = env; m.envMapIntensity = 0.7; m.needsUpdate = true; }
  }

  /** cam: カメラの位置 (詳細度を決める)。vis: 見えるか (見えない車は描かない。近くの車は影のため描く) */
  update(sim: TrafficSim | null, nowMs: number, cam?: THREE.Vector3, vis?: (x: number, y: number, z: number) => boolean, parked?: ParkedIndex | null) {
    for (const row of this.slots) for (const s of row) s.n = 0;
    this.wheelN[0] = this.wheelN[1] = 0;
    const blink = Math.floor(nowMs / 380) % 2 === 0, t = nowMs / 1000;
    const order = this.order; order.length = 0;
    if (sim) for (const a of sim.agents) {
      const d = cam ? Math.hypot(a.x - cam.x, a.y - cam.y, a.z - cam.z) : 100;
      if (d > 30 && vis && !vis(a.x, a.y + 1, a.z)) continue;
      order.push({ a, d });
    }
    // 路上駐車: 近くのものだけ
    const PARK_D = this.parkDist;
    if (parked && cam) parked.near(cam.x, cam.z, PARK_D, (c) => {
      const d = Math.hypot(c.x - cam.x, c.y - cam.y, c.z - cam.z);
      if (d > PARK_D || (d > 30 && vis && !vis(c.x, c.y + 1, c.z))) return;
      order.push({ a: c, d });
    });
    order.sort((p, q) => p.d - q.d);
    let nearN = 0;
    const seen = new Set<number>();
    for (const { a, d } of order) {
      seen.add(a.id);
      const k = a.kind, spec = CAR_SPECS[k];
      let lod: Lod = d < NEAR_D && nearN < CAP[0] ? 0 : d < MID_D ? 1 : 2;
      if (lod === 0) nearN++;
      let sl = this.slots[k][lod];
      if (sl.n >= CAP[lod]) { lod = 2; sl = this.slots[k][2]; if (sl.n >= CAP[2]) continue; }
      const i = sl.n++;
      // 曲がる速さ (前輪の切れ角とウインカーに使う)
      let tr = this.track.get(a.id);
      if (!tr) { tr = { heading: a.heading, yaw: 0, t }; this.track.set(a.id, tr); }
      const dt = t - tr.t;
      if (dt > 0.001) {
        let dh = a.heading - tr.heading; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
        tr.yaw += (dh / dt - tr.yaw) * Math.min(1, dt * 6); tr.heading = a.heading; tr.t = t;
      }
      this.e.set(a.pitch, a.heading, a.roll, 'YXZ');
      this.q.setFromEuler(this.e);
      this.m.compose(this.p.set(a.x, a.y, a.z), this.q, this.one);
      sl.mesh.setMatrixAt(i, this.m);
      sl.mesh.setColorAt(i, this.c.setHex(a.color));
      // 灯火: 前照灯 (夜)、尾灯 (夜 + ブレーキ)、ウインカー (曲がる所・車線変更)、止まった車はハザード
      const isParked = 'side' in a, hazard = a.crashT > 0;
      const turnL = isParked ? false : a.turn ? a.turn.move.turn === 'L' : a.next ? a.next.move.turn === 'L' && a.v < 9 : false;
      const turnR = isParked ? false : a.turn ? a.turn.move.turn === 'R' : a.next ? a.next.move.turn === 'R' && a.v < 9 : false;
      const head = this.night && !isParked ? 4.5 : 0;
      const tail = (this.night && !isParked ? 0.9 : 0) + (a.brake ? 2.6 : 0);
      const ambL = blink && (hazard || turnL) ? 2.2 : 0, ambR = blink && (hazard || turnR) ? 2.2 : 0;
      sl.lamp.setXYZW(i, head, tail, ambL, ambR);
      // タイヤ
      if (lod < 2) {
        const wm = this.wheels[lod], spin = a.odo / spec.tireR;
        const steer = Math.max(-0.55, Math.min(0.55, Math.atan((spec.wb * tr.yaw) / Math.max(2, a.v))));
        for (const w of this.wheelSlots[k]) {
          const j = this.wheelN[lod]++;
          if (j >= wm.instanceMatrix.count) break;
          const left = w.x < 0;
          this.mt.makeTranslation(w.x, w.r, w.u - spec.L / 2);
          this.mr.makeRotationY((w.steer ? steer : 0) + (left ? Math.PI : 0));
          this.mw.multiplyMatrices(this.m, this.mt).multiply(this.mr);
          this.mr.makeRotationX(left ? spin : -spin);
          this.ms.makeScale(w.w, w.r, w.r);
          this.mw.multiply(this.mr).multiply(this.ms);
          wm.setMatrixAt(j, this.mw);
        }
      }
    }
    for (const id of this.track.keys()) if (!seen.has(id)) this.track.delete(id);
    for (const row of this.slots) for (const s of row) {
      const o = s.mesh;
      o.count = s.n; o.visible = s.n > 0;
      if (s.n) { o.instanceMatrix.needsUpdate = true; if (o.instanceColor) o.instanceColor.needsUpdate = true; s.lamp.needsUpdate = true; }
    }
    this.wheels.forEach((w, l) => { w.count = Math.min(this.wheelN[l], w.instanceMatrix.count); w.visible = w.count > 0; if (w.count) w.instanceMatrix.needsUpdate = true; });
  }
}

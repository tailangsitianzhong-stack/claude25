/**
 * 電車の描画: 車両の種類ごとに InstancedMesh (先頭・最後尾・中間・台車・輪軸)。
 * 台車は線路の上を走り、車体は前後の台車の位置から向きと傾きを決める (カーブでは台車ごとに線路に沿う)。
 */
import * as THREE from 'three';
import { CAR, buildTrainGeos, trainMaterials } from './train-model';
import { TRAIN_LEN, trackOffset, type Train } from './trains';
import { railHeadY } from './rail-profile';
import type { Road } from '../roads';

const MAX_TRAINS = 4;
const NIGHT_GLASS = new THREE.Color(0xffe6b0), DAY_GLASS = new THREE.Color(0x2b3a49);

export class TrainScene {
  readonly group = new THREE.Group();
  private lead: THREE.InstancedMesh; private tail: THREE.InstancedMesh; private mid: THREE.InstancedMesh;
  private bogie: THREE.InstancedMesh; private wheel: THREE.InstancedMesh;
  private mats = trainMaterials();
  private night = 0;
  private m = new THREE.Matrix4(); private n = new THREE.Matrix4();
  private v1 = new THREE.Vector3(); private v2 = new THREE.Vector3(); private v3 = new THREE.Vector3();
  private p = { x: 0, y: 0, z: 0, tx: 0, tz: 0 };

  constructor(private rail: Road, private cross: [number, number][]) {
    const g = buildTrainGeos(), M = this.mats;
    const carMats = [M.body, M.glass, M.lamp];
    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], n: number) => {
      const im = new THREE.InstancedMesh(geo, mat, n);
      im.count = 0; im.frustumCulled = false; im.castShadow = true; im.receiveShadow = true;
      this.group.add(im);
      return im;
    };
    this.lead = mk(g.lead, carMats, MAX_TRAINS);
    this.tail = mk(g.tail, carMats, MAX_TRAINS);
    this.mid = mk(g.mid, carMats, MAX_TRAINS * 2);
    this.bogie = mk(g.bogie, [M.metal, M.metal, M.metal], MAX_TRAINS * CAR.consists * 2);
    this.wheel = mk(g.wheel, [M.metal, M.metal, M.metal], MAX_TRAINS * CAR.consists * 4);
    this.group.visible = false;
    this.setNight(0);
  }

  /** 夜の明るさ (0 = 昼): 窓が車内の灯りで光り、灯火が明るくなる */
  setNight(lamps: number) {
    this.night = Math.min(1, lamps / 5);
    this.mats.glass.color.copy(DAY_GLASS).lerp(NIGHT_GLASS, this.night);
    this.mats.lamp.color.setScalar(0.55 + 1.1 * this.night);
  }

  /** 線路の上の点 (s, 横位置 off): 位置と進む向き (+s) */
  private at(s: number, off: number) {
    const r = this.rail, n = r.n;
    let lo = 0, hi = n - 1;
    if (s <= 0) { lo = 0; } else if (s >= r.s[n - 1]) { lo = n - 2; } else { while (hi - lo > 1) { const m = (lo + hi) >> 1; if (r.s[m] <= s) lo = m; else hi = m; } }
    const L = (r.s[lo + 1] - r.s[lo]) || 1, u = (s - r.s[lo]) / L;    // 端の外は 端の区間の延長
    const tx = r.tx[lo], tz = r.tz[lo];
    const x = r.x[lo] + (r.x[lo + 1] - r.x[lo]) * u - tz * off, z = r.z[lo] + (r.z[lo + 1] - r.z[lo]) * u + tx * off;
    const sc = Math.max(0, Math.min(r.s[n - 1], s));
    this.p.x = x; this.p.z = z; this.p.y = railHeadY(r, this.cross, sc) + (s - sc) * 0; this.p.tx = tx; this.p.tz = tz;
    return this.p;
  }

  update(trains: Train[]) {
    this.group.visible = trains.length > 0;
    let nl = 0, nt = 0, nm = 0, nb = 0, nw = 0;
    const lenR = this.rail.s[this.rail.n - 1];
    for (const t of trains.slice(0, MAX_TRAINS)) {
      const off = trackOffset(t.dir);
      for (let k = 0; k < CAR.consists; k++) {
        // 先頭から k 両目の中心の s (進む向きの後ろへ)
        const sc = t.head - t.dir * (k * CAR.pitch + CAR.pitch / 2 - 0.15);
        if (sc < -CAR.pitch * 0.7 || sc > lenR + CAR.pitch * 0.7) continue;     // トンネルの奥の車両は出さない
        const sf = sc + t.dir * CAR.bogie, sr = sc - t.dir * CAR.bogie;         // 前・後ろの台車
        const pf = this.at(sf, off), fx = pf.x, fy = pf.y, fz = pf.z;
        const pr = this.at(sr, off), rx = pr.x, ry = pr.y, rz = pr.z;
        // 車体: 前後の台車を結ぶ向き。−z が進む向き (先頭車)
        const fwd = this.v1.set(fx - rx, fy - ry, fz - rz).normalize();
        const back = this.v2.copy(fwd).multiplyScalar(-1);
        const right = this.v3.crossVectors(new THREE.Vector3(0, 1, 0), back).normalize();     // x = y × z
        const up = new THREE.Vector3().crossVectors(back, right);
        const mtx = (flip: boolean) => {
          const z = flip ? fwd : back, x = flip ? right.clone().multiplyScalar(-1) : right;
          return this.m.makeBasis(x, up, z).setPosition((fx + rx) / 2, (fy + ry) / 2, (fz + rz) / 2);
        };
        if (k === 0) this.lead.setMatrixAt(nl++, mtx(false));
        else if (k === CAR.consists - 1) this.tail.setMatrixAt(nt++, mtx(true));
        else this.mid.setMatrixAt(nm++, mtx(false));
        // 台車と輪軸 (前後の台車を それぞれ線路の向きに)
        for (const sb of [sf, sr]) {
          const q = this.at(sb, off);
          const tg = this.v1.set(q.tx * t.dir, 0, q.tz * t.dir).normalize();
          const bz = tg.clone().multiplyScalar(-1);                                          // 台車の −z も進む向き
          const bx = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), bz).normalize();
          const B = new THREE.Matrix4().makeBasis(bx, new THREE.Vector3(0, 1, 0), bz).setPosition(q.x, q.y, q.z);
          this.bogie.setMatrixAt(nb++, B);
          for (const wz of [-CAR.wheelbase / 2, CAR.wheelbase / 2]) {
            const W = new THREE.Matrix4().multiplyMatrices(B, this.n.makeTranslation(0, CAR.wheelR, wz));
            W.multiply(new THREE.Matrix4().makeRotationX(t.odo / CAR.wheelR));
            this.wheel.setMatrixAt(nw++, W);
          }
        }
      }
    }
    this.lead.count = nl; this.tail.count = nt; this.mid.count = nm; this.bogie.count = nb; this.wheel.count = nw;
    for (const im of [this.lead, this.tail, this.mid, this.bogie, this.wheel]) im.instanceMatrix.needsUpdate = true;
    void TRAIN_LEN;
  }
}

/**
 * 踏切の動く・光る所 (R1): 遮断機の箱・遮断かん (黄と黒の縞、おもり)・赤色灯 (交互に点滅)・方向指示器の矢印・夜の赤い光の輪。
 * 柱・踏切警標などの動かない所は townscape.ts の警報機 (近くだけ描く)。
 *
 * 柱のローカル座標: +z が正面 (近づいてくる車の方)、+x がその右 (= 道路の中央の側)。
 * 遮断かんは 機械箱の前の軸 (高さ 1.0 m) で回り、立った状態 (真上) から 6 秒で水平 (armSide の向き) に降りる。
 */
import * as THREE from 'three';
import type { Crossing, LevelCrossing } from './blocks';
import { CrossingSystem, HINGE_X, HINGE_Y, HINGE_Z, type GateRun } from './crossings';

const SEG = 0.5;               // 縞 1 つの長さ
const YEL = new THREE.Color(0xf2c21a), BLK = new THREE.Color(0x1a1a1a), BOX = new THREE.Color(0xd9d6cc), WEIGHT = new THREE.Color(0x2c2c2c);
const LAMP_ON = new THREE.Color(0xff3a22).multiplyScalar(1.6), LAMP_OFF = new THREE.Color(0x3a0806);
const ARROW_ON = new THREE.Color(0xffa020).multiplyScalar(1.4), ARROW_OFF = new THREE.Color(0x201608);
const POOL_ON = new THREE.Color(0xff2a10), POOL_OFF = new THREE.Color(0, 0, 0);

interface PostRun { p: Crossing; g: GateRun; base: THREE.Matrix4; nSeg: number; i0: number; n: number; right: [number, number] }

export class CrossingScene {
  readonly group = new THREE.Group();
  private posts: PostRun[] = [];
  private boxes: THREE.InstancedMesh;
  private lamps: THREE.InstancedMesh;
  private arrows: THREE.InstancedMesh;
  private pools: THREE.InstancedMesh;
  private poolMat: THREE.MeshBasicMaterial;
  private night = 0;
  private lastArm: number[] = [];
  private m = new THREE.Matrix4(); private t = new THREE.Matrix4(); private r = new THREE.Matrix4(); private s = new THREE.Matrix4();

  constructor(levels: LevelCrossing[], private sys: CrossingSystem) {
    let nBox = 0;
    for (const lc of levels) for (const p of lc.posts) {
      const th = Math.atan2(p.dx, p.dz), base = new THREE.Matrix4().makeRotationY(th).setPosition(p.x, p.y, p.z);
      const nSeg = Math.ceil(p.arm / SEG);
      this.posts.push({ p, g: sys.gates[lc.id], base, nSeg, i0: nBox, n: lc.posts.indexOf(p), right: [Math.cos(th), -Math.sin(th)] });
      nBox += 2 + nSeg + 4;    // 機械箱・おもり・縞・取り付け金具 4
    }
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.1 });
    this.boxes = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, Math.max(1, nBox));
    this.boxes.castShadow = true; this.boxes.frustumCulled = false;
    const np = this.posts.length;
    const lampGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.03, 14).rotateX(Math.PI / 2);
    this.lamps = new THREE.InstancedMesh(lampGeo, new THREE.MeshBasicMaterial({ toneMapped: false }), Math.max(1, np * 2));
    this.lamps.frustumCulled = false;
    const tri = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0.12, 0, 0), new THREE.Vector3(-0.08, 0.07, 0), new THREE.Vector3(-0.08, -0.07, 0)]);
    this.arrows = new THREE.InstancedMesh(tri, new THREE.MeshBasicMaterial({ toneMapped: false, side: THREE.DoubleSide }), Math.max(1, np * 2));
    this.arrows.frustumCulled = false;
    // 夜: 赤色灯が 路面と柱のまわりを赤く照らす (加算)
    const { c, ctx } = (() => { const c = document.createElement('canvas'); c.width = c.height = 64; return { c, ctx: c.getContext('2d')! }; })();
    const grd = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.45, 'rgba(255,255,255,.35)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grd; ctx.fillRect(0, 0, 64, 64);
    this.poolMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -16 });
    this.pools = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.poolMat, Math.max(1, np));
    this.pools.frustumCulled = false; this.pools.renderOrder = 2; this.pools.visible = false;
    this.group.add(this.boxes, this.lamps, this.arrows, this.pools);

    // 動かない所 (機械箱、ランプ・矢印・光の輪の位置)
    this.posts.forEach((q, k) => {
      const sd = q.p.armSide;
      this.put(this.boxes, q.i0, q, this.t.makeTranslation(sd * HINGE_X, 0.62, 0.22).multiply(this.s.makeScale(0.36, 1.0, 0.34)), BOX);
      // 取り付け金具: 柱と機械箱をつなぐ 2 本の腕、軸の受け (遮断かんが柱から浮いて見えないように)
      const j0 = q.i0 + 2 + q.nSeg;
      for (const [j, y] of [[0, 0.3], [1, 0.95]] as const) this.put(this.boxes, j0 + j, q, this.t.makeTranslation(sd * 0.17, y, 0.2).multiply(this.s.makeScale(0.4, 0.14, 0.3)), WEIGHT);
      this.put(this.boxes, j0 + 2, q, this.t.makeTranslation(sd * HINGE_X, HINGE_Y, HINGE_Z - 0.05).multiply(this.s.makeScale(0.26, 0.26, 0.22)), WEIGHT);
      this.put(this.boxes, j0 + 3, q, this.t.makeTranslation(0, 1.0, 0.2).multiply(this.s.makeScale(0.3, 0.3, 0.3)), WEIGHT);
      for (const j of [0, 1]) {
        this.put(this.lamps, k * 2 + j, q, this.t.makeTranslation(j ? 0.4 : -0.4, 2.6, 0.13), LAMP_OFF);
        this.put(this.arrows, k * 2 + j, q, this.t.makeTranslation(j ? 0.13 : -0.13, 2.18, 0.125).multiply(this.r.makeRotationZ(j ? 0 : Math.PI)), ARROW_OFF);
      }
      this.put(this.pools, k, q, this.t.makeTranslation(sd * 1.6, 0.08, 2.2).multiply(this.s.makeScale(7, 1, 7)), POOL_OFF);
      this.lastArm.push(-1);
    });
    this.update(0);
  }

  private put(mesh: THREE.InstancedMesh, i: number, q: PostRun, local: THREE.Matrix4, col: THREE.Color) {
    this.m.multiplyMatrices(q.base, local);
    mesh.setMatrixAt(i, this.m);
    mesh.setColorAt(i, col);
  }

  /** 夜の明るさ (0 = 昼、街灯の明るさ) */
  setNight(lamps: number) { this.night = Math.min(1, lamps / 5); this.pools.visible = lamps >= 0.5; this.poolMat.opacity = 0.75 * this.night; }

  /** now: 秒 (点滅の時計) */
  update(now: number) {
    let moved = false;
    this.posts.forEach((q, k) => {
      const g = q.g;
      // 遮断かん (角度が変わった時だけ置き直す)
      const brk = (g.broken >> q.n) & 1, key = g.arm + brk * 10;
      if (this.lastArm[k] !== key) {
        this.lastArm[k] = key; moved = true;
        // 折れた遮断かん: 根元の 1.5 m だけが 斜め下へ垂れる
        const a = brk ? Math.PI * 0.8 : CrossingSystem.armAngle(g), sd = q.p.armSide;
        const hinge = new THREE.Matrix4().makeTranslation(sd * HINGE_X, HINGE_Y, HINGE_Z).multiply(new THREE.Matrix4().makeRotationZ(-sd * a));
        // おもり (軸の反対側)
        this.put(this.boxes, q.i0 + 1, q, this.t.copy(hinge).multiply(this.s.makeTranslation(0, -0.38, 0)).multiply(this.r.makeScale(0.16, 0.4, 0.16)), WEIGHT);
        for (let j = 0; j < q.nSeg; j++) {
          const len = brk && j * SEG >= 1.5 ? 0.001 : Math.min(SEG, q.p.arm - j * SEG);
          // 先へ行くほど少し細く
          const th = 0.14 - 0.04 * (j / Math.max(1, q.nSeg));
          this.put(this.boxes, q.i0 + 2 + j, q, this.t.copy(hinge).multiply(this.s.makeTranslation(0, j * SEG + len / 2, 0)).multiply(this.r.makeScale(th, len, th * 0.8)), j % 2 ? BLK : YEL);
        }
      }
      // 赤色灯 (交互)、矢印 (列車の進む向き)、夜の光
      const on = [CrossingSystem.lamp(g, 0, now), CrossingSystem.lamp(g, 1, now)];
      for (const j of [0, 1]) this.lamps.setColorAt(k * 2 + j, on[j] ? LAMP_ON : LAMP_OFF);
      let rt = false, lt = false;
      if (g.alarm && g.from !== 0) {
        const rail = [g.lc.rx, g.lc.rz];
        for (const d of g.from === 2 ? [1, -1] : [g.from]) { const dot = (rail[0] * q.right[0] + rail[1] * q.right[1]) * d; if (dot > 0) rt = true; else lt = true; }
      }
      this.arrows.setColorAt(k * 2, lt ? ARROW_ON : ARROW_OFF);
      this.arrows.setColorAt(k * 2 + 1, rt ? ARROW_ON : ARROW_OFF);
      this.pools.setColorAt(k, on[0] || on[1] ? POOL_ON : POOL_OFF);
    });
    if (moved) { this.boxes.instanceMatrix.needsUpdate = true; if (this.boxes.instanceColor) this.boxes.instanceColor.needsUpdate = true; }
    for (const mesh of [this.lamps, this.arrows, this.pools]) if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }
}

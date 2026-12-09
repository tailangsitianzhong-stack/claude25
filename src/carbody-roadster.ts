/**
 * 外装 (初代の小さなオープン 2 シーター。マツダ ロードスター NA の雰囲気。クラシックレッド。エンブレム・ロゴ類は入れない)
 *
 * 寸法: 全長 3.97m / 全幅 1.675m / 全高 1.235m (幌を閉じたとき。幌は畳んでいる)、ホイールベース 2.265m、185/60R14
 * 車ローカル座標: x=右, y=上 (地面=0), z=後ろ (前方は -z)。原点は重心 (前軸 z=-1.13 / 後軸 z=+1.135)
 *
 * 作り方は carbody-lfa.ts と同じ (断面の数表のロフト + 開口 + デカール + 材質ごとの結合)。違うところ:
 * - **屋根がない**: キャビンのロフトは使わず、下半身の上面に 室内の開口を抜く (縁は 寄せてから三角形を間引く)。
 *   開口の内側に 黒い内壁と床、縁に ゴムの見切り。フロントガラスは 黒い枠 (ピラー・上枠) と ガラスの面を 別に作る
 * - 屋根がないので 外から室内が見える: 簡易版の ダッシュ・シート・ステアリング・運転手を 外装側に持つ (室内視点では隠す。
 *   室内視点の作り込みは cockpit 側)
 * - **リトラクタブルヘッドライト (目)**: ボンネット前の左右の角に ポッドの穴を抜き (中は暗い収納部)、
 *   蓋 (ボディ同色・閉じると面に揃う) と 灯体 (黒いハウジング + 丸いレンズ) が 一体で 起き上がる。`popup` で開閉
 * - 楕円の口 (バンパー下の開口)、角の橙色の灯火、横長の角の丸いテールランプ (橙 / 赤 / 白)、右に 1 本の排気管
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeCanvas, mulberry32 } from './textures';
import { type V2, v3, table, makeProfile, pointInPoly, roundPoly, nearestOnPoly, orient, polyPatch, polyWall, extrudeZY, rbox, roundRect, mat4, Batcher, type BodyLike, type PopupLights } from './body-kit';

export const AXLE_F = -1.13;
export const AXLE_R = 1.135;
const WHEEL_X_F = 0.705, WHEEL_X_R = 0.715;
const R_W = 0.289;                                   // タイヤの外半径 (185/60R14)
const ARCH_F = 0.318, ARCH_R = 0.322;                // ホイールアーチの半径
const Z_COWL = -0.40;     // ボンネット後端 = フロントガラス下端
const Z_FRONT = -1.96;
const Z_REAR = 2.01;
const NOSE_Z = -1.45;     // これより前は 断面を細かく (ライトの穴をきれいに抜く)
const FLOOR_Y = 0.2;      // 室内の床の高さ
/** 室内の視点 (cockpit 側も同じ値を使う): 右ハンドル */
export const EYE_RS = new THREE.Vector3(0.31, 1.05, 0.42);

//            z     床下  ロッカー 最大幅 その高さ 肩幅  肩高さ 上面中央
const LOWER = table([
  [-1.96, 0.22, 0.56, 0.64, 0.34, 0.58, 0.44, 0.48],
  [-1.94, 0.18, 0.66, 0.73, 0.36, 0.68, 0.50, 0.535],
  [-1.89, 0.155, 0.73, 0.79, 0.38, 0.75, 0.56, 0.585],
  [-1.80, 0.14, 0.765, 0.82, 0.40, 0.785, 0.605, 0.625],
  [-1.62, 0.13, 0.785, 0.834, 0.43, 0.80, 0.65, 0.66],
  [-1.40, 0.13, 0.79, 0.837, 0.45, 0.80, 0.685, 0.695],
  [-1.13, 0.13, 0.79, 0.8375, 0.46, 0.80, 0.72, 0.735],
  [-0.75, 0.13, 0.79, 0.835, 0.46, 0.797, 0.755, 0.775],
  [-0.40, 0.13, 0.785, 0.83, 0.46, 0.792, 0.78, 0.80],
  [0.00, 0.13, 0.78, 0.825, 0.46, 0.787, 0.795, 0.815],
  [0.60, 0.13, 0.785, 0.83, 0.47, 0.792, 0.815, 0.835],
  [1.135, 0.14, 0.79, 0.8375, 0.48, 0.80, 0.835, 0.855],
  [1.60, 0.15, 0.785, 0.83, 0.50, 0.795, 0.845, 0.865],
  [1.85, 0.19, 0.76, 0.81, 0.52, 0.775, 0.835, 0.855],
  [1.96, 0.25, 0.70, 0.76, 0.54, 0.72, 0.815, 0.835],
  [2.01, 0.30, 0.64, 0.71, 0.55, 0.67, 0.79, 0.81],
]);
// キャビンの断面は使わない (屋根がない)。makeProfile の都合で 形だけ渡す
const CABIN = table([[-1, 0.9, 0.6, 0.02], [1, 0.9, 0.6, 0.02]]);
const { lowerRing, topY, topPoint, sideDecal, surfaceLine } = makeProfile(LOWER, CABIN);

// ---------------------------------------------------------------- 開口 (x, z)
/** 室内の開口 (左右対称の全体): 前はフロントガラスの下端、後ろは シートの後ろ */
const COCKPIT = roundPoly([[-0.645, Z_COWL], [0.645, Z_COWL], [0.648, 0.0], [0.635, 0.52], [0.585, 0.69], [0.46, 0.745], [-0.46, 0.745], [-0.585, 0.69], [-0.635, 0.52], [-0.648, 0.0]], 0.03);
/** リトラクタブルライトの蓋 (右側。左は反転) */
const LID = roundPoly([[0.43, -1.775], [0.715, -1.765], [0.73, -1.53], [0.44, -1.525]], 0.035);
/** バンパー正面 (x,y) の開口: 横長の楕円の口 */
const MOUTH: V2[] = Array.from({ length: 36 }, (_, i): V2 => { const a = (i / 36) * Math.PI * 2; return [Math.cos(a) * 0.27, 0.325 + Math.sin(a) * 0.058]; });

const closed = (poly: V2[]) => [...poly, poly[0]];

export class RoadsterBody implements BodyLike {
  readonly cowlZ = Z_COWL;
  readonly group = new THREE.Group();
  readonly wheels = new THREE.Group();
  readonly popup: PopupLights;

  private wheelPivots: THREE.Group[] = [];
  private wheelSpins: { g: THREE.Group; r: number }[] = [];
  private spin = 0;
  private envMats: THREE.MeshStandardMaterial[] = [];
  private headLamp: THREE.MeshStandardMaterial;
  private tailLamp: THREE.MeshStandardMaterial;
  private frontParts: THREE.Mesh[] = [];
  /** 外から見える簡易版の室内 (室内視点では隠す) */
  private interior = new THREE.Group();
  /** 目 (左右のポッド): 閉じた姿勢と 開いた姿勢 */
  private pods: { unit: THREE.Group; q0: THREE.Quaternion; q1: THREE.Quaternion; p0: THREE.Vector3; p1: THREE.Vector3; amt: number; delay: number }[] = [];
  private podWant = false;
  private headOn = false;

  constructor() {
    const B = new Batcher();
    const BI = new Batcher();   // 簡易版の室内

    // ---------------- 材質 (クラシックレッド = 澄んだソリッドの赤) ----------------
    const paint = new THREE.MeshPhysicalMaterial({ color: 0xb4141a, metalness: 0.04, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.05 });
    const under = new THREE.MeshStandardMaterial({ color: 0x0d0e10, roughness: 0.9 });
    const black = new THREE.MeshStandardMaterial({ color: 0x08090a, roughness: 0.6 });
    const rubber = new THREE.MeshStandardMaterial({ color: 0x0b0b0c, roughness: 0.85 });
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x0c0d0f, roughness: 0.45 });
    const plastic = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.6 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x0b1216, roughness: 0.03, metalness: 0.2, transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xc9ced4, roughness: 0.12, metalness: 1 });
    const steel = new THREE.MeshStandardMaterial({ color: 0x8a8d92, roughness: 0.3, metalness: 0.95 });
    this.headLamp = new THREE.MeshStandardMaterial({ color: 0xbfc6cc, roughness: 0.25, metalness: 0.6, emissive: 0xfff1d6, emissiveIntensity: 0 });
    this.tailLamp = new THREE.MeshStandardMaterial({ color: 0x9c1410, roughness: 0.18, metalness: 0.1, emissive: 0xff1a0e, emissiveIntensity: 0.08 });
    const lens = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.02, metalness: 0, transparent: true, opacity: 0.18, depthWrite: false });
    const amber = new THREE.MeshStandardMaterial({ color: 0xd8780e, roughness: 0.2, emissive: 0x5a2600, emissiveIntensity: 0.3 });
    const reverse = new THREE.MeshStandardMaterial({ color: 0xe8e8e4, roughness: 0.2, emissive: 0x2a2a28, emissiveIntensity: 0.2 });
    const plate = new THREE.MeshStandardMaterial({ color: 0xd9d9d2, roughness: 0.5 });
    const cavity = new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.95, side: THREE.DoubleSide });
    const housing = new THREE.MeshStandardMaterial({ color: 0x0b0c0e, roughness: 0.5, metalness: 0.2 });
    // 室内 (黒のビニール・カーペット・布のシート)
    const vinyl = new THREE.MeshStandardMaterial({ color: 0x18191b, roughness: 0.7, side: THREE.DoubleSide });
    const carpet = new THREE.MeshStandardMaterial({ color: 0x111113, roughness: 1 });
    const seatMat = new THREE.MeshStandardMaterial({ color: 0x1e1f22, roughness: 0.9 });
    const jacket = new THREE.MeshStandardMaterial({ color: 0x4f5766, roughness: 0.85 });
    const skin = new THREE.MeshStandardMaterial({ color: 0xc89a7c, roughness: 0.7 });
    const hair = new THREE.MeshStandardMaterial({ color: 0x1c1712, roughness: 0.8 });
    const glove = new THREE.MeshStandardMaterial({ color: 0x3a2619, roughness: 0.5 });
    this.envMats.push(paint, glass, chrome, steel, this.headLamp, lens, this.tailLamp, frameMat);

    // ---------------- 下半身 (ロフト)。室内の開口と ライトの穴を抜く ----------------
    const cuts: { poly: V2[]; mirror: boolean }[] = [{ poly: COCKPIT, mirror: false }, { poly: LID, mirror: true }];
    const inCut = (x: number, z: number) => cuts.some((c) => pointInPoly(c.mirror ? Math.abs(x) : x, z, c.poly));
    {
      const stations: number[] = [];
      for (let z = Z_FRONT; z < Z_REAR - 1e-6; z += z < NOSE_Z || Math.abs(z - AXLE_F) < 0.45 || Math.abs(z - AXLE_R) < 0.45 || z > 1.8 ? 0.01 : 0.02) stations.push(z);
      stations.push(Z_REAR);
      if (!stations.some((q) => Math.abs(q - Z_COWL) < 1e-4)) stations.push(Z_COWL);
      stations.sort((a, b) => a - b);
      const rings = stations.map((z) => lowerRing(z, 1, 2));
      const W = rings[0].pts.length;
      const pos: number[] = [];
      rings.forEach((r, i) => r.pts.forEach(([x, y]) => pos.push(x, y, stations[i])));
      const vid = (i: number, j: number) => i * W + j;
      const segOf = (j: number) => { const s = rings[0].seg[j]; return s < 8 ? s : 15 - s; };
      // 開口の内側で 縁に近い頂点を 縁の上へ寄せる (間引いたあとの縁が ギザギザにならないように)
      for (let i = 0; i < stations.length; i++) {
        for (let j = 0; j < W; j++) {
          if (segOf(j) < 5) continue;
          const v = vid(i, j), x = pos[v * 3], z = pos[v * 3 + 2];
          for (const c of cuts) {
            const sx = c.mirror && x < 0 ? -1 : 1, lx = x * sx;
            if (!pointInPoly(lx, z, c.poly)) continue;
            const [nx, nz, d] = nearestOnPoly(lx, z, c.poly);
            if (d > 0.03) continue;
            const wx = nx * sx;
            pos[v * 3] = wx; pos[v * 3 + 2] = nz; pos[v * 3 + 1] = topY(nz, Math.abs(wx));
          }
        }
      }
      const paintIdx: number[] = [], underIdx: number[] = [];
      const used = new Uint8Array(stations.length * W);
      const inArch = (z: number, y: number) => Math.hypot(z - AXLE_F, y - R_W) < ARCH_F || Math.hypot(z - AXLE_R, y - R_W) < ARCH_R;
      for (let i = 0; i < stations.length - 1; i++) {
        for (let j = 0; j < W - 1; j++) {
          const s = segOf(j);
          const a = vid(i, j), b = vid(i, j + 1), c = vid(i + 1, j + 1), d = vid(i + 1, j);
          const zc = (stations[i] + stations[i + 1]) / 2;
          const yc = (pos[a * 3 + 1] + pos[b * 3 + 1] + pos[c * 3 + 1] + pos[d * 3 + 1]) / 4;
          if (s <= 5 && inArch(zc, yc)) continue;
          if (s >= 5) {
            const out = (p: number, q: number, r: number) => !inCut((pos[p * 3] + pos[q * 3] + pos[r * 3]) / 3, (pos[p * 3 + 2] + pos[q * 3 + 2] + pos[r * 3 + 2]) / 3);
            const s1 = [[a, b, c], [a, c, d]].filter(([p, q, r]) => out(p, q, r));
            const s2 = [[a, b, d], [b, c, d]].filter(([p, q, r]) => out(p, q, r));
            const keep = s2.length > s1.length ? s2 : s1;
            for (const t of keep) { paintIdx.push(...t); for (const v of t) used[v] = 1; }
            continue;
          }
          (s === 0 ? underIdx : paintIdx).push(a, b, c, a, c, d);
          used[a] = used[b] = used[c] = used[d] = 1;
        }
      }
      for (let v = 0; v < used.length; v++) {
        if (!used[v]) continue;
        const z = pos[v * 3 + 2], y = pos[v * 3 + 1], j = v % W;
        if (segOf(j) > 6) continue;
        for (const [az, ar] of [[AXLE_F, ARCH_F], [AXLE_R, ARCH_R]] as const) {
          const dz = z - az, dy = y - R_W, d = Math.hypot(dz, dy);
          if (d < ar && d > 1e-4) { pos[v * 3 + 2] = az + (dz / d) * ar; pos[v * 3 + 1] = R_W + (dy / d) * ar; }
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex([...paintIdx, ...underIdx]);
      g.addGroup(0, paintIdx.length, 0);
      g.addGroup(paintIdx.length, underIdx.length, 1);
      g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, [paint, under]);
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);

      // バンパー正面 (楕円の口を抜いた平面で閉じる)
      {
        const outline = lowerRing(Z_FRONT, 1, 2).pts.slice(0, -1);
        const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
        shape.holes.push(new THREE.Path(MOUTH.map(([x, y]) => new THREE.Vector2(x, y))));
        const cg = new THREE.ShapeGeometry(shape);
        orient(cg, v3(0, 0, -1));
        cg.translate(0, 0, Z_FRONT);
        B.add(cg, paint);
      }
      // テールパネル
      {
        const ring = lowerRing(Z_REAR, 1, 2).pts;
        const cy = ring.reduce((a, p) => a + p[1], 0) / ring.length;
        const cp: number[] = [];
        for (let j = 0; j < ring.length - 1; j++) { const p = ring[j], q = ring[j + 1]; cp.push(0, cy, Z_REAR, p[0], p[1], Z_REAR, q[0], q[1], Z_REAR); }
        const cg = new THREE.BufferGeometry();
        cg.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3));
        cg.computeVertexNormals();
        B.add(cg, paint);
      }
    }

    // ---------------- 室内の開口: 内壁・床・縁のゴム ----------------
    {
      const surf = (x: number, z: number, off = 0) => topPoint(Math.abs(x), z, off).p.setX(x);
      BI.add(polyWall(COCKPIT, (x, z) => surf(x, z, -0.002), (x, z) => v3(x * 0.985, FLOOR_Y, z)), vinyl);
      const fl = new THREE.ShapeGeometry(new THREE.Shape(COCKPIT.map(([x, z]) => new THREE.Vector2(x, -z))));
      fl.rotateX(-Math.PI / 2); fl.translate(0, FLOOR_Y, 0);
      BI.add(fl, carpet);
      // 縁のゴム (開口の縁を一周する細い管。前はフロントガラスの枠に隠れる)
      const n = COCKPIT.length, behind = (i: number) => COCKPIT[(i + n) % n][1] > Z_COWL + 0.02;
      let i0 = 0; while (!(behind(i0) && !behind(i0 - 1))) i0++;
      const run: V2[] = []; for (let k = 0; k < n && behind(i0 + k); k++) run.push(COCKPIT[(i0 + k) % n]);
      const edge = run.map(([x, z]) => surf(x, z, 0.004).add(v3(-Math.sign(x) * 0.006, 0, 0)));
      B.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(edge, false), 160, 0.011, 6, false), rubber);
    }

    // ---------------- フロントガラス (黒い枠 + ガラス) ----------------
    const ws = (u: number, v: number) => {
      const xb = u * 0.665, xt = u * 0.6;
      const base = topPoint(Math.abs(xb), Z_COWL + 0.004, 0.002).p.setX(xb);
      const top = v3(xt, 1.165 - 0.035 * u * u, -0.04 + 0.03 * u * u);
      const p = base.clone().lerp(top, v);
      // ガラスの前への ふくらみ (横方向)
      p.z -= 0.025 * (1 - u * u) * Math.sin(Math.PI * v) * 0.4 + 0.012 * (1 - u * u);
      return p;
    };
    {
      const NU = 24, NV = 8, pos: number[] = [], idx: number[] = [];
      for (let j = 0; j <= NV; j++) for (let i = 0; i <= NU; i++) { const p = ws(-0.96 + (1.92 * i) / NU, 0.03 + (0.92 * j) / NV); pos.push(p.x, p.y, p.z); }
      for (let j = 0; j < NV; j++) for (let i = 0; i < NU; i++) { const a = j * (NU + 1) + i; idx.push(a, a + 1, a + NU + 2, a, a + NU + 2, a + NU + 1); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx); g.computeVertexNormals();
      const gm = new THREE.Mesh(g, glass); gm.renderOrder = 6;
      this.group.add(gm);
      const tube = (pts: THREE.Vector3[], r: number, mat: THREE.Material) => B.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), pts.length * 3, r, 8, false), mat);
      const along = (f: (t: number) => THREE.Vector3, n = 16) => Array.from({ length: n + 1 }, (_, k) => f(k / n));
      tube(along((t) => ws(1, t)), 0.02, frameMat);                         // 右の A ピラー
      tube(along((t) => ws(-1, t)), 0.02, frameMat);                        // 左
      tube(along((t) => ws(-1 + 2 * t, 1), 24), 0.024, frameMat);           // 上枠
      tube(along((t) => ws(-1 + 2 * t, 0), 24), 0.012, frameMat);           // 下の見切り
      // 上枠の角の 丸いふくらみ (ピラーとつながる)
      for (const s of [-1, 1]) B.add(new THREE.SphereGeometry(0.026, 12, 8), frameMat, mat4(ws(s, 1).toArray() as [number, number, number]));
      // ルームミラー (上枠の中央から下がる)
      const top = ws(0, 1);
      B.add(new THREE.CylinderGeometry(0.008, 0.008, 0.06, 8), frameMat, mat4([top.x, top.y - 0.04, top.z + 0.02]));
      B.add(rbox(0.2, 0.055, 0.03, 0.012), frameMat, mat4([top.x, top.y - 0.085, top.z + 0.045], [0.1, 0, 0]));
      B.add(roundRect(0.18, 0.04, 0.01), new THREE.MeshStandardMaterial({ color: 0x5a6672, roughness: 0.05, metalness: 1 }), mat4([top.x, top.y - 0.085, top.z + 0.062], [0.1, 0, 0]));
      // ワイパー (2 本・寝ている)
      for (const x of [-0.05, 0.42]) B.add(new THREE.BoxGeometry(0.46, 0.008, 0.012), black, mat4([x - 0.15, topY(Z_COWL - 0.06, Math.abs(x)) + 0.012, Z_COWL - 0.06], [0, 0.12, 0]));
    }

    // ---------------- ホイールハウス ----------------
    for (const [az, ar, wx] of [[AXLE_F, ARCH_F, WHEEL_X_F], [AXLE_R, ARCH_R, WHEEL_X_R]] as const) {
      const wellMat = new THREE.MeshStandardMaterial({ color: 0x0a0a0b, roughness: 1, side: THREE.DoubleSide });
      const well = new THREE.CylinderGeometry(ar - 0.006, ar - 0.006, 0.36, 32, 1, true, -0.45, Math.PI + 0.9);
      well.rotateZ(Math.PI / 2);
      for (const s of [-1, 1]) {
        const m = new THREE.Mesh(well, wellMat);
        m.position.set(s * (0.83 - 0.18), R_W, az); m.receiveShadow = true;
        this.group.add(m);
        const disc = new THREE.Mesh(new THREE.CircleGeometry(ar - 0.006, 28, 0, Math.PI), wellMat);
        disc.rotation.y = s * Math.PI / 2;
        disc.position.set(s * (wx - 0.24), R_W, az);
        this.group.add(disc);
      }
    }
    // アーチの縁 (細いボディ同色の折り返し + 黒い影の線)
    for (const [az, ar] of [[AXLE_F, ARCH_F], [AXLE_R, ARCH_R]] as const) {
      const pts: V2[] = [];
      for (let k = 0; k <= 120; k++) {
        const a = Math.PI * (-0.08 + 1.16 * (k / 120));
        pts.push([az - Math.cos(a) * (ar + 0.004), R_W + Math.sin(a) * (ar + 0.004)]);
      }
      B.add(surfaceLine(pts, 'side', 0.012, 0.0016), black, undefined, true);
    }

    // ---------------- 見切り線 (ドア・ボンネット・トランク・バンパー) ----------------
    const SW = 0.0045, SO = 0.0012;
    const sideSeams: V2[][] = [
      [[-0.36, 0.79], [-0.37, 0.55], [-0.35, 0.25]],                   // ドア前端
      [[0.62, 0.81], [0.64, 0.55], [0.62, 0.25]],                      // ドア後端
      [[-0.35, 0.25], [0.62, 0.25]],                                   // ドア下端
      [[1.70, 0.62], [1.86, 0.60], [2.0, 0.6]],                        // リアバンパー上端
      [[-1.92, 0.52], [-1.72, 0.55]],                                  // フロントバンパー上端
    ];
    for (const s of sideSeams) B.add(surfaceLine(s, 'side', SW, SO), black, undefined, true);
    const topSeams: V2[][] = [
      [[0, -1.80], [0.30, -1.80], [0.40, -1.74]],                                     // ボンネット前端 (ライトの内側まで)
      [[0.42, -1.50], [0.58, -1.46], [0.66, -1.30], [0.70, -0.9], [0.70, -0.42]],      // ボンネット横 (ライトの後ろから カウルまで)
      [[0, 1.05], [0.58, 1.05], [0.64, 1.3], [0.64, 1.75], [0.56, 1.93], [0, 1.95]],  // トランクリッド
    ];
    for (const s of topSeams) B.add(surfaceLine(s, 'top', SW, SO), black, undefined, true);
    // ドアハンドル (ドアの上の後ろ寄り。小さな黒いレバー)
    B.add(sideDecal(0.42, 0.54, 0.72, 0.745, 0.003, 5, 2), black, undefined, true);
    // サイドマーカー (前 = 橙・後ろ = 赤)
    B.add(sideDecal(-1.72, -1.6, 0.5, 0.535, 0.0015, 4, 2), amber, undefined, true);
    B.add(sideDecal(1.62, 1.74, 0.55, 0.585, 0.0015, 4, 2), this.tailLamp, undefined, true);
    // 給油口 (右後ろのフェンダーの上)
    B.add(sideDecal(0.92, 1.05, 0.7, 0.79, 0.0012, 6, 4), black, undefined, false);
    B.add(sideDecal(0.928, 1.042, 0.708, 0.782, 0.0018, 6, 4), paint, undefined, false);

    // ---------------- フロント ----------------
    // 楕円の口: 奥の側壁と 横桟
    B.add(polyWall(MOUTH, (x, y) => v3(x, y, Z_FRONT + 0.001), (x, y) => v3(x * 0.96, y, Z_FRONT + 0.12)), cavity);
    {
      const back = new THREE.ShapeGeometry(new THREE.Shape(MOUTH.map(([x, y]) => new THREE.Vector2(x, y))));
      B.add(back.translate(0, 0, Z_FRONT + 0.12), plastic);
      B.add(new THREE.BoxGeometry(0.52, 0.01, 0.02), plastic, mat4([0, 0.325, Z_FRONT + 0.04]));
    }
    // 角の灯火 (橙・前から横へ回り込む) と 前のナンバー台座なし
    B.add(sideDecal(-1.95, -1.86, 0.38, 0.43, 0.0016, 5, 2), amber, undefined, true);
    B.add(roundRect(0.12, 0.05, 0.012), amber, mat4([0.49, 0.405, Z_FRONT - 0.004], [0, Math.PI, 0]), true);
    // 下のリップ (黒)
    B.add(rbox(1.0, 0.02, 0.08, 0.008), black, mat4([0, 0.225, Z_FRONT + 0.05]));

    // ---------------- ドアミラー (ドアの前の 三角の台座から) ----------------
    {
      const m = mat4([0.88, 0.885, -0.25], [0, -0.12, 0]);
      B.add(rbox(0.13, 0.075, 0.075, 0.028, 4), black, m, true);
      B.add(roundRect(0.11, 0.058, 0.022).translate(0, 0, 0.0385), new THREE.MeshStandardMaterial({ color: 0x5a6672, roughness: 0.05, metalness: 1 }), m, true);
      B.add(extrudeZY([[-0.33, 0.80], [-0.2, 0.80], [-0.27, 0.87]], 0.775, 0.8), black, undefined, true);
      B.add(new THREE.CylinderGeometry(0.01, 0.012, 0.09, 8).rotateZ(Math.PI / 2), black, mat4([0.83, 0.87, -0.25]), true);
    }

    // ---------------- 後ろ: 畳んだ幌のカバー・トランク・テールランプ・排気管 ----------------
    {
      const yd = topY(0.86, 0);
      B.add(rbox(1.12, 0.05, 0.19, 0.022, 3), vinyl, mat4([0, yd + 0.008, 0.85]));
    }
    const rear = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, dz = 0.002, both = false) => {
      B.add(geo, m, mat4([x, y, Z_REAR + dz]));
      if (both) B.add(geo.clone(), m, mat4([-x, y, Z_REAR + dz]));
    };
    // 横長の 角の丸いテールランプ: 外側の上 = 橙 (方向指示)、内側 = 白 (後退)、残り = 赤
    {
      const x0 = 0.43, y0 = 0.655;
      rear(roundRect(0.40, 0.135, 0.05), black, x0, y0, 0.002, true);
      rear(roundRect(0.38, 0.115, 0.045), this.tailLamp, x0, y0, 0.004, true);
      rear(roundRect(0.13, 0.05, 0.012), amber, x0 + 0.11, y0 + 0.025, 0.006, true);
      rear(roundRect(0.07, 0.05, 0.012), reverse, x0 - 0.13, y0 - 0.02, 0.006, true);
      for (const dy of [-0.02, 0.02]) rear(new THREE.PlaneGeometry(0.36, 0.003), black, x0, y0 + dy, 0.007, true);   // レンズの横筋
    }
    rear(roundRect(0.38, 0.2, 0.02), black, 0, 0.44, 0.002);          // ナンバーのくぼみ
    rear(roundRect(0.33, 0.165, 0.01), plate, 0, 0.44, 0.005);
    B.add(rbox(1.1, 0.06, 0.1, 0.02), black, mat4([0, 0.3, Z_REAR - 0.03]));   // 下のスカート
    // 排気管 (右に 1 本)
    B.add(new THREE.CylinderGeometry(0.034, 0.034, 0.18, 20, 1, true).rotateX(Math.PI / 2), chrome, mat4([0.46, 0.27, Z_REAR - 0.03]));
    B.add(new THREE.TorusGeometry(0.034, 0.004, 8, 20), steel, mat4([0.46, 0.27, Z_REAR + 0.06]));
    B.add(new THREE.CircleGeometry(0.031, 16), black, mat4([0.46, 0.27, Z_REAR + 0.01]));

    // ---------------- 外から見える簡易版の室内 ----------------
    {
      // ダッシュ (フロントガラスの下) と 計器のフード
      BI.add(extrudeZY([[Z_COWL + 0.01, 0.79], [-0.2, 0.85], [-0.12, 0.84], [-0.13, 0.62], [-0.3, 0.52], [Z_COWL + 0.01, 0.52]], -0.63, 0.63, 0.01), vinyl);
      BI.add(extrudeZY([[-0.24, 0.86], [-0.12, 0.885], [-0.08, 0.86], [-0.1, 0.8], [-0.24, 0.8]], EYE_RS.x - 0.17, EYE_RS.x + 0.17, 0.012), vinyl);
      // センターコンソールと シフトレバー
      BI.add(rbox(0.2, 0.18, 0.7, 0.04), vinyl, mat4([0, FLOOR_Y + 0.09, 0.05]));
      BI.add(new THREE.CylinderGeometry(0.008, 0.01, 0.16, 8), black, mat4([0, FLOOR_Y + 0.25, 0.1], [0.25, 0, 0]));
      BI.add(new THREE.SphereGeometry(0.025, 12, 8), black, mat4([0, FLOOR_Y + 0.33, 0.12]));
      // シート (左右): 座面・背もたれ・ヘッドレスト
      for (const s of [-1, 1]) {
        const x = s * EYE_RS.x;
        BI.add(rbox(0.46, 0.12, 0.48, 0.05, 3), seatMat, mat4([x, FLOOR_Y + 0.12, 0.36], [-0.1, 0, 0]));
        BI.add(rbox(0.46, 0.56, 0.12, 0.05, 3), seatMat, mat4([x, FLOOR_Y + 0.46, 0.63], [0.22, 0, 0]));
        BI.add(rbox(0.26, 0.17, 0.1, 0.04, 3), seatMat, mat4([x, FLOOR_Y + 0.8, 0.71], [0.15, 0, 0]));
      }
      // ステアリング (右) と コラム
      const wheelPos = v3(EYE_RS.x, 0.79, 0.04);
      BI.add(new THREE.TorusGeometry(0.18, 0.015, 8, 32), black, mat4(wheelPos.toArray() as [number, number, number], [0.5, 0, 0]));
      BI.add(new THREE.CylinderGeometry(0.035, 0.035, 0.2, 10).rotateX(Math.PI / 2 - 0.5), black, mat4([wheelPos.x, wheelPos.y + 0.04, wheelPos.z - 0.1]));
      BI.add(rbox(0.12, 0.06, 0.03, 0.01), black, mat4(wheelPos.toArray() as [number, number, number], [0.5, 0, 0]));
      BI.build(this.interior);
      // 運転手 (右の席): 胴・頭・髪・腕
      const drv = new THREE.Group();
      const part = (g: THREE.BufferGeometry, m: THREE.Material, p: THREE.Vector3, r: [number, number, number] = [0, 0, 0]) => { const o = new THREE.Mesh(g, m); o.position.copy(p); o.rotation.set(...r); o.castShadow = true; drv.add(o); return o; };
      part(rbox(0.38, 0.5, 0.21, 0.08, 3), jacket, v3(EYE_RS.x, 0.58, 0.52), [0.3, 0, 0]);
      part(new THREE.CylinderGeometry(0.05, 0.056, 0.12, 12), skin, v3(EYE_RS.x, 0.92, 0.5));
      part(new THREE.SphereGeometry(0.1, 20, 14).scale(0.82, 1.06, 1), skin, v3(EYE_RS.x, 1.06, 0.48));
      part(new THREE.SphereGeometry(0.104, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(0.84, 1.06, 1.04), hair, v3(EYE_RS.x, 1.068, 0.488), [-0.25, 0, 0]);
      const limb = (a: THREE.Vector3, b: THREE.Vector3, r: number, m: THREE.Material) => {
        const len = a.distanceTo(b);
        const o = part(new THREE.CylinderGeometry(r * 0.85, r, len, 10), m, a.clone().add(b).multiplyScalar(0.5));
        o.quaternion.setFromUnitVectors(v3(0, 1, 0), b.clone().sub(a).normalize());
      };
      for (const s of [-1, 1]) {
        const sh = v3(EYE_RS.x + s * 0.19, 0.8, 0.5), el = v3(EYE_RS.x + s * 0.21, 0.66, 0.3), hd = v3(EYE_RS.x + s * 0.16, 0.8, 0.06);
        limb(sh, el, 0.05, jacket); limb(el, hd, 0.042, jacket);
        part(new THREE.SphereGeometry(0.035, 10, 8), glove, hd);
      }
      this.interior.add(drv);
      this.group.add(this.interior);
    }

    // ---------------- リトラクタブルヘッドライト (目) ----------------
    {
      const cx = LID.reduce((a, p) => a + p[0], 0) / LID.length, cz = LID.reduce((a, p) => a + p[1], 0) / LID.length;
      // ポッドの穴の中 (暗い収納部): 側壁と底
      const DEPTH = 0.17;
      B.add(polyWall(LID, (x, z) => topPoint(x, z, -0.001).p, (x, z) => topPoint(x, z, 0).p.add(v3(0, -DEPTH, 0))), cavity, undefined, true);
      B.add(polyPatch(LID, (x, z) => topPoint(x, z, 0).p.add(v3(0, -DEPTH, 0)), v3(0, 1, 0)), cavity, undefined, true);
      B.add(surfaceLine(closed(LID), 'top', 0.005, 0.0012), black, undefined, true);
      // 蓋の座標系 (閉じた姿勢): 原点 = 蓋の中心の面、y = 面の法線、z = 面に沿って後ろ
      const c0 = topPoint(cx, cz, 0);
      const ny = c0.n.clone().normalize();
      const nz = v3(0, 0, 1).addScaledVector(ny, -ny.z).normalize();
      const nx = new THREE.Vector3().crossVectors(ny, nz).normalize();
      const q0 = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(nx, ny, nz));
      const p0 = c0.p.clone();
      const toLocal = new THREE.Matrix4().compose(p0, q0, v3(1, 1, 1)).invert();
      // 開いた姿勢: 蓋は ほぼ水平 (わずかに後ろ上がり)、レンズの下端が ボンネットより上に出る高さ
      const q1 = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.06, 0, 0));
      const p1 = p0.clone().add(v3(0, 0.155, -0.012));
      const unitGeo = new Batcher();
      // 蓋 (ボディ同色・面に沿う) と その厚み
      const lid = polyPatch(LID, (x, z) => topPoint(x, z, 0.0008).p, ny, 5).applyMatrix4(toLocal);
      const skirt = polyWall(LID, (x, z) => topPoint(x, z, 0.0008).p, (x, z) => topPoint(x, z, -0.014).p).applyMatrix4(toLocal);
      unitGeo.add(lid, paint); unitGeo.add(skirt, paint);
      // ハウジング (黒) と 丸いレンズ (前の面)
      const W = 0.28, H = 0.14, D = 0.228;
      unitGeo.add(rbox(W, H, D, 0.02), housing, mat4([0, -0.012 - H / 2, 0.004]));
      const lensC = v3(0, -0.012 - H / 2 + 0.004, 0.004 - D / 2 - 0.002);
      unitGeo.add(new THREE.CircleGeometry(0.064, 28).rotateY(Math.PI), this.headLamp, mat4(lensC.toArray() as [number, number, number]));
      unitGeo.add(new THREE.TorusGeometry(0.064, 0.006, 8, 28), chrome, mat4([lensC.x, lensC.y, lensC.z - 0.002]));
      unitGeo.add(new THREE.SphereGeometry(0.064, 24, 8, 0, Math.PI * 2, 0, Math.PI * 0.22).rotateX(-Math.PI / 2).scale(1, 1, 0.5), lens, mat4([lensC.x, lensC.y, lensC.z + 0.012]));
      for (const s of [1, -1]) {
        const side = new THREE.Group(); side.scale.x = s;
        const unit = new THREE.Group();
        const tmp = new THREE.Group();
        unitGeo.build(tmp, true);
        if (s === 1) { for (const m of [...tmp.children]) unit.add(m); }
        else for (const m of this.pods[0].unit.children) unit.add((m as THREE.Mesh).clone());
        unit.position.copy(p0); unit.quaternion.copy(q0);
        side.add(unit);
        this.group.add(side);
        this.pods.push({ unit, q0: q0.clone(), q1: q1.clone(), p0: p0.clone(), p1: p1.clone(), amt: 0, delay: 0 });
      }
    }

    B.build(this.group);
    for (const m of this.group.children) {
      if (!(m instanceof THREE.Mesh)) continue;
      m.geometry.computeBoundingBox();
      const bb = m.geometry.boundingBox!;
      if ((bb.max.z) < Z_FRONT + 0.25) this.frontParts.push(m);
    }

    // ---------------- ホイール ----------------
    for (const [az, wx, front] of [[AXLE_F, WHEEL_X_F, true], [AXLE_R, WHEEL_X_R, false]] as const) {
      const wheel = this.buildWheel(R_W, 0.0925);
      for (const s of [-1, 1]) {
        const pivot = new THREE.Group();
        pivot.position.set(s * wx, R_W, az);
        const side = new THREE.Group(); side.scale.x = s;
        const spin = new THREE.Group();
        for (const m of wheel.spinning) spin.add(m.clone());
        for (const m of wheel.fixed) side.add(m.clone());
        side.add(spin); pivot.add(side);
        this.wheels.add(pivot);
        if (front) this.wheelPivots.push(pivot);
        this.wheelSpins.push({ g: spin, r: R_W });
      }
    }

    // ---------------- 目の開閉 (外から操作する窓口) ----------------
    const self = this;
    this.popup = {
      get open() { return self.podWant; },
      get amount() { return Math.min(...self.pods.map((p) => p.amt)); },
      toggle() { this.set(!self.podWant); },
      set(open: boolean, instant = false) {
        if (open === self.podWant && !instant) return;
        self.podWant = open;
        // 左右は わずかに ずれて動く (右が先)
        self.pods.forEach((p, i) => { p.delay = i * 0.07; if (instant) { p.amt = open ? 1 : 0; p.delay = 0; } });
        self.placePods();
      },
    };
  }

  /** ホイール: 14 インチ、8 つ穴の シルバーのディスク */
  private buildWheel(R: number, hw: number) {
    const rim = 0.178;
    const tireTex = (() => {
      const { c, ctx } = makeCanvas(256, 32);
      const rnd = mulberry32(17);
      ctx.fillStyle = '#1b1b1c'; ctx.fillRect(0, 0, 256, 32);
      for (let i = 0; i < 64; i++) { ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(i * 4, 4 + (i % 2) * 6, 2, 10); }
      for (let i = 0; i < 400; i++) { ctx.fillStyle = `rgba(255,255,255,${rnd() * 0.04})`; ctx.fillRect(rnd() * 256, rnd() * 32, 2, 2); }
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1, 6);
      return t;
    })();
    const rubberM = new THREE.MeshStandardMaterial({ color: 0xffffff, map: tireTex, roughness: 0.92 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xb5bac0, roughness: 0.3, metalness: 0.85 });
    const rimInner = new THREE.MeshStandardMaterial({ color: 0x3a3c40, roughness: 0.5, metalness: 0.6, side: THREE.DoubleSide });
    const disc = new THREE.MeshStandardMaterial({ color: 0x5b5d60, roughness: 0.4, metalness: 0.85 });
    const caliper = new THREE.MeshStandardMaterial({ color: 0x2a2b2e, roughness: 0.5, metalness: 0.4 });
    this.envMats.push(rimMat, disc);

    // タイヤ: 扁平率 60 (厚いサイドウォール)
    const sw = R - rim;
    const prof: [number, number][] = [
      [rim - 0.004, -hw * 0.8], [rim + sw * 0.2, -hw * 0.97], [rim + sw * 0.55, -hw], [R - sw * 0.15, -hw * 0.94], [R - 0.006, -hw * 0.72], [R, -hw * 0.45],
      [R, hw * 0.45], [R - 0.006, hw * 0.72], [R - sw * 0.15, hw * 0.94], [rim + sw * 0.55, hw], [rim + sw * 0.2, hw * 0.97], [rim - 0.004, hw * 0.8],
    ];
    const tire = new THREE.LatheGeometry(prof.map(([r, h]) => new THREE.Vector2(r, h)), 48);
    tire.rotateZ(-Math.PI / 2);
    const spinning: THREE.Mesh[] = [];
    const add = (g: THREE.BufferGeometry, m: THREE.Material, list: THREE.Mesh[] = spinning) => {
      const mesh = new THREE.Mesh(g, m); mesh.castShadow = true; mesh.receiveShadow = true; list.push(mesh); return mesh;
    };
    add(tire, rubberM);
    const xo = hw * 0.75;
    // ディスク: 円に 8 つの 丸い四角の窓 (少し皿形)
    const shape = new THREE.Shape(); shape.absarc(0, 0, rim - 0.008, 0, Math.PI * 2, false);
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2, r0 = 0.07, r1 = 0.145, w = 0.21;
      const h = new THREE.Path();
      const pts: V2[] = [];
      for (let i = 0; i <= 6; i++) { const t = a - w + (2 * w * i) / 6; pts.push([Math.cos(t) * r1, Math.sin(t) * r1]); }
      for (let i = 0; i <= 6; i++) { const t = a + w * 0.8 - (1.6 * w * i) / 6; pts.push([Math.cos(t) * r0, Math.sin(t) * r0]); }
      const rp = roundPoly(pts, 0.012);
      rp.forEach(([x, y], i) => (i ? h.lineTo(x, y) : h.moveTo(x, y)));
      h.closePath();
      shape.holes.push(h);
    }
    const face = new THREE.ExtrudeGeometry(shape, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 1, curveSegments: 24 });
    face.rotateY(Math.PI / 2);
    {
      const p = face.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) { const r = Math.hypot(p.getY(i), p.getZ(i)); p.setX(i, p.getX(i) + xo - 0.03 + (r / rim) * 0.018); }
      face.computeVertexNormals();
    }
    const clean = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal') n.deleteAttribute(k); return n; };
    add(mergeGeometries([clean(face), clean(new THREE.TorusGeometry(rim - 0.006, 0.007, 8, 48).rotateY(Math.PI / 2).translate(xo - 0.008, 0, 0))])!, rimMat);
    add(new THREE.CylinderGeometry(0.05, 0.055, 0.02, 20).rotateZ(Math.PI / 2).translate(xo - 0.018, 0, 0), rimMat);   // センターキャップ
    add(new THREE.CylinderGeometry(rim - 0.01, rim - 0.01, hw * 1.4, 36, 1, true).rotateZ(Math.PI / 2), rimInner);
    add(new THREE.CylinderGeometry(0.12, 0.12, 0.02, 32).rotateZ(Math.PI / 2).translate(-0.02, 0, 0), disc);
    const fixed: THREE.Mesh[] = [];
    const cal = add(rbox(0.05, 0.11, 0.06, 0.015), caliper, fixed);
    cal.position.set(-0.012, 0.06, 0.1); cal.rotation.x = -0.5;
    return { spinning, fixed };
  }

  /** 目の姿勢を いまの開き具合に合わせる (途中は 少し持ち上げながら起こす) */
  private placePods() {
    for (const p of this.pods) {
      const t = p.amt * p.amt * (3 - 2 * p.amt);
      p.unit.quaternion.copy(p.q0).slerp(p.q1, t);
      p.unit.position.copy(p.p0).lerp(p.p1, t);
    }
  }

  setEnvMap(tex: THREE.Texture | null) {
    for (const m of this.envMats) { m.envMap = tex; m.envMapIntensity = m.transparent ? 1.4 : 1; m.needsUpdate = true; }
  }

  setCockpitView(v: boolean) {
    for (const m of this.frontParts) m.visible = !v;
    this.interior.visible = !v;
  }

  setLights(head: boolean, brake: number) {
    this.headOn = head;
    this.tailLamp.emissiveIntensity = 0.08 + (head ? 0.7 : 0) + brake * 2.2;
  }

  update(dt: number, vf: number, delta: number) {
    this.spin -= (vf / R_W) * dt;
    this.spin %= Math.PI * 2;
    for (const s of this.wheelSpins) s.g.rotation.x = this.spin;
    for (const p of this.wheelPivots) p.rotation.y = -delta;
    // 目: 約 0.55 秒で 開閉
    let moving = false;
    for (const p of this.pods) {
      if (p.delay > 0) { p.delay -= dt; moving = true; continue; }
      const want = this.podWant ? 1 : 0;
      if (p.amt !== want) { p.amt = want > p.amt ? Math.min(1, p.amt + dt / 0.55) : Math.max(0, p.amt - dt / 0.55); moving = true; }
    }
    if (moving) this.placePods();
    // ライトは 開ききってから 灯る (閉じている間は 消える)
    const lit = this.headOn ? THREE.MathUtils.smoothstep(this.popup.amount, 0.75, 1) : 0;
    this.headLamp.emissiveIntensity = 1.8 * lit;
  }
}

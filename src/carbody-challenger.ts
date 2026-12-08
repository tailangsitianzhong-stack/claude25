/**
 * 外装 (ダッジ チャレンジャー SRT ヘルキャット風の 2 ドア マッスルクーペ。黒。エンブレム・ロゴ類は入れない)
 *
 * 寸法: 全長 5.02m / 全幅 1.92m / 全高 1.45m、ホイールベース 2.946m、275/40R20 (前) ・305/35R20 (後)
 * 車ローカル座標: x=右, y=上 (地面=0), z=後ろ (前方は -z)。原点は重心 (前軸 z=-1.267 / 後軸 z=+1.679)
 *
 * 作り方は carbody-lfa.ts と同じ (断面の数表のロフト + 開口 + デカール + 材質ごとの結合)。違うところ:
 * - 長く平らなボンネット (ツインスクープ + 後ろ寄りのヒートエクストラクター)、箱形で背の高いキャビン、短く高いトランク
 * - 正面は切り立った面: 細い横長グリル + 大きな下段開口、左右に丸い 2 灯 (リング状のデイライト) のヘッドライト
 * - 横一直線のテールランプ、左右 2 本ずつの 4 本出しマフラー、ダックテール状の小さなリップスポイラー
 * - 艶のある黒 (クリアコートの深い黒)、20 インチの黒い 5 スプリットスポーク + 大径ブレーキ
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeCanvas, mulberry32 } from './textures';
import { type V2, v3, table, makeProfile, pointInPoly, roundPoly, orient, polyWall, extrudeZY, rbox, roundRect, mat4, Batcher, type BodyLike } from './body-kit';

export const AXLE_F = -1.267;
export const AXLE_R = 1.679;
const WHEEL_X_F = 0.80, WHEEL_X_R = 0.80;
const R_F = 0.363, R_R = 0.363;                 // タイヤの外半径
const ARCH_F = 0.395, ARCH_R = 0.395;            // ホイールアーチの半径
const Z_COWL = -0.72;     // ボンネット後端 = フロントガラス下端
const Z_DECK = 1.85;      // トランクリッド前端 = リアガラス下端
const Z_FRONT = -2.27;
const Z_REAR = 2.75;

//            z     床下  ロッカー 最大幅  その高さ 肩幅  肩高さ 上面中央
const LOWER = table([
  [-2.27, 0.20, 0.62, 0.78, 0.40, 0.74, 0.66, 0.70],
  [-2.24, 0.18, 0.70, 0.86, 0.42, 0.82, 0.74, 0.78],
  [-2.18, 0.16, 0.80, 0.915, 0.44, 0.88, 0.82, 0.86],
  [-2.08, 0.15, 0.87, 0.945, 0.46, 0.91, 0.88, 0.92],
  [-1.90, 0.14, 0.90, 0.955, 0.50, 0.925, 0.93, 0.96],
  [-1.60, 0.13, 0.91, 0.96, 0.54, 0.935, 0.98, 1.01],
  [-1.267, 0.13, 0.91, 0.96, 0.56, 0.94, 1.01, 1.04],
  [-0.72, 0.13, 0.905, 0.955, 0.58, 0.935, 1.05, 1.08],
  [-0.20, 0.13, 0.90, 0.95, 0.58, 0.93, 1.07, 1.09],
  [0.60, 0.13, 0.90, 0.95, 0.58, 0.93, 1.08, 1.10],
  [1.30, 0.13, 0.91, 0.96, 0.58, 0.945, 1.10, 1.12],
  [1.679, 0.13, 0.92, 0.965, 0.60, 0.95, 1.11, 1.13],
  [1.85, 0.13, 0.92, 0.965, 0.60, 0.95, 1.12, 1.14],
  [2.20, 0.15, 0.91, 0.955, 0.61, 0.94, 1.10, 1.13],
  [2.45, 0.20, 0.88, 0.94, 0.62, 0.925, 1.08, 1.11],
  [2.62, 0.28, 0.82, 0.90, 0.62, 0.88, 1.04, 1.07],
  [2.72, 0.33, 0.74, 0.85, 0.62, 0.82, 1.02, 1.04],
  [2.75, 0.34, 0.70, 0.82, 0.62, 0.80, 1.00, 1.02],
]);
//            z    ルーフ中央 ルーフ端の幅 端の下がり
const CABIN = table([
  [-0.72, 1.10, 0.84, 0.02],
  [-0.55, 1.20, 0.76, 0.03],
  [-0.40, 1.30, 0.71, 0.04],
  [-0.25, 1.385, 0.69, 0.05],
  [-0.10, 1.435, 0.68, 0.06],
  [0.10, 1.455, 0.68, 0.06],
  [0.60, 1.452, 0.68, 0.06],
  [0.95, 1.42, 0.69, 0.06],
  [1.20, 1.335, 0.72, 0.05],
  [1.45, 1.235, 0.77, 0.04],
  [1.70, 1.155, 0.84, 0.03],
  [1.85, 1.135, 0.88, 0.02],
]);
const { lowerRing, cabinRing, LOWER_COUNTS, topY, sidePoint, topPoint, sideDecal, topDecal, surfaceLine, seamCap } = makeProfile(LOWER, CABIN);

// ---------------------------------------------------------------- 開口 (輪郭は右側)
/** フロントバンパー正面 (x,y) の開口: 細い横長グリルと、大きな下段の開口 */
const GRILLE = roundPoly([[-0.33, 0.52], [0.33, 0.52], [0.355, 0.57], [0.33, 0.625], [-0.33, 0.625], [-0.355, 0.57]], 0.012);
const INTAKE = roundPoly([[-0.54, 0.29], [0.54, 0.29], [0.63, 0.34], [0.54, 0.41], [-0.54, 0.41], [-0.63, 0.34]], 0.014);
const BUMPER_HOLES = [GRILLE, INTAKE];
/** ボンネットのスクープ (x, z): 右側。前に向かって開く */
const SCOOP = roundPoly([[0.13, -2.00], [0.33, -2.00], [0.35, -1.45], [0.14, -1.45]], 0.02);
/** ヒートエクストラクターのスリット (x, z) */
const EXTRACT = roundPoly([[0.24, -1.20], [0.52, -1.20], [0.55, -0.98], [0.27, -0.98]], 0.012);

const closed = (poly: V2[]) => [...poly, poly[0]];

export class ChallengerBody implements BodyLike {
  readonly cowlZ = Z_COWL;
  readonly group = new THREE.Group();
  readonly wheels = new THREE.Group();

  private wheelPivots: THREE.Group[] = [];
  private wheelSpins: { g: THREE.Group; r: number }[] = [];
  private spin = 0;
  private envMats: THREE.MeshStandardMaterial[] = [];
  private headLamp: THREE.MeshStandardMaterial;
  private drl: THREE.MeshStandardMaterial;
  private tailLamp: THREE.MeshStandardMaterial;
  private frontParts: THREE.Mesh[] = [];
  private paint: THREE.MeshPhysicalMaterial;

  constructor() {
    const B = new Batcher();

    // ---------------- 材質 (艶のある黒。わずかな金属粉と青みで、真っ黒に潰れない) ----------------
    const paint = this.paint = new THREE.MeshPhysicalMaterial({ color: 0x08090b, metalness: 0.22, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.03, sheen: 0.22, sheenColor: new THREE.Color(0x2c2e33), sheenRoughness: 0.5, emissive: 0x0d0e12, emissiveIntensity: 0 });
    const under = new THREE.MeshStandardMaterial({ color: 0x0d0e10, roughness: 0.9 });
    const trim = new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.35, side: THREE.DoubleSide });
    const black = new THREE.MeshStandardMaterial({ color: 0x060709, roughness: 0.6 });
    const carbon = new THREE.MeshStandardMaterial({ color: 0x17181c, roughness: 0.35, metalness: 0.4 });
    const plastic = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.6 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x0b1216, roughness: 0.04, metalness: 0.2, transparent: true, opacity: 0.55, depthWrite: false });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xc9ced4, roughness: 0.12, metalness: 1 });
    const darkChrome = new THREE.MeshStandardMaterial({ color: 0x4a4e54, roughness: 0.25, metalness: 0.9 });
    const steel = new THREE.MeshStandardMaterial({ color: 0x8a8d92, roughness: 0.3, metalness: 0.95 });
    this.headLamp = new THREE.MeshStandardMaterial({ color: 0x8f98a2, roughness: 0.38, metalness: 0.55, emissive: 0xfff3dc, emissiveIntensity: 0 });
    this.drl = new THREE.MeshStandardMaterial({ color: 0xdfe6ee, roughness: 0.2, emissive: 0xdfeaff, emissiveIntensity: 0.9 });
    this.tailLamp = new THREE.MeshStandardMaterial({ color: 0x9c1410, roughness: 0.18, metalness: 0.1, emissive: 0xff1a0e, emissiveIntensity: 0.08 });
    const lens = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.02, metalness: 0, transparent: true, opacity: 0.16, depthWrite: false });
    const amber = new THREE.MeshStandardMaterial({ color: 0xd8780e, roughness: 0.2, emissive: 0x5a2600, emissiveIntensity: 0.3 });
    const plate = new THREE.MeshStandardMaterial({ color: 0xd9d9d2, roughness: 0.5 });
    this.envMats.push(paint, glass, chrome, darkChrome, steel, this.headLamp, this.drl, lens, this.tailLamp, carbon);

    // ---------------- 下半身 (ロフト) ----------------
    {
      const stations: number[] = [];
      for (let z = Z_FRONT; z < Z_REAR - 1e-6; z += z < -2.0 || z > 2.3 || Math.abs(z - AXLE_F) < 0.5 || Math.abs(z - AXLE_R) < 0.5 ? 0.01 : 0.02) stations.push(z);
      stations.push(Z_REAR);
      // カウルとデッキの位置に必ず断面を置く (継ぎ目をふさぐ帯と ぴったり合わせる)
      for (const zz of [Z_COWL, Z_DECK]) if (!stations.some((q) => Math.abs(q - zz) < 1e-4)) stations.push(zz);
      stations.sort((a, b) => a - b);
      const rings = stations.map((z) => lowerRing(z, 1, 2));
      const W = rings[0].pts.length;
      const pos: number[] = [];
      rings.forEach((r, i) => r.pts.forEach(([x, y]) => pos.push(x, y, stations[i])));
      const vid = (i: number, j: number) => i * W + j;
      const segOf = (j: number) => { const s = rings[0].seg[j]; return s < 8 ? s : 15 - s; };
      const paintIdx: number[] = [], underIdx: number[] = [];
      const used = new Uint8Array(stations.length * W);
      const inArch = (z: number, y: number) => Math.hypot(z - AXLE_F, y - R_F) < ARCH_F || Math.hypot(z - AXLE_R, y - R_R) < ARCH_R;
      for (let i = 0; i < stations.length - 1; i++) {
        for (let j = 0; j < W - 1; j++) {
          const s = segOf(j);
          const a = vid(i, j), b = vid(i, j + 1), c = vid(i + 1, j + 1), d = vid(i + 1, j);
          const zc = (stations[i] + stations[i + 1]) / 2;
          const yc = (pos[a * 3 + 1] + pos[b * 3 + 1] + pos[c * 3 + 1] + pos[d * 3 + 1]) / 4;
          if (s >= 6 && zc > Z_COWL && zc < Z_DECK) continue;
          if (s <= 5 && inArch(zc, yc)) continue;
          (s === 0 ? underIdx : paintIdx).push(a, b, c, a, c, d);
          used[a] = used[b] = used[c] = used[d] = 1;
        }
      }
      for (let v = 0; v < used.length; v++) {
        if (!used[v]) continue;
        const z = pos[v * 3 + 2], y = pos[v * 3 + 1], j = v % W;
        if (segOf(j) > 6) continue;
        for (const [az, ay, ar] of [[AXLE_F, R_F, ARCH_F], [AXLE_R, R_R, ARCH_R]] as const) {
          const dz = z - az, dy = y - ay, d = Math.hypot(dz, dy);
          if (d < ar && d > 1e-4) { pos[v * 3 + 2] = az + (dz / d) * ar; pos[v * 3 + 1] = ay + (dy / d) * ar; }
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

      // バンパー正面 (開口を抜いた平面で閉じる)
      {
        const outline = lowerRing(Z_FRONT, 1, 2).pts.slice(0, -1);
        const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
        for (const h of BUMPER_HOLES) shape.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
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

    // ---------------- キャビン (ガラス・ピラー・ルーフ) ----------------
    {
      const stations: number[] = [];
      for (let z = Z_COWL; z < Z_DECK - 1e-6; z += 0.015) stations.push(z);
      stations.push(Z_DECK);
      const rings = stations.map((z) => cabinRing(z));
      const W = rings[0].pts.length, rows = W - 1, halfRows = rows / 2;
      const pos: number[] = [];
      rings.forEach((r, i) => r.pts.forEach(([x, y]) => pos.push(x, y, stations[i])));
      const Z_WS = -0.06, Z_RW = 0.95;          // フロントガラス上端 / リアガラス上端
      const Z_SIDE0 = -0.46, Z_SIDE1 = 1.25;    // サイドガラスの前端・後端
      const Z_B = 0.46;                          // B ピラーの位置
      const idx = { paint: [] as number[], trim: [] as number[], glass: [] as number[] };
      for (let i = 0; i < stations.length - 1; i++) {
        const zc = (stations[i] + stations[i + 1]) / 2;
        for (let r = 0; r < rows; r++) {
          const rr = r < halfRows ? r : rows - 1 - r;
          let k: keyof typeof idx = 'paint';
          if (rr < 8) {
            if (rr === 0 || rr === 7) k = zc < Z_SIDE0 || zc > Z_SIDE1 ? 'paint' : 'trim';
            else if (zc < Z_SIDE0) k = 'paint';            // A ピラーはボディ同色
            else if (zc < Z_SIDE1) k = Math.abs(zc - Z_B) < 0.035 ? 'trim' : 'glass';
            else k = 'paint';
          } else if (rr === 8) k = 'paint';
          else if (zc < Z_COWL + 0.03) k = 'trim';
          else if (zc < Z_WS - 0.025) k = 'glass';
          else if (zc < Z_WS) k = 'trim';
          else if (zc < Z_RW) k = 'paint';
          else if (zc < Z_RW + 0.025) k = 'trim';
          else if (zc < Z_DECK - 0.03) k = 'glass';
          else k = 'trim';
          const a = i * W + r, b = a + 1, c = a + W + 1, d = a + W;
          idx[k].push(a, b, c, a, c, d);
        }
      }
      const all = new THREE.BufferGeometry();
      all.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      all.setIndex([...idx.paint, ...idx.trim, ...idx.glass]);
      all.computeVertexNormals();
      const opaque = new THREE.BufferGeometry();
      opaque.setAttribute('position', all.getAttribute('position'));
      opaque.setAttribute('normal', all.getAttribute('normal'));
      opaque.setIndex([...idx.paint, ...idx.trim]);
      opaque.addGroup(0, idx.paint.length, 0);
      opaque.addGroup(idx.paint.length, idx.trim.length, 1);
      const om = new THREE.Mesh(opaque, [paint, trim]);
      om.castShadow = om.receiveShadow = true;
      this.group.add(om);
      const inner = new THREE.BufferGeometry();
      inner.setAttribute('position', all.getAttribute('position'));
      inner.setAttribute('normal', all.getAttribute('normal'));
      inner.setIndex(idx.paint);
      const im = new THREE.Mesh(inner, new THREE.MeshStandardMaterial({ color: 0x232427, roughness: 0.95, side: THREE.BackSide, emissive: 0x232427, emissiveIntensity: 0.9 }));
      im.receiveShadow = true;
      this.group.add(im);
      const gg = new THREE.BufferGeometry();
      gg.setAttribute('position', all.getAttribute('position'));
      gg.setAttribute('normal', all.getAttribute('normal'));
      gg.setIndex(idx.glass);
      const gm = new THREE.Mesh(gg, glass);
      gm.renderOrder = 6;
      this.group.add(gm);
    }

    // ---------------- ホイールハウス ----------------
    for (const [az, ay, ar, wx] of [[AXLE_F, R_F, ARCH_F, WHEEL_X_F], [AXLE_R, R_R, ARCH_R, WHEEL_X_R]] as const) {
      const wellMat = new THREE.MeshStandardMaterial({ color: 0x0a0a0b, roughness: 1, side: THREE.DoubleSide });
      const well = new THREE.CylinderGeometry(ar - 0.006, ar - 0.006, 0.45, 32, 1, true, -0.45, Math.PI + 0.9);
      well.rotateZ(Math.PI / 2);
      for (const s of [-1, 1]) {
        const m = new THREE.Mesh(well, wellMat);
        m.position.set(s * (0.95 - 0.225), ay, az); m.receiveShadow = true;
        this.group.add(m);
        const disc = new THREE.Mesh(new THREE.CircleGeometry(ar - 0.006, 28, 0, Math.PI), wellMat);
        disc.rotation.y = s * Math.PI / 2;
        disc.position.set(s * (wx - 0.3), ay, az);
        this.group.add(disc);
      }
    }

    // ---------------- アーチの縁 (黒いリップ。面を抜いた縁のギザギザも隠す) ----------------
    for (const [az, ay, ar] of [[AXLE_F, R_F, ARCH_F], [AXLE_R, R_R, ARCH_R]] as const) {
      const pts: V2[] = [];
      for (let k = 0; k <= 120; k++) {
        const a = Math.PI * (-0.1 + 1.2 * (k / 120));        // 0 = 前の水平、π/2 = 真上、π = 後ろの水平
        pts.push([az - Math.cos(a) * (ar + 0.008), ay + Math.sin(a) * (ar + 0.008)]);
      }
      B.add(surfaceLine(pts, 'side', 0.045, 0.0016), black, undefined, true);
    }

    // ---------------- 見切り線 (ドア・ボンネット・トランク・バンパー) ----------------
    const SW = 0.0045, SO = 0.0012;
    const sideSeams: V2[][] = [
      [[-0.52, 1.04], [-0.50, 0.6], [-0.47, 0.24]],                    // ドア前端
      [[0.50, 1.05], [0.53, 0.6], [0.50, 0.24]],                       // ドア後端
      [[-0.47, 0.24], [0.50, 0.24]],                                   // ドア下端
      [[-0.55, 0.74], [2.15, 0.82]],                                   // ボディサイドの面の変わり目 (ショルダーライン下)
      [[-2.0, 0.68], [-1.72, 0.84]],                                   // フェンダー前の見切り
    ];
    for (const s of sideSeams) B.add(surfaceLine(s, 'side', SW, SO), black, undefined, true);
    const topSeams: V2[][] = [
      [[0.0, -2.2], [0.48, -2.2], [0.72, -2.08], [0.80, -1.85], [0.80, -0.76], [0, -0.76]],      // ボンネット
      [[0, 1.88], [0.80, 1.88], [0.86, 2.2], [0.80, 2.62]],                                       // トランクリッド
    ];
    for (const s of topSeams) B.add(surfaceLine(s, 'top', SW, SO), black, undefined, true);
    // ドアハンドル
    B.add(sideDecal(0.20, 0.40, 0.99, 1.012, 0.002, 5, 2), black, undefined, true);
    // 前のサイドマーカー
    B.add(sideDecal(-2.08, -2.0, 0.55, 0.58, 0.0015, 4, 2), amber, undefined, true);
    // フロントフェンダーの排気ダクト (ドアの前)
    {
      const poly: V2[] = [[-0.82, 0.64], [-0.64, 0.64], [-0.62, 0.80], [-0.80, 0.80]];
      B.add(sideDecal(-0.84, -0.60, 0.62, 0.82, 0.0018, 24, 20, (z, y) => pointInPoly(z, y, poly)), black, undefined, true);
      for (let k = 0; k < 3; k++) B.add(surfaceLine([[-0.80, 0.68 + k * 0.045], [-0.66, 0.68 + k * 0.045]], 'side', 0.008, 0.0028), carbon, undefined, true);
    }

    // ---------------- ボンネット: ツインスクープとヒートエクストラクター ----------------
    for (const sx of [1, -1]) {
      const sc = SCOOP.map(([x, z]): V2 => [x * sx, z]);
      const ex = EXTRACT.map(([x, z]): V2 => [x * sx, z]);
      const [xa, xb] = sx > 0 ? [0.1, 0.38] : [-0.38, -0.1];
      B.add(topDecal(xa, xb, -2.03, -1.42, 0.0016, 30, 40, (x, z) => pointInPoly(x, z, sc)), black);
      B.add(surfaceLine(closed(sc), 'top', 0.007, 0.0022), carbon);
      for (let k = 0; k < 4; k++) {
        const z = -2.0 + k * 0.1;
        B.add(surfaceLine([[sx * 0.15, z], [sx * 0.31, z]], 'top', 0.006, 0.0024), darkChrome);
      }
      const [ea, eb] = sx > 0 ? [0.22, 0.57] : [-0.57, -0.22];
      B.add(topDecal(ea, eb, -1.22, -0.96, 0.0016, 28, 24, (x, z) => pointInPoly(x, z, ex)), black);
      B.add(surfaceLine(closed(ex), 'top', 0.007, 0.0022), carbon);
      for (let k = 0; k < 4; k++) {
        const z = -1.16 + k * 0.058;
        B.add(surfaceLine([[sx * 0.29, z], [sx * 0.52, z]], 'top', 0.008, 0.0024), darkChrome);
      }
    }

    // ---------------- フロント ----------------
    const cavity = new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.95, side: THREE.DoubleSide });
    const housing = new THREE.MeshStandardMaterial({ color: 0x0b0d0f, roughness: 0.5, metalness: 0.2, side: THREE.DoubleSide });
    this.envMats.push(housing);
    // ヘッドライト (右側を作って左右反転): 黒い枠の中に丸い 2 灯。リング状のデイライト
    {
      const faceZ = Z_FRONT - 0.003;
      B.add(roundRect(0.36, 0.15, 0.035).rotateY(Math.PI).translate(0.53, 0.585, faceZ), housing, undefined, true);
      const lamp = (x: number, y: number, r: number) => {
        B.add(new THREE.CylinderGeometry(r + 0.008, r + 0.008, 0.034, 28, 1, true).rotateX(Math.PI / 2), housing, mat4([x, y, Z_FRONT - 0.017]), true);
        B.add(new THREE.TorusGeometry(r + 0.008, 0.0045, 8, 28), darkChrome, mat4([x, y, Z_FRONT - 0.034]), true);
        B.add(new THREE.CircleGeometry(r, 24).rotateY(Math.PI), this.headLamp, mat4([x, y, Z_FRONT - 0.014]), true);
        B.add(new THREE.CylinderGeometry(r * 0.52, r * 0.58, 0.014, 20).rotateX(Math.PI / 2), darkChrome, mat4([x, y, Z_FRONT - 0.02]), true);
        B.add(new THREE.SphereGeometry(r * 0.4, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(-Math.PI / 2), this.headLamp, mat4([x, y, Z_FRONT - 0.028]), true);
        B.add(new THREE.TorusGeometry(r * 0.86, 0.0048, 8, 32), this.drl, mat4([x, y, Z_FRONT - 0.024]), true);
        B.add(new THREE.CircleGeometry(r + 0.004, 24).rotateY(Math.PI), lens, mat4([x, y, Z_FRONT - 0.034]), true);
      };
      lamp(0.45, 0.585, 0.05);
      lamp(0.605, 0.585, 0.058);
    }

    // バンパーの開口: トンネル状の側壁と奥
    {
      for (const h of BUMPER_HOLES) {
        const depth = h === INTAKE ? 0.1 : 0.08;
        B.add(polyWall(h, (x, y) => v3(x, y, Z_FRONT + 0.001), (x, y) => v3(x, y, Z_FRONT + depth)), cavity);
        if (h === GRILLE) {
          const back = new THREE.ShapeGeometry(new THREE.Shape(h.map(([x, y]) => new THREE.Vector2(x, y))));
          B.add(back.translate(0, 0, Z_FRONT + depth), cavity);
        }
      }
      // 下段開口の奥: ラジエーターのコア (メッシュの模様) と 横の桟
      const { c, ctx } = makeCanvas(64, 64);
      ctx.fillStyle = '#26282b'; ctx.fillRect(0, 0, 64, 64);
      for (let x = 0; x < 64; x += 2) { ctx.fillStyle = x % 4 ? '#3a3d41' : '#16171a'; ctx.fillRect(x, 0, 1, 64); }
      for (let y = 0; y < 64; y += 8) { ctx.fillStyle = '#55595e'; ctx.fillRect(0, y, 64, 3); ctx.fillStyle = '#0e0f10'; ctx.fillRect(0, y + 3, 64, 1); }
      const tex = new THREE.CanvasTexture(c);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(9, 3); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      const coreMat = new THREE.MeshStandardMaterial({ map: tex, color: 0xb0b4b8, roughness: 0.5, metalness: 0.6 });
      this.envMats.push(coreMat);
      const core = new THREE.ShapeGeometry(new THREE.Shape(INTAKE.map(([x, y]) => new THREE.Vector2(x, y))));
      orient(core, v3(0, 0, -1));
      const cm = new THREE.Mesh(core.translate(0, 0, Z_FRONT + 0.1), coreMat);
      this.group.add(cm);
      for (const y of [0.32, 0.375]) B.add(new THREE.BoxGeometry(1.2, 0.008, 0.012), carbon, mat4([0, y, Z_FRONT + 0.03]));
      // 上段グリル: 細い横桟
      for (const y of [0.55, 0.595]) B.add(new THREE.BoxGeometry(0.68, 0.01, 0.012), darkChrome, mat4([0, y, Z_FRONT + 0.025]));
    }
    // フロントスプリッター (黒いリップ。左右に張り出す)
    {
      const s = new THREE.Shape();
      const N = 24, X = 0.70;
      for (let i = 0; i <= N; i++) {
        const x = -X + (2 * X * i) / N, k = (x / X) ** 4;
        const z = Z_FRONT - 0.05 + 0.04 * k;
        i ? s.lineTo(x, -z) : s.moveTo(x, -z);
      }
      s.lineTo(X, -(Z_FRONT + 0.08)); s.lineTo(-X, -(Z_FRONT + 0.08)); s.closePath();
      const g = new THREE.ExtrudeGeometry(s, { depth: 0.014, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 1, curveSegments: 4 });
      g.rotateX(-Math.PI / 2);
      B.add(g, carbon, mat4([0, 0.165, 0]));
    }

    // ---------------- ドアミラー ----------------
    {
      const housing2 = rbox(0.18, 0.1, 0.11, 0.03, 4);
      const m = mat4([0.99, 1.17, -0.62], [0, 0.12, 0]);
      B.add(housing2, paint, m, true);
      B.add(roundRect(0.16, 0.08, 0.025).translate(0, 0, 0.0555), new THREE.MeshStandardMaterial({ color: 0x5a6672, roughness: 0.05, metalness: 1 }), m, true);
      B.add(rbox(0.13, 0.03, 0.06, 0.012), carbon, mat4([0.88, 1.115, -0.60], [0, 0.1, -0.2]), true);
    }

    // ---------------- リア ----------------
    const rear = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, dz = 0.002, both = false) => {
      B.add(geo, m, mat4([x, y, Z_REAR + dz]));
      if (both) B.add(geo.clone(), m, mat4([-x, y, Z_REAR + dz]));
    };
    // 横一直線のテールランプ (黒い枠 + 赤いレンズ + 中央の細い線)
    rear(roundRect(1.46, 0.1, 0.035), black, 0, 0.885);
    rear(roundRect(1.4, 0.07, 0.028), this.tailLamp, 0, 0.885, 0.004);
    rear(roundRect(1.28, 0.014, 0.006), black, 0, 0.885, 0.006);
    rear(roundRect(0.46, 0.12, 0.02), black, 0, 0.66);
    rear(roundRect(0.36, 0.09, 0.01), plate, 0, 0.66, 0.005);
    // 下のバランス (黒いパネル) + ディフューザーのフィン
    B.add(rbox(1.42, 0.2, 0.1, 0.012), carbon, mat4([0, 0.44, Z_REAR - 0.04]));
    for (const x of [-0.18, -0.06, 0.06, 0.18]) B.add(new THREE.BoxGeometry(0.008, 0.1, 0.2), black, mat4([x, 0.36, Z_REAR - 0.07]));
    // 排気管: 左右に 2 本ずつ (計 4 本)
    for (const x of [-0.6, -0.42, 0.42, 0.6]) {
      const y = 0.43;
      B.add(new THREE.CylinderGeometry(0.047, 0.047, 0.17, 24, 1, true).rotateX(Math.PI / 2), chrome, mat4([x, y, Z_REAR + 0.02]));
      B.add(new THREE.TorusGeometry(0.047, 0.006, 8, 24), steel, mat4([x, y, Z_REAR + 0.105]));
      B.add(new THREE.CylinderGeometry(0.042, 0.042, 0.18, 24, 1, true).rotateX(Math.PI / 2), black, mat4([x, y, Z_REAR + 0.015]), false);
      B.add(new THREE.CircleGeometry(0.043, 18), black, mat4([x, y, Z_REAR + 0.05]));
    }
    // リップスポイラー (トランクリッドの後端。ダックテール状)
    {
      const foil: V2[] = [[0, -0.01], [0.015, 0.03], [0.07, 0.048], [0.125, 0.048], [0.16, 0.03], [0.175, -0.05], [0.0, -0.05]];
      const lip = new THREE.Mesh(extrudeZY(foil, -0.70, 0.70, 0.004), paint);
      lip.castShadow = true;
      lip.position.set(0, topY(2.5, 0) - 0.004, 2.48);
      this.group.add(lip);
    }

    // カウル (ボンネット後端) とデッキ (トランク前端) の継ぎ目: 下半身の上面とキャビンの間の隙間をふさぐ
    B.add(seamCap(Z_COWL), paint);
    B.add(seamCap(Z_DECK), paint);
    B.build(this.group);
    for (const m of this.group.children) {
      if (!(m instanceof THREE.Mesh)) continue;
      m.geometry.computeBoundingBox();
      const bb = m.geometry.boundingBox!;
      if ((bb.min.z + bb.max.z) / 2 < Z_FRONT + 0.4) this.frontParts.push(m);
    }

    // ---------------- ホイール ----------------
    for (const [az, R, wx, hw, front] of [[AXLE_F, R_F, WHEEL_X_F, 0.1375, true], [AXLE_R, R_R, WHEEL_X_R, 0.1525, false]] as const) {
      const wheel = this.buildWheel(R, hw);
      for (const s of [-1, 1]) {
        const pivot = new THREE.Group();
        pivot.position.set(s * wx, R, az);
        const side = new THREE.Group(); side.scale.x = s;
        const spin = new THREE.Group();
        for (const m of wheel.spinning) spin.add(m.clone());
        for (const m of wheel.fixed) side.add(m.clone());
        side.add(spin); pivot.add(side);
        this.wheels.add(pivot);
        if (front) this.wheelPivots.push(pivot);
        this.wheelSpins.push({ g: spin, r: R });
      }
    }
  }

  /** ホイール: R = タイヤ外半径、hw = タイヤ幅の半分 (x が車軸方向) */
  private buildWheel(R: number, hw: number) {
    const rim = 0.254;       // リム半径: 前後とも 20 インチ
    const tireTex = (() => {
      const { c, ctx } = makeCanvas(256, 32);
      const rnd = mulberry32(13);
      ctx.fillStyle = '#1b1b1c'; ctx.fillRect(0, 0, 256, 32);
      for (let i = 0; i < 64; i++) { ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(i * 4, 4 + (i % 2) * 6, 2, 10); }
      for (let i = 0; i < 400; i++) { ctx.fillStyle = `rgba(255,255,255,${rnd() * 0.04})`; ctx.fillRect(rnd() * 256, rnd() * 32, 2, 2); }
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1, 6);
      return t;
    })();
    const rubber = new THREE.MeshStandardMaterial({ color: 0xffffff, map: tireTex, roughness: 0.92 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0x2a2d31, roughness: 0.34, metalness: 0.85 });        // 黒みがかったグラファイト
    const rimLip = new THREE.MeshStandardMaterial({ color: 0x8e9298, roughness: 0.25, metalness: 1 });           // 削り出しのリップ
    const rimInner = new THREE.MeshStandardMaterial({ color: 0x2c2e32, roughness: 0.5, metalness: 0.6, side: THREE.DoubleSide });
    const disc = new THREE.MeshStandardMaterial({ color: 0x5b5d60, roughness: 0.4, metalness: 0.85 });
    const caliper = new THREE.MeshStandardMaterial({ color: 0xb8231c, roughness: 0.35, metalness: 0.2 });
    this.envMats.push(rimMat, rimLip, disc);

    // タイヤ: 断面を回転体に (x 方向が車軸)
    const sw = R - rim;                                          // サイドウォールの高さ
    const prof: [number, number][] = [
      [rim - 0.004, -hw * 0.78], [rim + sw * 0.25, -hw * 0.95], [rim + sw * 0.6, -hw], [R - sw * 0.12, -hw * 0.93], [R - 0.004, -hw * 0.72], [R, -hw * 0.45],
      [R, hw * 0.45], [R - 0.004, hw * 0.72], [R - sw * 0.12, hw * 0.93], [rim + sw * 0.6, hw], [rim + sw * 0.25, hw * 0.95], [rim - 0.004, hw * 0.78],
    ];
    const tire = new THREE.LatheGeometry(prof.map(([r, h]) => new THREE.Vector2(r, h)), 56);
    tire.rotateZ(-Math.PI / 2);
    const spinning: THREE.Mesh[] = [];
    const add = (g: THREE.BufferGeometry, m: THREE.Material, list: THREE.Mesh[] = spinning) => {
      const mesh = new THREE.Mesh(g, m); mesh.castShadow = true; mesh.receiveShadow = true; list.push(mesh); return mesh;
    };
    add(tire, rubber);
    const xo = hw * 0.78;                                        // リムの外側の面
    // ホイール: 5 スプリット (細いスポークを 2 本ずつ 5 組) + リップ
    const parts: THREE.BufferGeometry[] = [];
    const lip: THREE.BufferGeometry[] = [];
    lip.push(new THREE.TorusGeometry(rim - 0.006, 0.0085, 8, 56).rotateY(Math.PI / 2).translate(xo, 0, 0));
    parts.push(new THREE.CylinderGeometry(rim - 0.012, rim - 0.012, 0.014, 56, 1, true).rotateZ(Math.PI / 2).translate(xo - 0.02, 0, 0));
    const r0 = 0.07, r1 = rim - 0.015;
    const spokeShape = new THREE.Shape();
    spokeShape.moveTo(-0.0085, r0); spokeShape.lineTo(0.0085, r0); spokeShape.lineTo(0.0115, r1); spokeShape.lineTo(-0.0115, r1); spokeShape.closePath();
    const spoke = new THREE.ExtrudeGeometry(spokeShape, { depth: 0.018, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 2, curveSegments: 2 });
    spoke.rotateY(Math.PI / 2);
    {
      const p = spoke.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) + xo - 0.045 + ((p.getY(i) - r0) / (r1 - r0)) * 0.03);
    }
    for (let k = 0; k < 5; k++) for (const d of [-0.115, 0.115]) parts.push(spoke.clone().rotateX((k * Math.PI * 2) / 5 + d));
    parts.push(new THREE.CylinderGeometry(0.074, 0.078, 0.03, 24).rotateZ(Math.PI / 2).translate(xo - 0.035, 0, 0));    // ハブ
    parts.push(new THREE.CylinderGeometry(0.032, 0.032, 0.012, 20).rotateZ(Math.PI / 2).translate(xo - 0.016, 0, 0));
    const clean = (list: THREE.BufferGeometry[]) => mergeGeometries(list.map((g) => { const n = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal') n.deleteAttribute(k); return n; }))!;
    add(clean(parts), rimMat);
    add(clean(lip), rimLip);
    add(new THREE.CylinderGeometry(rim - 0.01, rim - 0.01, hw * 1.4, 40, 1, true).rotateZ(Math.PI / 2), rimInner);
    // ブレーキ: 大径のディスクと 6 ポットのキャリパー (赤)
    add(new THREE.CylinderGeometry(rim - 0.035, rim - 0.035, 0.034, 40).rotateZ(Math.PI / 2).translate(-0.02, 0, 0), disc);
    const fixed: THREE.Mesh[] = [];
    const cal = add(rbox(0.08, 0.19, 0.1, 0.02), caliper, fixed);
    cal.position.set(-0.012, 0.095, 0.15); cal.rotation.x = -0.5;
    return { spinning, fixed };
  }

  setEnvMap(tex: THREE.Texture | null) {
    for (const m of this.envMats) { m.envMap = tex; m.envMapIntensity = m.transparent ? 1.4 : 1; m.needsUpdate = true; }
  }

  setCockpitView(v: boolean) { for (const m of this.frontParts) m.visible = !v; }

  setLights(head: boolean, brake: number) {
    this.paint.emissiveIntensity = head ? 1 : 0;      // 夜は 周りが暗く 黒い車体が背景に消えるので わずかに持ち上げる
    this.headLamp.emissiveIntensity = head ? 1.6 : 0;
    this.drl.emissiveIntensity = head ? 1.6 : 0.9;
    this.tailLamp.emissiveIntensity = 0.08 + (head ? 0.7 : 0) + brake * 2.2;
  }

  /** ホイールの回転と操舵 */
  update(dt: number, vf: number, delta: number) {
    this.spin -= (vf / R_R) * dt;
    this.spin %= Math.PI * 2;
    for (const s of this.wheelSpins) s.g.rotation.x = this.spin * (R_R / s.r);
    for (const p of this.wheelPivots) p.rotation.y = -delta;
  }
}

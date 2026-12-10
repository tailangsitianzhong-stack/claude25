/**
 * 外装 (ミッドシップのV12スーパーカー。ランボルギーニ アヴェンタドール LP700-4 の雰囲気。エンブレム・ロゴ類は入れない)
 *
 * 寸法: 全長 4.78m / 全幅 2.03m / 全高 1.136m、ホイールベース 2.70m、前 255/35R19・後 355/25R20
 * 車ローカル座標: x=右, y=上 (地面=0), z=後ろ (前方は -z)。原点は重心 (前軸 z=-1.54 / 後軸 z=+1.16)
 *
 * 作り方は carbody.ts (R33) と同じ: 断面の数表を滑らかにつないだロフト面 (下半身・キャビン) + 面を抜いた開口 +
 * 表面に沿わせたデカール + 材質ごとの結合。違うところ:
 * - くさび形で、ノーズが低く、フロントガラスが寝ている。ルーフの頂点は 前軸の少し後ろ (キャビンフォワード)
 * - サイドの大きなエアインテーク (ドアの後ろ)、六角形のライト・排気管、エンジンカバーのベント、車速で立ち上がるリアウイング
 * - 前後でタイヤの大きさ (半径・幅) が違う
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeCanvas, mulberry32 } from './textures';
import { type V2, v3, table, makeProfile, pointInPoly, roundPoly, nearestOnPoly, orient, polyPatch, polyWall, extrudeZY, rbox, roundRect, mat4, Batcher, type BodyLike } from './body-kit';

export const AXLE_F = -1.54;
export const AXLE_R = 1.16;
const WHEEL_X_F = 0.86, WHEEL_X_R = 0.845;
const R_F = 0.33, R_R = 0.343;                 // タイヤの外半径
const ARCH_F = 0.372, ARCH_R = 0.388;            // ホイールアーチの半径
const Z_COWL = -1.12;     // ボンネット後端 = フロントガラス下端
const Z_DECK = 1.45;      // エンジンカバー前端 = リアガラス下端
const Z_FRONT = -2.51;
const Z_REAR = 2.27;
const NOSE_Z = -2.12;     // これより前の上面を細かい格子にして開口を抜く

//            z     床下  ロッカー 最大幅 その高さ 肩幅  肩高さ 上面中央
const LOWER = table([
  [-2.51, 0.13, 0.60, 0.70, 0.30, 0.66, 0.40, 0.46],
  [-2.47, 0.11, 0.74, 0.82, 0.32, 0.78, 0.44, 0.50],
  [-2.40, 0.10, 0.85, 0.92, 0.34, 0.88, 0.48, 0.53],
  [-2.25, 0.10, 0.90, 0.96, 0.36, 0.93, 0.62, 0.60],
  [-2.00, 0.10, 0.92, 0.985, 0.38, 0.955, 0.73, 0.725],
  [-1.54, 0.10, 0.93, 1.00, 0.40, 0.97, 0.86, 0.815],
  [-1.12, 0.10, 0.93, 1.00, 0.42, 0.96, 0.86, 0.835],
  [-0.60, 0.10, 0.90, 0.995, 0.44, 0.95, 0.82, 0.83],
  [0.00, 0.10, 0.89, 0.99, 0.46, 0.95, 0.84, 0.85],
  [0.70, 0.11, 0.90, 1.00, 0.48, 0.96, 0.86, 0.88],
  [1.16, 0.12, 0.92, 1.025, 0.50, 0.99, 0.90, 0.94],
  [1.50, 0.13, 0.92, 1.03, 0.52, 1.00, 0.92, 0.96],
  [1.90, 0.15, 0.90, 1.02, 0.54, 0.99, 0.90, 0.92],
  [2.15, 0.20, 0.84, 0.97, 0.54, 0.94, 0.86, 0.86],
  [2.27, 0.30, 0.70, 0.85, 0.55, 0.80, 0.80, 0.80],
]);
//            z    ルーフ中央 ルーフ端の幅 端の下がり
const CABIN = table([
  [-1.12, 0.82, 0.80, 0.02],
  [-0.75, 0.97, 0.66, 0.03],
  [-0.40, 1.075, 0.58, 0.04],
  [-0.05, 1.13, 0.54, 0.04],
  [0.40, 1.125, 0.54, 0.04],
  [0.85, 1.095, 0.55, 0.04],
  [1.20, 1.04, 0.60, 0.03],
  [1.45, 0.97, 0.70, 0.02],
]);
const { lowerRing, cabinRing, LOWER_COUNTS, sideX, topY, sidePoint, topPoint, sideDecal, topDecal, surfaceLine, seamCap } = makeProfile(LOWER, CABIN);

// ---------------------------------------------------------------- 開口 (輪郭は右側)
/** ヘッドライト: 細くとがった楔形。内側が前に出て、フェンダーの先へ向かって後ろへ流れる */
const HL_OUT = roundPoly([[0.34, -2.46], [0.58, -2.40], [0.76, -2.30], [0.80, -2.20], [0.70, -2.205], [0.52, -2.30], [0.34, -2.40]], 0.012);
/** フロントバンパー正面 (x,y) の開口: 中央の六角形の大開口と、左右の三角形のダクト */
const INTAKE = roundPoly([[-0.40, 0.165], [0.40, 0.165], [0.52, 0.255], [0.40, 0.345], [-0.40, 0.345], [-0.52, 0.255]], 0.02);
const DUCT_R = roundPoly([[0.575, 0.2], [0.645, 0.205], [0.672, 0.25], [0.65, 0.292], [0.575, 0.275]], 0.01);
const DUCT_L = DUCT_R.map(([x, y]): V2 => [-x, y]).reverse();
const BUMPER_HOLES = [INTAKE, DUCT_R, DUCT_L];

const closed = (poly: V2[]) => [...poly, poly[0]];

export class AventadorBody implements BodyLike {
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
  private wing = new THREE.Group();
  private wingUp = 0;

  constructor() {
    const B = new Batcher();

    // ---------------- 材質 (緑 = ヴェルデ・マンティス風のメタリック) ----------------
    const paint = new THREE.MeshPhysicalMaterial({ color: 0x5cba22, metalness: 0.45, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.05 });
    const under = new THREE.MeshStandardMaterial({ color: 0x0d0e10, roughness: 0.9 });
    const trim = new THREE.MeshStandardMaterial({ color: 0x08090a, roughness: 0.4, side: THREE.DoubleSide });
    const black = new THREE.MeshStandardMaterial({ color: 0x07080a, roughness: 0.65 });
    const carbon = new THREE.MeshStandardMaterial({ color: 0x15161a, roughness: 0.35, metalness: 0.4 });
    const plastic = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.6 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x0b1216, roughness: 0.04, metalness: 0.2, transparent: true, opacity: 0.55, depthWrite: false });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xc9ced4, roughness: 0.12, metalness: 1 });
    const darkChrome = new THREE.MeshStandardMaterial({ color: 0x4a4e54, roughness: 0.25, metalness: 0.9 });
    const steel = new THREE.MeshStandardMaterial({ color: 0x8a8d92, roughness: 0.3, metalness: 0.95 });
    this.headLamp = new THREE.MeshStandardMaterial({ color: 0xc4ccd4, roughness: 0.16, metalness: 0.95, emissive: 0xfff3dc, emissiveIntensity: 0 });
    this.drl = new THREE.MeshStandardMaterial({ color: 0xdfe6ee, roughness: 0.2, emissive: 0xdfeaff, emissiveIntensity: 0.9 });
    this.tailLamp = new THREE.MeshStandardMaterial({ color: 0x9c1410, roughness: 0.18, metalness: 0.1, emissive: 0xff1a0e, emissiveIntensity: 0.08 });
    const lens = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.02, metalness: 0, transparent: true, opacity: 0.16, depthWrite: false });
    const amber = new THREE.MeshStandardMaterial({ color: 0xd8780e, roughness: 0.2, emissive: 0x5a2600, emissiveIntensity: 0.3 });
    const plate = new THREE.MeshStandardMaterial({ color: 0xd9d9d2, roughness: 0.5 });
    this.envMats.push(paint, glass, chrome, darkChrome, steel, this.headLamp, this.drl, lens, this.tailLamp, carbon);

    // ---------------- 下半身 (ロフト) ----------------
    {
      const stations: number[] = [];
      for (let z = Z_FRONT; z < Z_REAR - 1e-6; z += z < NOSE_Z || Math.abs(z - AXLE_F) < 0.5 || Math.abs(z - AXLE_R) < 0.5 ? 0.01 : 0.02) stations.push(z);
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
      const cuts = [HL_OUT];
      const inCut = (x: number, z: number) => cuts.some((c) => pointInPoly(Math.abs(x), z, c));
      for (let i = 0; stations[i] < NOSE_Z; i++) {
        for (let j = 0; j < W; j++) {
          if (segOf(j) < 5) continue;
          const v = vid(i, j), x = pos[v * 3], z = pos[v * 3 + 2], sx = x < 0 ? -1 : 1;
          for (const c of cuts) {
            const lx = Math.abs(x);
            if (!pointInPoly(lx, z, c)) continue;
            const [nx, nz, d] = nearestOnPoly(lx, z, c);
            if (d > 0.03) continue;
            const wx = nx * sx;
            pos[v * 3] = wx; pos[v * 3 + 2] = nz; pos[v * 3 + 1] = topY(nz, Math.abs(wx));
          }
        }
      }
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
          if (s >= 5 && zc < NOSE_Z) {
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
      const Z_WS = -0.34, Z_RW = 1.02;      // フロントガラス上端 / リアガラス上端
      const Z_SIDE0 = -0.98, Z_SIDE1 = 0.62;   // サイドガラスの前端・後端
      const idx = { paint: [] as number[], trim: [] as number[], glass: [] as number[] };
      for (let i = 0; i < stations.length - 1; i++) {
        const zc = (stations[i] + stations[i + 1]) / 2;
        for (let r = 0; r < rows; r++) {
          const rr = r < halfRows ? r : rows - 1 - r;
          let k: keyof typeof idx = 'paint';
          if (rr < 8) {
            if (rr === 0 || rr === 7) k = 'trim';
            else if (zc < Z_SIDE0) k = 'trim';
            else if (zc < Z_SIDE1) k = 'glass';
            else k = 'paint';
          } else if (rr === 8) k = 'paint';
          else if (zc < -1.1) k = 'trim';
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
      const im = new THREE.Mesh(inner, new THREE.MeshStandardMaterial({ color: 0x2c2d30, roughness: 0.95, side: THREE.BackSide, emissive: 0x2c2d30, emissiveIntensity: 0.9 }));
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
        m.position.set(s * (0.985 - 0.225), ay, az); m.receiveShadow = true;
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
      for (let k = 0; k <= 40; k++) {
        const a = Math.PI * (-0.35 + 1.7 * (k / 40));       // 前下 → 上 → 後下
        pts.push([az - Math.sin(a) * (ar + 0.006) * -1, ay + Math.cos(a) * (ar + 0.006) * 0 + Math.sin(a) * 0]);
      }
      pts.length = 0;
      for (let k = 0; k <= 40; k++) {
        const a = Math.PI * (-0.1 + 1.2 * (k / 40));        // 0 = 前の水平、π/2 = 真上、π = 後ろの水平
        pts.push([az - Math.cos(a) * (ar + 0.008), ay + Math.sin(a) * (ar + 0.008)]);
      }
      B.add(surfaceLine(pts, 'side', 0.03, 0.0016), black, undefined, true);
    }

    // ---------------- 見切り線 (ドア・ボンネット・エンジンカバー・バンパー) ----------------
    const SW = 0.0045, SO = 0.0012;
    const sideSeams: V2[][] = [
      [[-1.02, 0.80], [-0.93, 0.5], [-0.86, 0.22]],                    // ドア前端
      [[0.14, 0.86], [0.20, 0.55], [0.14, 0.22]],                      // ドア後端
      [[-0.86, 0.22], [0.14, 0.22]],                                   // ドア下端
      [[-0.95, 0.20], [0.55, 0.20]],                                   // サイドシルの段
      [[-2.25, 0.46], [-1.78, 0.5]],                                   // フロントバンパー上端
    ];
    for (const s of sideSeams) B.add(surfaceLine(s, 'side', SW, SO), black, undefined, true);
    const topSeams: V2[][] = [
      [[0, -2.10], [0.30, -2.10], [0.62, -1.9], [0.72, -1.4], [0.74, -1.14]],      // ボンネット
      [[0, 1.50], [0.62, 1.50], [0.74, 1.9], [0.62, 2.22]],                      // エンジンカバー
    ];
    for (const s of topSeams) B.add(surfaceLine(s, 'top', SW, SO), black, undefined, true);
    // ドアハンドル (ドアの凹み)
    B.add(sideDecal(-0.08, 0.1, 0.78, 0.8, 0.002, 5, 2), black, undefined, true);
    // 前のサイドマーカー
    B.add(sideDecal(-2.1, -2.0, 0.42, 0.45, 0.0015, 4, 2), amber, undefined, true);

    // ---------------- サイドインテーク (ドアの後ろ) ----------------
    {
      const poly: V2[] = [[0.28, 0.62], [0.42, 0.66], [0.74, 0.62], [0.78, 0.40], [0.50, 0.31], [0.32, 0.38]];
      const inside = (z: number, y: number) => pointInPoly(z, y, poly);
      B.add(sideDecal(0.26, 0.8, 0.29, 0.68, 0.0018, 80, 40, inside), plastic, undefined, true);
      // 内側のルーバー (斜めの桟)
      for (let k = 0; k < 6; k++) {
        const z0 = 0.34 + k * 0.07;
        B.add(surfaceLine([[z0, 0.37], [z0 + 0.05, 0.6]], 'side', 0.012, 0.0032), steel, undefined, true);
      }
      B.add(surfaceLine(closed(poly), 'side', 0.006, 0.0015), darkChrome, undefined, true);
    }

    // ---------------- エンジンカバーのベント (六角形の透かし) ----------------
    {
      const poly: V2[] = [[-0.34, 1.62], [0.34, 1.62], [0.46, 1.88], [0.36, 2.14], [-0.36, 2.14], [-0.46, 1.88]];
      const inside = (x: number, z: number) => pointInPoly(x, z, poly);
      B.add(topDecal(-0.5, 0.5, 1.58, 2.18, 0.0016, 90, 70, inside), black);
      for (let k = 0; k < 7; k++) {
        const z = 1.7 + k * 0.065;
        const hw = 0.34 + 0.1 * (1 - Math.abs(z - 1.88) / 0.3);
        B.add(surfaceLine([[-hw + 0.03, z], [hw - 0.03, z]], 'top', 0.012, 0.0006), carbon);
      }
      B.add(surfaceLine(closed(poly), 'top', 0.007, 0.0016), darkChrome);
    }

    // ---------------- フロント ----------------
    const cavity = new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.95, side: THREE.DoubleSide });
    const housing = new THREE.MeshStandardMaterial({ color: 0x14171a, roughness: 0.4, metalness: 0.5, side: THREE.DoubleSide });
    this.envMats.push(housing);
    const sinkDir = (x: number, z: number, avg: THREE.Vector3) => topPoint(x, z, 0).n.multiplyScalar(0.35).addScaledVector(avg, 0.65).normalize();
    const sinker = (avg: THREE.Vector3) => (x: number, z: number, d: number) => topPoint(x, z, 0).p.addScaledVector(sinkDir(x, z, avg), -d);
    const flange = (poly: V2[], sink: (x: number, z: number, d: number) => THREE.Vector3) => {
      const cx = poly.reduce((a, p) => a + p[0], 0) / poly.length, cz = poly.reduce((a, p) => a + p[1], 0) / poly.length;
      return polyWall(poly, (x, z) => sink(x, z, 0.004), (x, z) => {
        const d = Math.hypot(x - cx, z - cz) || 1;
        return sink(x + ((x - cx) / d) * 0.02, Math.max(z + ((z - cz) / d) * 0.02, Math.max(z, Z_FRONT + 0.006)), 0.004);
      });
    };
    // ヘッドライト (右側を作って左右反転): 楔形の奥にレンズ、Y 字のデイライト
    {
      const avg = topPoint(0.55, -2.35, 0).n;
      const sink = sinker(avg);
      const D = 0.045;
      B.add(polyWall(HL_OUT, (x, z) => sink(x, z, -0.001), (x, z) => sink(x, z, D)), housing, undefined, true);
      B.add(polyPatch(HL_OUT, (x, z) => sink(x, z, D), avg), this.headLamp, undefined, true);
      B.add(flange(HL_OUT, sink), cavity, undefined, true);
      B.add(polyPatch(HL_OUT, (x, z, t) => topPoint(x, z, 0.0012 + 0.004 * (1 - t * t)).p, avg, 6), lens, undefined, true);
      B.add(surfaceLine(closed(HL_OUT), 'top', 0.006, 0.0016), black, undefined, true);
      // Y 字のデイライト: 内側の縦棒 + 外へ分かれる二股
      B.add(surfaceLine([[0.40, -2.425], [0.56, -2.37], [0.70, -2.28]], 'top', 0.008, -0.012), this.drl, undefined, true);
      B.add(surfaceLine([[0.56, -2.37], [0.62, -2.33], [0.74, -2.255]], 'top', 0.006, -0.012), this.drl, undefined, true);
      B.add(surfaceLine([[0.56, -2.37], [0.50, -2.33], [0.40, -2.36]], 'top', 0.006, -0.012), this.drl, undefined, true);
      // プロジェクター
      const m = new THREE.Matrix4().compose(sink(0.52, -2.34, 0.03), new THREE.Quaternion().setFromUnitVectors(v3(0, 1, 0), sinkDir(0.52, -2.34, avg).add(v3(0, 0, -0.3)).normalize()), v3(1, 1, 1));
      B.add(new THREE.CylinderGeometry(0.03, 0.033, 0.014, 24), darkChrome, m, true);
      B.add(new THREE.SphereGeometry(0.026, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.5, 1).translate(0, 0.008, 0), this.headLamp, m, true);
    }

    // バンパーの開口: トンネル状の側壁と奥
    {
      for (const h of BUMPER_HOLES) {
        const depth = h === INTAKE ? 0.1 : 0.08;
        B.add(polyWall(h, (x, y) => v3(x, y, Z_FRONT + 0.001), (x, y) => v3(x, y, Z_FRONT + depth)), cavity);
        if (h !== INTAKE) {
          const back = new THREE.ShapeGeometry(new THREE.Shape(h.map(([x, y]) => new THREE.Vector2(x, y))));
          B.add(back.translate(0, 0, Z_FRONT + depth), cavity);
        }
      }
      // 大開口の奥: ラジエーターのコア (メッシュの模様) と 横の桟
      const { c, ctx } = makeCanvas(64, 64);
      ctx.fillStyle = '#26282b'; ctx.fillRect(0, 0, 64, 64);
      for (let x = 0; x < 64; x += 2) { ctx.fillStyle = x % 4 ? '#3a3d41' : '#16171a'; ctx.fillRect(x, 0, 1, 64); }
      for (let y = 0; y < 64; y += 8) { ctx.fillStyle = '#55595e'; ctx.fillRect(0, y, 64, 3); ctx.fillStyle = '#0e0f10'; ctx.fillRect(0, y + 3, 64, 1); }
      const tex = new THREE.CanvasTexture(c);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(9, 5); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      const coreMat = new THREE.MeshStandardMaterial({ map: tex, color: 0xb0b4b8, roughness: 0.5, metalness: 0.6 });
      this.envMats.push(coreMat);
      const core = new THREE.ShapeGeometry(new THREE.Shape(INTAKE.map(([x, y]) => new THREE.Vector2(x, y))));
      orient(core, v3(0, 0, -1));
      const cm = new THREE.Mesh(core.translate(0, 0, Z_FRONT + 0.1), coreMat);
      this.group.add(cm);
      for (const y of [0.21, 0.255, 0.3]) B.add(new THREE.BoxGeometry(0.9, 0.008, 0.012), carbon, mat4([0, y, Z_FRONT + 0.03]));
      for (const x of [0.63, 0.67]) B.add(new THREE.BoxGeometry(0.005, 0.1, 0.04), plastic, mat4([x, 0.24, Z_FRONT + 0.04]), true);
    }
    // フロントスプリッター (黒いリップ。左右に張り出す)
    {
      const s = new THREE.Shape();
      const N = 24, X = 0.74;
      for (let i = 0; i <= N; i++) {
        const x = -X + (2 * X * i) / N, k = (x / X) ** 4;
        const z = Z_FRONT - 0.05 + 0.04 * k;
        i ? s.lineTo(x, -z) : s.moveTo(x, -z);
      }
      s.lineTo(X, -(Z_FRONT + 0.08)); s.lineTo(-X, -(Z_FRONT + 0.08)); s.closePath();
      const g = new THREE.ExtrudeGeometry(s, { depth: 0.014, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 1, curveSegments: 4 });
      g.rotateX(-Math.PI / 2);
      B.add(g, carbon, mat4([0, 0.115, 0]));
    }

    // ---------------- ドアミラー ----------------
    {
      const housing2 = rbox(0.17, 0.085, 0.1, 0.03, 4);
      const m = mat4([0.99, 0.92, -0.86], [0, 0.1, 0]);
      B.add(housing2, paint, m, true);
      B.add(roundRect(0.15, 0.07, 0.025).translate(0, 0, 0.0505), new THREE.MeshStandardMaterial({ color: 0x5a6672, roughness: 0.05, metalness: 1 }), m, true);
      B.add(rbox(0.12, 0.03, 0.06, 0.012), carbon, mat4([0.88, 0.875, -0.86], [0, 0.1, -0.2]), true);
    }

    // ---------------- リア ----------------
    const rear = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, dz = 0.002, both = false) => {
      B.add(geo, m, mat4([x, y, Z_REAR + dz]));
      if (both) B.add(geo.clone(), m, mat4([-x, y, Z_REAR + dz]));
    };
    // 六角形のテールランプ (外枠 + 赤いレンズ + Y 字の光)
    const hex = (r: number) => { const s = new THREE.Shape(); for (let i = 0; i < 6; i++) { const a = (i * Math.PI) / 3; i ? s.lineTo(Math.cos(a) * r, Math.sin(a) * r) : s.moveTo(Math.cos(a) * r, Math.sin(a) * r); } s.closePath(); return new THREE.ShapeGeometry(s); };
    for (const x of [0.5]) {
      rear(hex(0.13), black, x, 0.77, 0.002, true);
      rear(hex(0.115), this.tailLamp, x, 0.77, 0.004, true);
      rear(hex(0.07), black, x, 0.77, 0.006, true);
      rear(hex(0.055), this.tailLamp, x, 0.77, 0.008, true);
    }
    rear(roundRect(0.3, 0.05, 0.02), black, 0, 0.77);
    rear(roundRect(0.46, 0.12, 0.02), black, 0, 0.64);
    rear(roundRect(0.36, 0.09, 0.01), plate, 0, 0.64, 0.005);
    // ディフューザー: 黒いパネル + フィン
    B.add(rbox(1.5, 0.14, 0.14, 0.012), carbon, mat4([0, 0.3, Z_REAR - 0.06]));
    for (const x of [-0.42, -0.21, 0, 0.21, 0.42]) B.add(new THREE.BoxGeometry(0.008, 0.12, 0.22), black, mat4([x, 0.27, Z_REAR - 0.08]));
    // 排気管: ナンバーの下、ディフューザーの上に 横一列 4 本
    for (const [x, y] of [[-0.09, 0.42], [0.09, 0.42], [-0.27, 0.42], [0.27, 0.42]] as V2[]) {
      B.add(new THREE.CylinderGeometry(0.052, 0.052, 0.16, 22, 1, true).rotateX(Math.PI / 2), chrome, mat4([x, y, Z_REAR + 0.02]));
      B.add(new THREE.TorusGeometry(0.052, 0.007, 8, 22), steel, mat4([x, y, Z_REAR + 0.1]));
      B.add(new THREE.CylinderGeometry(0.047, 0.047, 0.17, 22, 1, true).rotateX(Math.PI / 2), black, mat4([x, y, Z_REAR + 0.015]), false);   // 管の内側 (暗い)
      B.add(new THREE.CircleGeometry(0.048, 18), black, mat4([x, y, Z_REAR + 0.045]));
    }
    // リアウイング (車速で立ち上がる。低速は エンジンカバーの後ろに寝ている)
    {
      const foil: V2[] = [[0.0, 0.0], [0.03, 0.014], [0.12, 0.02], [0.2, 0.014], [0.23, 0.0], [0.12, -0.004]];
      const wing = extrudeZY(foil, -0.52, 0.52, 0.004);
      wing.translate(0, 0, 0);
      const mesh = new THREE.Mesh(wing, carbon);
      mesh.castShadow = true;
      const stand = new THREE.Mesh(extrudeZY([[0.04, 0], [0.12, 0], [0.12, -0.06], [0.04, -0.06]], 0.36, 0.38, 0.002), carbon);
      const stand2 = stand.clone(); stand2.position.x = -0.74;
      this.wing.add(mesh, stand, stand2);
      this.wing.position.set(0, 0.88, 2.0);
      this.group.add(this.wing);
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
    for (const [az, R, wx, hw, front] of [[AXLE_F, R_F, WHEEL_X_F, 0.1275, true], [AXLE_R, R_R, WHEEL_X_R, 0.1775, false]] as const) {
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
    const rim = R > 0.335 ? 0.254 : 0.2413;       // リム半径: 後 20 インチ / 前 19 インチ
    const tireTex = (() => {
      const { c, ctx } = makeCanvas(256, 32);
      const rnd = mulberry32(11);
      ctx.fillStyle = '#1b1b1c'; ctx.fillRect(0, 0, 256, 32);
      for (let i = 0; i < 64; i++) { ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(i * 4, 4 + (i % 2) * 6, 2, 10); }
      for (let i = 0; i < 400; i++) { ctx.fillStyle = `rgba(255,255,255,${rnd() * 0.04})`; ctx.fillRect(rnd() * 256, rnd() * 32, 2, 2); }
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1, 6);
      return t;
    })();
    const rubber = new THREE.MeshStandardMaterial({ color: 0xffffff, map: tireTex, roughness: 0.92 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0x2b2d31, roughness: 0.22, metalness: 0.9 });        // 黒いダイヤカット
    const rimLip = new THREE.MeshStandardMaterial({ color: 0xc4c8ce, roughness: 0.2, metalness: 1 });
    const rimInner = new THREE.MeshStandardMaterial({ color: 0x3a3c40, roughness: 0.5, metalness: 0.6, side: THREE.DoubleSide });
    const disc = new THREE.MeshStandardMaterial({ color: 0x5b5d60, roughness: 0.4, metalness: 0.85 });
    const caliper = new THREE.MeshStandardMaterial({ color: 0xe3b01c, roughness: 0.35, metalness: 0.2 });
    this.envMats.push(rimMat, rimLip, disc);

    // タイヤ: 断面を回転体に (x 方向が車軸)。扁平率が低い (薄い)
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
    // ホイール: 5 組のツインスポーク (外側ほど外へ張り出すコンケイブ形状) + リップ
    const parts: THREE.BufferGeometry[] = [];
    const lip: THREE.BufferGeometry[] = [];
    lip.push(new THREE.TorusGeometry(rim - 0.006, 0.0085, 8, 56).rotateY(Math.PI / 2).translate(xo, 0, 0));
    parts.push(new THREE.CylinderGeometry(rim - 0.012, rim - 0.012, 0.014, 56, 1, true).rotateZ(Math.PI / 2).translate(xo - 0.02, 0, 0));
    const r0 = 0.062, r1 = rim - 0.015;
    const spokeShape = new THREE.Shape();
    spokeShape.moveTo(-0.012, r0); spokeShape.lineTo(0.012, r0); spokeShape.lineTo(0.017, r1); spokeShape.lineTo(-0.017, r1); spokeShape.closePath();
    const spoke = new THREE.ExtrudeGeometry(spokeShape, { depth: 0.018, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 2, curveSegments: 2 });
    spoke.rotateY(Math.PI / 2);
    {
      const p = spoke.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) + xo - 0.045 + ((p.getY(i) - r0) / (r1 - r0)) * 0.03);
    }
    for (let k = 0; k < 5; k++) for (const o of [-0.17, 0.17]) parts.push(spoke.clone().rotateX((k * Math.PI * 2) / 5 + o));
    parts.push(new THREE.CylinderGeometry(0.068, 0.072, 0.03, 24).rotateZ(Math.PI / 2).translate(xo - 0.035, 0, 0));    // ハブ
    parts.push(new THREE.CylinderGeometry(0.03, 0.03, 0.012, 20).rotateZ(Math.PI / 2).translate(xo - 0.016, 0, 0));
    const clean = (list: THREE.BufferGeometry[]) => mergeGeometries(list.map((g) => { const n = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal') n.deleteAttribute(k); return n; }))!;
    add(clean(parts), rimMat);
    add(clean(lip), rimLip);
    add(new THREE.CylinderGeometry(rim - 0.01, rim - 0.01, hw * 1.4, 40, 1, true).rotateZ(Math.PI / 2), rimInner);
    // ブレーキ: 大きなディスク (穴あき風の縁) とキャリパー (黄)
    add(new THREE.CylinderGeometry(rim - 0.045, rim - 0.045, 0.034, 40).rotateZ(Math.PI / 2).translate(-0.02, 0, 0), disc);
    const fixed: THREE.Mesh[] = [];
    const cal = add(rbox(0.075, 0.17, 0.09, 0.02), caliper, fixed);
    cal.position.set(-0.012, 0.09, 0.15); cal.rotation.x = -0.5;
    return { spinning, fixed };
  }

  setEnvMap(tex: THREE.Texture | null) {
    for (const m of this.envMats) { m.envMap = tex; m.envMapIntensity = m.transparent ? 1.4 : 1; m.needsUpdate = true; }
  }

  setCockpitView(v: boolean) { for (const m of this.frontParts) m.visible = !v; }

  setLights(head: boolean, brake: number) {
    this.headLamp.emissiveIntensity = head ? 1.6 : 0;
    this.drl.emissiveIntensity = head ? 1.6 : 0.9;
    this.tailLamp.emissiveIntensity = 0.08 + (head ? 0.7 : 0) + brake * 2.2;
  }

  /** ホイールの回転と操舵、リアウイング (約 110 km/h から立ち上がる) */
  update(dt: number, vf: number, delta: number) {
    this.spin -= (vf / R_R) * dt;
    this.spin %= Math.PI * 2;
    for (const s of this.wheelSpins) s.g.rotation.x = this.spin * (R_R / s.r);
    for (const p of this.wheelPivots) p.rotation.y = -delta;
    const want = THREE.MathUtils.smoothstep(Math.abs(vf) * 3.6, 100, 130);
    this.wingUp += (want - this.wingUp) * Math.min(1, dt * 4);
    this.wing.position.y = 0.88 + 0.1 * this.wingUp;
    this.wing.rotation.x = -0.12 * this.wingUp;
  }
}

/**
 * 外装 (背の高い軽の箱形ワゴン。ホンダ N-BOX の雰囲気。緑。エンブレム・ロゴ類は入れない)
 *
 * 寸法: 全長 3.395m / 全幅 1.475m / 全高 1.79m、ホイールベース 2.52m、155/65R14
 * 車ローカル座標: x=右, y=上 (地面=0), z=後ろ (前方は -z)。原点は重心 (前軸 z=-1.0 / 後軸 z=+1.52)
 *
 * 作り方は carbody-lfa.ts と同じ (断面の数表のロフト + デカール + 材質ごとの結合)。違うところ:
 * - 側面はほぼ垂直、屋根は平ら。ボンネットは短く、フロントガラスの下端 (カウル) から一気に屋根まで立ち上がる
 * - 後ろは垂直なリアゲート: キャビンの最後の断面と 下半身の上面の間を 平面で閉じ、リアガラスの穴を抜く
 * - 鼻先は急な斜面。ライト・グリルは 鼻先の面 (x,y から z を求める) に貼る
 * - 前席ドア + 後席スライドドア (レールの溝)、縦長のテールランプ、黄色い軽のナンバー、14 インチのフルホイールキャップ
 * - 窓が大きいので、外から見える簡単な室内 (床・シート・ダッシュ・内張り) を持つ (運転席視点では隠す)
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeCanvas, mulberry32 } from './textures';
import { type V2, v3, table, makeProfile, pointInPoly, roundPoly, orient, polyWall, extrudeZY, rbox, roundRect, mat4, Batcher, type BodyLike } from './body-kit';

export const AXLE_F = -1.0;
export const AXLE_R = 1.52;
const WHEEL_X = 0.65;                 // トレッド 1.30m
const R_W = 0.279;                    // タイヤの外半径 (155/65R14)
const ARCH = 0.312;                   // ホイールアーチの半径
const Z_COWL = -1.05;     // ボンネット後端 = フロントガラス下端
const Z_DECK = 1.74;      // リアゲートの面 (キャビンの後端)
const Z_FRONT = -1.55;
const Z_REAR = 1.845;
const Z_WS = -0.33;       // フロントガラス上端

//            z     床下  ロッカー 最大幅 その高さ 肩幅  肩高さ 上面中央
const LOWER = table([
  [-1.550, 0.22, 0.56, 0.63, 0.42, 0.61, 0.62, 0.66],
  [-1.540, 0.19, 0.62, 0.68, 0.44, 0.66, 0.68, 0.74],
  [-1.515, 0.17, 0.66, 0.71, 0.47, 0.69, 0.78, 0.83],
  [-1.480, 0.16, 0.68, 0.725, 0.50, 0.71, 0.87, 0.91],
  [-1.430, 0.16, 0.69, 0.732, 0.52, 0.72, 0.93, 0.96],
  [-1.350, 0.15, 0.70, 0.736, 0.54, 0.726, 0.965, 0.99],
  [-1.200, 0.15, 0.70, 0.737, 0.55, 0.728, 0.985, 1.015],
  [Z_COWL, 0.15, 0.70, 0.737, 0.55, 0.728, 0.995, 1.03],
  [-0.40, 0.15, 0.70, 0.737, 0.55, 0.728, 1.01, 1.05],
  [0.60, 0.15, 0.70, 0.737, 0.55, 0.728, 1.02, 1.06],
  [1.40, 0.16, 0.70, 0.736, 0.55, 0.726, 1.03, 1.07],
  [1.62, 0.17, 0.695, 0.732, 0.55, 0.718, 1.03, 1.07],
  [Z_DECK, 0.19, 0.69, 0.724, 0.55, 0.70, 1.03, 1.07],
  [1.755, 0.20, 0.685, 0.72, 0.50, 0.70, 0.60, 0.62],
  [1.80, 0.23, 0.67, 0.712, 0.47, 0.69, 0.58, 0.60],
  [Z_REAR, 0.30, 0.62, 0.67, 0.42, 0.65, 0.53, 0.55],
]);
//            z    ルーフ中央 ルーフ端の幅 端の下がり
const CABIN = table([
  [Z_COWL, 1.045, 0.68, 0.01],
  [-0.90, 1.20, 0.665, 0.02],
  [-0.70, 1.41, 0.655, 0.03],
  [-0.52, 1.585, 0.645, 0.04],
  [-0.38, 1.71, 0.638, 0.05],
  [-0.24, 1.77, 0.634, 0.055],
  [-0.05, 1.785, 0.632, 0.055],
  [1.30, 1.79, 0.632, 0.055],
  [1.55, 1.785, 0.624, 0.06],
  [1.66, 1.77, 0.612, 0.068],
  [Z_DECK, 1.745, 0.598, 0.078],
]);
const prof = makeProfile(LOWER, CABIN);
const { lowerRing, cabinRing, LOWER_COUNTS, topPoint, sideDecal, surfaceGrid, surfaceLine, seamCap } = prof;
const roofY = CABIN[0];

// ---------------------------------------------------------------- 鼻先の面 (x,y → z)
/** 鼻先は急な斜面なので、(x,y) を決めて z を 断面の包含で二分探索する */
const ringCache = new Map<number, V2[]>();
const ringPts = (z: number) => {
  const k = Math.round(z * 1e5);
  let r = ringCache.get(k);
  if (!r) { r = lowerRing(z).pts; if (ringCache.size > 20000) ringCache.clear(); ringCache.set(k, r); }
  return r;
};
function noseZ(x: number, y: number) {
  if (pointInPoly(x, y, ringPts(Z_FRONT))) return Z_FRONT;
  let lo = Z_FRONT, hi = Z_COWL;
  for (let i = 0; i < 17; i++) { const m = (lo + hi) / 2; if (pointInPoly(x, y, ringPts(m))) hi = m; else lo = m; }
  return hi;
}
function frontPoint(x: number, y: number, off: number) {
  const e = 0.004, z = noseZ(x, y);
  const fx = (noseZ(x + e, y) - noseZ(x - e, y)) / (2 * e), fy = (noseZ(x, y + e) - noseZ(x, y - e)) / (2 * e);
  const n = v3(fx, fy, -1).normalize();
  return { p: v3(x, y, z).addScaledVector(n, off), n };
}
/** 鼻先の面に沿った格子 (x0..x1, y0..y1)。mask(x, y) でセルを抜く */
const frontDecal = (x0: number, x1: number, y0: number, y1: number, off: number, nu: number, nv: number, mask?: (x: number, y: number) => boolean) =>
  orient(surfaceGrid(nu, nv, (u, v) => frontPoint(x0 + (x1 - x0) * u, y0 + (y1 - y0) * v, off), mask && ((u, v) => mask(x0 + (x1 - x0) * u, y0 + (y1 - y0) * v))), v3(0, 0.3, -1));
/** 任意の面に沿った細い帯 */
function lineOn(pts: V2[], at: (a: number, b: number) => { p: THREE.Vector3; n: THREE.Vector3 }, w: number) {
  const dense: V2[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.015));
    for (let k = 0; k < n; k++) dense.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  dense.push(pts[pts.length - 1]);
  const P = dense.map(([a, b]) => at(a, b));
  const pos: number[] = [], idx: number[] = [];
  P.forEach(({ p, n }, i) => {
    const t = P[Math.min(i + 1, P.length - 1)].p.clone().sub(P[Math.max(i - 1, 0)].p).normalize();
    const s = n.clone().cross(t).normalize().multiplyScalar(w / 2);
    pos.push(p.x + s.x, p.y + s.y, p.z + s.z, p.x - s.x, p.y - s.y, p.z - s.z);
    if (i) { const a = (i - 1) * 2; idx.push(a, a + 1, a + 3, a, a + 3, a + 2); }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return orient(g, P[0].n);
}
const frontLine = (pts: V2[], w: number, off: number) => lineOn(pts, (x, y) => frontPoint(x, y, off), w);

// ---------------------------------------------------------------- 開口・部品の輪郭 (右側)
/** ヘッドライト: 角を大きく丸めた横長の四角 (外側が少し下がる) */
const HL = roundPoly([[0.25, 0.755], [0.59, 0.742], [0.628, 0.79], [0.612, 0.905], [0.26, 0.915]], 0.05);
const HL_IN = roundPoly([[0.27, 0.772], [0.578, 0.76], [0.61, 0.798], [0.596, 0.89], [0.275, 0.898]], 0.042);
/** フロントバンパー正面 (x,y) の下の開口 (台形) */
const INTAKE = roundPoly([[-0.44, 0.255], [0.44, 0.255], [0.40, 0.405], [-0.40, 0.405]], 0.03);
/** リアガラス (リアゲートの面の上の x,y) */
const REAR_GLASS = roundPoly([[-0.50, 1.18], [0.50, 1.18], [0.475, 1.645], [-0.475, 1.645]], 0.05);

const closed = (poly: V2[]) => [...poly, poly[0]];

/** 黄色い軽自動車のナンバー (文字は架空) */
function plateTexture() {
  const { c, ctx } = makeCanvas(256, 128);
  ctx.fillStyle = '#f1c12e'; ctx.fillRect(0, 0, 256, 128);
  ctx.strokeStyle = '#1d2a1c'; ctx.lineWidth = 5; ctx.strokeRect(5, 5, 246, 118);
  ctx.fillStyle = '#1d2a1c'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = 'bold 30px sans-serif'; ctx.fillText('5 8 0', 150, 32);
  ctx.font = 'bold 26px sans-serif'; ctx.fillText('あ', 34, 86);
  ctx.font = 'bold 64px sans-serif'; ctx.fillText('12-34', 148, 86);
  for (const x of [40, 216]) { ctx.beginPath(); ctx.arc(x, 30, 7, 0, Math.PI * 2); ctx.fillStyle = '#c9a024'; ctx.fill(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

export class NboxBody implements BodyLike {
  readonly cowlZ = Z_COWL;
  readonly group = new THREE.Group();
  readonly wheels = new THREE.Group();

  private wheelPivots: THREE.Group[] = [];
  private wheelSpins: THREE.Group[] = [];
  private spin = 0;
  private envMats: THREE.MeshStandardMaterial[] = [];
  private headLamp: THREE.MeshStandardMaterial;
  private drl: THREE.MeshStandardMaterial;
  private tailLamp: THREE.MeshStandardMaterial;
  private glass: THREE.MeshStandardMaterial;
  private frontParts: THREE.Mesh[] = [];
  /** 外から見える簡単な室内 (運転席視点では 室内の作り込み = cockpit を使うので隠す) */
  private interior = new THREE.Group();

  constructor() {
    const B = new Batcher();

    // ---------------- 材質 (緑のメタリック) ----------------
    const paint = new THREE.MeshPhysicalMaterial({ color: 0x3f7552, metalness: 0.35, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.05 });
    const under = new THREE.MeshStandardMaterial({ color: 0x0d0e10, roughness: 0.9 });
    const trim = new THREE.MeshStandardMaterial({ color: 0x08090a, roughness: 0.4, side: THREE.DoubleSide });
    const black = new THREE.MeshStandardMaterial({ color: 0x07080a, roughness: 0.6 });
    const gloss = new THREE.MeshStandardMaterial({ color: 0x0a0b0d, roughness: 0.15, metalness: 0.3 });
    const plastic = new THREE.MeshStandardMaterial({ color: 0x1a1c1f, roughness: 0.75 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x0b1216, roughness: 0.04, metalness: 0.2, transparent: true, opacity: 0.5, depthWrite: false });
    this.glass = glass;
    const chrome = new THREE.MeshStandardMaterial({ color: 0xc9ced4, roughness: 0.12, metalness: 1 });
    const steel = new THREE.MeshStandardMaterial({ color: 0x8a8d92, roughness: 0.3, metalness: 0.95 });
    this.headLamp = new THREE.MeshStandardMaterial({ color: 0x9aa2ab, roughness: 0.3, metalness: 0.6, emissive: 0xfff3dc, emissiveIntensity: 0 });
    this.drl = new THREE.MeshStandardMaterial({ color: 0xdfe6ee, roughness: 0.2, emissive: 0xdfeaff, emissiveIntensity: 0.8 });
    this.tailLamp = new THREE.MeshStandardMaterial({ color: 0x9c1410, roughness: 0.18, metalness: 0.1, emissive: 0xff1a0e, emissiveIntensity: 0.08 });
    const lens = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.02, metalness: 0, transparent: true, opacity: 0.16, depthWrite: false });
    const amber = new THREE.MeshStandardMaterial({ color: 0xd8780e, roughness: 0.2, emissive: 0x5a2600, emissiveIntensity: 0.3 });
    const reverse = new THREE.MeshStandardMaterial({ color: 0xe8e8e4, roughness: 0.2, emissive: 0x2a2a28, emissiveIntensity: 0.2 });
    const reflector = new THREE.MeshStandardMaterial({ color: 0x7a1010, roughness: 0.3, emissive: 0x300404, emissiveIntensity: 0.3 });
    const housing = new THREE.MeshStandardMaterial({ color: 0x0d0f12, roughness: 0.35, metalness: 0.4 });
    const cavity = new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.95, side: THREE.DoubleSide });
    const mirrorGlass = new THREE.MeshStandardMaterial({ color: 0x5a6672, roughness: 0.05, metalness: 1 });
    this.envMats.push(paint, glass, chrome, steel, gloss, housing, this.headLamp, this.drl, lens, this.tailLamp, mirrorGlass);

    // ---------------- 下半身 (ロフト) ----------------
    {
      const stations: number[] = [];
      for (let z = Z_FRONT; z < Z_REAR - 1e-6; z += z < -1.40 || z > 1.70 || Math.abs(z - AXLE_F) < 0.4 || Math.abs(z - AXLE_R) < 0.4 ? 0.01 : 0.025) stations.push(z);
      stations.push(Z_REAR);
      for (const zz of [Z_COWL, Z_DECK, 1.745, 1.75]) if (!stations.some((q) => Math.abs(q - zz) < 1e-4)) stations.push(zz);
      stations.sort((a, b) => a - b);
      const rings = stations.map((z) => lowerRing(z, 1, 2));
      const W = rings[0].pts.length;
      const pos: number[] = [];
      rings.forEach((r, i) => r.pts.forEach(([x, y]) => pos.push(x, y, stations[i])));
      const vid = (i: number, j: number) => i * W + j;
      const segOf = (j: number) => { const s = rings[0].seg[j]; return s < 8 ? s : 15 - s; };
      const paintIdx: number[] = [], underIdx: number[] = [];
      const used = new Uint8Array(stations.length * W);
      const inArch = (z: number, y: number) => Math.hypot(z - AXLE_F, y - R_W) < ARCH || Math.hypot(z - AXLE_R, y - R_W) < ARCH;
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
        for (const az of [AXLE_F, AXLE_R]) {
          const dz = z - az, dy = y - R_W, d = Math.hypot(dz, dy);
          if (d < ARCH && d > 1e-4) { pos[v * 3 + 2] = az + (dz / d) * ARCH; pos[v * 3 + 1] = R_W + (dy / d) * ARCH; }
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

      // バンパー正面 (下の開口を抜いた平面)
      {
        const outline = lowerRing(Z_FRONT, 1, 2).pts.slice(0, -1);
        const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
        shape.holes.push(new THREE.Path(INTAKE.map(([x, y]) => new THREE.Vector2(x, y))));
        const cg = new THREE.ShapeGeometry(shape);
        orient(cg, v3(0, 0, -1));
        B.add(cg.translate(0, 0, Z_FRONT), paint);
      }
      // テールパネル (リアバンパーの後ろ端)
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
      // 側面の窓の並び (前から): 三角窓 / 前席ドア / B ピラー / スライドドア / 細い柱 / 後ろの窓 / ボディ色の D ピラー
      const SIDE: [number, 'glass' | 'trim' | 'paint'][] = [
        [-0.97, 'trim'], [-0.80, 'glass'], [-0.765, 'trim'], [0.10, 'glass'], [0.19, 'trim'], [0.90, 'glass'], [0.95, 'trim'], [1.50, 'glass'], [99, 'paint'],
      ];
      const sideKind = (z: number) => SIDE.find(([z1]) => z < z1)![1];
      const idx = { paint: [] as number[], trim: [] as number[], glass: [] as number[] };
      for (let i = 0; i < stations.length - 1; i++) {
        const zc = (stations[i] + stations[i + 1]) / 2;
        for (let r = 0; r < rows; r++) {
          const rr = r < halfRows ? r : rows - 1 - r;
          let k: keyof typeof idx = 'paint';
          if (rr < 8) {
            const sk = sideKind(zc);
            if (sk === 'paint') k = 'paint';
            else if (rr === 0 || rr === 7) k = 'trim';
            else k = sk;
          } else if (rr === 8) k = 'paint';
          else if (zc < Z_COWL + 0.03) k = 'trim';
          else if (zc < Z_WS - 0.02) k = 'glass';
          else if (zc < Z_WS) k = 'trim';
          else k = 'paint';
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
      // 天井の内張り (明るめの灰色)
      const inner = new THREE.BufferGeometry();
      inner.setAttribute('position', all.getAttribute('position'));
      inner.setAttribute('normal', all.getAttribute('normal'));
      inner.setIndex(idx.paint);
      const im = new THREE.Mesh(inner, new THREE.MeshStandardMaterial({ color: 0x8d8a84, roughness: 0.95, side: THREE.BackSide, emissive: 0x3a3936, emissiveIntensity: 0.6 }));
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

    // ---------------- リアゲート (キャビンの後端と下半身の上面の間を 平面で閉じ、リアガラスを抜く) ----------------
    {
      const nTop = LOWER_COUNTS.reduce((a, b) => a + b, 0), n6 = LOWER_COUNTS.slice(0, 6).reduce((a, b) => a + b, 0);
      const lo = lowerRing(Z_DECK).pts.slice(n6, nTop * 2 - n6 + 1);    // P6 → 上面中央 → P6'
      const hi = cabinRing(Z_DECK).pts;                                   // G0 (= P6) → ルーフ → G0'
      const outline = [...hi, ...lo.slice(1, -1).reverse()];
      const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
      shape.holes.push(new THREE.Path(REAR_GLASS.map(([x, y]) => new THREE.Vector2(x, y))));
      const g = new THREE.ShapeGeometry(shape);
      orient(g, v3(0, 0, 1));
      const m = new THREE.Mesh(g.translate(0, 0, Z_DECK), paint);
      m.castShadow = m.receiveShadow = true;
      this.group.add(m);
      const back = new THREE.ShapeGeometry(shape);
      orient(back, v3(0, 0, -1));
      B.add(back.translate(0, 0, Z_DECK - 0.002), new THREE.MeshStandardMaterial({ color: 0x2c2d30, roughness: 0.95 }));
      // リアガラス: 少し奥に (縁は黒い枠)
      const gs = new THREE.ShapeGeometry(new THREE.Shape(REAR_GLASS.map(([x, y]) => new THREE.Vector2(x, y))));
      orient(gs, v3(0, 0, 1));
      const gm = new THREE.Mesh(gs.translate(0, 0, Z_DECK - 0.012), glass);
      gm.renderOrder = 6;
      this.group.add(gm);
      B.add(polyWall(REAR_GLASS, (x, y) => v3(x, y, Z_DECK + 0.001), (x, y) => v3(x, y, Z_DECK - 0.014)), trim);
      // ガラスの縁の 黒いセラミック (内側に少し)
      const frame = new THREE.Shape(REAR_GLASS.map(([x, y]) => new THREE.Vector2(x, y)));
      const inset = roundPoly([[-0.47, 1.205], [0.47, 1.205], [0.448, 1.62], [-0.448, 1.62]], 0.04);
      frame.holes.push(new THREE.Path(inset.map(([x, y]) => new THREE.Vector2(x, y))));
      B.add(orient(new THREE.ShapeGeometry(frame), v3(0, 0, 1)).translate(0, 0, Z_DECK - 0.011), gloss);
    }

    // カウルの継ぎ目
    B.add(seamCap(Z_COWL), paint);

    // ---------------- ホイールハウス ----------------
    for (const az of [AXLE_F, AXLE_R]) {
      const wellMat = new THREE.MeshStandardMaterial({ color: 0x0a0a0b, roughness: 1, side: THREE.DoubleSide });
      const well = new THREE.CylinderGeometry(ARCH - 0.006, ARCH - 0.006, 0.4, 32, 1, true, -0.45, Math.PI + 0.9);
      well.rotateZ(Math.PI / 2);
      for (const s of [-1, 1]) {
        const m = new THREE.Mesh(well, wellMat);
        m.position.set(s * (0.735 - 0.2), R_W, az); m.receiveShadow = true;
        this.group.add(m);
        const disc = new THREE.Mesh(new THREE.CircleGeometry(ARCH - 0.006, 28, 0, Math.PI), wellMat);
        disc.rotation.y = s * Math.PI / 2;
        disc.position.set(s * (WHEEL_X - 0.2), R_W, az);
        this.group.add(disc);
      }
      // アーチの縁 (細い影の線。面を抜いた縁のギザギザも隠す)
      const pts: V2[] = [];
      for (let k = 0; k <= 100; k++) {
        const a = Math.PI * (-0.08 + 1.16 * (k / 100));
        pts.push([az - Math.cos(a) * (ARCH + 0.004), R_W + Math.sin(a) * (ARCH + 0.004)]);
      }
      B.add(surfaceLine(pts.filter(([z, y]) => y > 0.17 && z < Z_REAR - 0.02), 'side', 0.022, 0.0012), black, undefined, true);
    }

    // ---------------- 見切り線 (ドア・スライドドア・ボンネット・バンパー) ----------------
    const SW = 0.0045, SO = 0.0012;
    const sideSeams: V2[][] = [
      [[-0.93, 1.00], [-0.76, 0.86], [-0.665, 0.66], [-0.665, 0.30]],      // 前席ドア前端 (フェンダーとの境)
      [[0.135, 1.01], [0.135, 0.30]],                                       // 前席ドア後端 = スライドドア前端
      [[-0.665, 0.30], [0.99, 0.30]],                                       // ドア下端
      [[0.99, 1.01], [1.0, 0.62], [1.06, 0.40], [1.12, 0.30]],              // スライドドア後端
      [[-1.42, 0.62], [-1.30, 0.66]],                                       // フロントバンパー上端 (横)
      [[1.62, 0.615], [1.755, 0.615]],                                        // リアバンパー上端 (横)
    ];
    for (const s of sideSeams) B.add(surfaceLine(s, 'side', SW, SO), black, undefined, true);
    // スライドドアのレール (後ろの窓の下の 黒い溝)
    B.add(surfaceLine([[0.99, 0.975], [1.46, 0.975], [1.50, 0.985]], 'side', 0.016, 0.0016), black, undefined, true);
    // ボンネット (前端は ライトの上の線、横はフェンダーの上)
    B.add(lineOn([[0, -1.462], [0.40, -1.462], [0.58, -1.45], [0.655, -1.40], [0.672, -1.25], [0.675, -1.07]], (x, z) => topPoint(x, z, SO), SW), black, undefined, true);
    B.add(lineOn([[-0.40, -1.462], [0, -1.462]], (x, z) => topPoint(x, z, SO), SW), black, undefined, true);
    // フロントバンパー上端 (ライトの下)
    B.add(frontLine([[0, 0.705], [0.45, 0.705], [0.62, 0.69]], SW, 0.0012), black, undefined, true);
    // ドアハンドル: 前席は後端寄り、スライドドアは前端寄り (凹み + ボディ色の取っ手)
    for (const [z0, z1] of [[-0.04, 0.09], [0.19, 0.32]]) {
      B.add(sideDecal(z0, z1, 0.89, 0.925, 0.0015, 6, 2), black, undefined, true);
      B.add(surfaceLine([[z0 + 0.008, 0.913], [z1 - 0.008, 0.913]], 'side', 0.02, 0.008), paint, undefined, true);
    }
    // 燃料の蓋 (右後ろ)
    B.add(surfaceLine(closed(roundPoly([[1.26, 0.80], [1.42, 0.80], [1.42, 0.93], [1.26, 0.93]], 0.02)), 'side', 0.004, 0.0012), black);
    // サイドシルの黒い帯
    B.add(sideDecal(-0.66, 1.18, 0.16, 0.245, 0.0018, 30, 3), plastic, undefined, true);
    // 前のフェンダーのウインカー (小さな橙)
    B.add(sideDecal(-0.62, -0.57, 0.80, 0.82, 0.002, 3, 2), amber, undefined, true);

    // ---------------- フロント ----------------
    // ヘッドライト (右側を作って左右反転): 黒い枠の奥に反射板とプロジェクター、C 字のデイライト、透明なカバー
    {
      const inHL = (x: number, y: number) => pointInPoly(x, y, HL);
      const inIn = (x: number, y: number) => pointInPoly(x, y, HL_IN);
      B.add(frontDecal(0.23, 0.64, 0.73, 0.93, 0.0015, 46, 22, inHL), housing, undefined, true);
      B.add(frontDecal(0.26, 0.62, 0.75, 0.91, 0.0025, 44, 20, (x, y) => inIn(x, y) && !(Math.hypot(x - 0.345, y - 0.83) < 0.052)), this.headLamp, undefined, true);
      B.add(frontLine(closed(HL), 0.006, 0.0022), black, undefined, true);
      // プロジェクター (内側寄りの丸)
      const c = frontPoint(0.345, 0.83, 0);
      const q = new THREE.Quaternion().setFromUnitVectors(v3(0, 1, 0), c.n);
      B.add(new THREE.CylinderGeometry(0.052, 0.055, 0.012, 28), chrome, new THREE.Matrix4().compose(c.p.clone().addScaledVector(c.n, 0.002), q, v3(1, 1, 1)), true);
      B.add(new THREE.SphereGeometry(0.043, 24, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.45, 1), this.headLamp, new THREE.Matrix4().compose(c.p.clone().addScaledVector(c.n, 0.007), q, v3(1, 1, 1)), true);
      // デイライト: 外側の C 字 + 上の細い線
      B.add(frontLine([[0.45, 0.888], [0.575, 0.884], [0.602, 0.85], [0.598, 0.80], [0.575, 0.776], [0.45, 0.78]], 0.011, 0.0045), this.drl, undefined, true);
      B.add(frontLine([[0.29, 0.893], [0.44, 0.89]], 0.007, 0.0045), this.drl, undefined, true);
      // ウインカー (ライトの下側の橙の帯)
      B.add(frontLine([[0.43, 0.81], [0.43, 0.86]], 0.014, 0.0042), amber, undefined, true);
      // カバー (わずかに膨らむ)
      B.add(frontDecal(0.23, 0.64, 0.73, 0.93, 0.007, 34, 14, inHL), lens, undefined, true);
    }
    // グリル (ライトの間の黒い帯と 細いメッキの横桟)
    {
      B.add(frontDecal(-0.26, 0.26, 0.775, 0.885, 0.0015, 40, 10, (x, y) => Math.abs(y - 0.83) < 0.05 - 0.025 * Math.max(0, (Math.abs(x) - 0.2) / 0.06)), gloss);
      B.add(frontLine([[-0.25, 0.866], [0.25, 0.866]], 0.008, 0.003), chrome);
      for (const y of [0.835, 0.81]) B.add(frontLine([[-0.22, y], [0.22, y]], 0.004, 0.0025), plastic);
    }
    // バンパーの下の開口 (トンネル状の側壁 + 奥の網) と フォグランプ
    {
      B.add(polyWall(INTAKE, (x, y) => v3(x, y, Z_FRONT + 0.001), (x, y) => v3(x, y, Z_FRONT + 0.07)), cavity);
      const { c, ctx } = makeCanvas(64, 64);
      ctx.fillStyle = '#121315'; ctx.fillRect(0, 0, 64, 64);
      ctx.strokeStyle = '#34373b'; ctx.lineWidth = 3;
      for (let k = -64; k < 128; k += 12) { ctx.beginPath(); ctx.moveTo(k, 0); ctx.lineTo(k + 64, 64); ctx.stroke(); ctx.beginPath(); ctx.moveTo(k + 64, 0); ctx.lineTo(k, 64); ctx.stroke(); }
      const tex = new THREE.CanvasTexture(c);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(1, 1); tex.colorSpace = THREE.SRGBColorSpace;
      const meshMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, metalness: 0.3 });
      const core = new THREE.ShapeGeometry(new THREE.Shape(INTAKE.map(([x, y]) => new THREE.Vector2(x, y))));
      const uv = core.getAttribute('uv') as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 14, uv.getY(i) * 14);
      orient(core, v3(0, 0, -1));
      this.group.add(new THREE.Mesh(core.translate(0, 0, Z_FRONT + 0.06), meshMat));
      for (const x of [0.505]) {
        B.add(roundRect(0.075, 0.075, 0.03).translate(0, 0, 0), black, mat4([x, 0.33, Z_FRONT - 0.002], [Math.PI, 0, 0]), true);
        B.add(new THREE.CircleGeometry(0.026, 20), reverse, mat4([x, 0.33, Z_FRONT - 0.004], [Math.PI, 0, 0]), true);
      }
      // 下端の黒いリップ
      B.add(rbox(1.06, 0.03, 0.07, 0.012), plastic, mat4([0, 0.235, Z_FRONT + 0.025]));
    }
    // フロントのナンバー (開口の上)
    {
      const plateMat = new THREE.MeshStandardMaterial({ map: plateTexture(), roughness: 0.45, metalness: 0.1 });
      const pg = new THREE.PlaneGeometry(0.33, 0.165).rotateY(Math.PI);
      const fp = new THREE.Mesh(pg, plateMat); fp.position.set(0, 0.52, Z_FRONT - 0.012);
      this.group.add(fp);
      B.add(rbox(0.35, 0.18, 0.012, 0.005), black, mat4([0, 0.52, Z_FRONT - 0.005]));
      const rp = new THREE.Mesh(new THREE.PlaneGeometry(0.33, 0.165), plateMat); rp.position.set(0, 0.875, 1.766);
      this.group.add(rp);
      B.add(rbox(0.35, 0.18, 0.012, 0.005), black, mat4([0, 0.875, 1.759]));
    }

    // ---------------- ワイパー (フロントガラスの下端) ----------------
    {
      const zb = -0.99, yb = roofY(zb), slope = Math.atan2(roofY(zb + 0.02) - roofY(zb - 0.02), 0.04);
      for (const [x, len, yaw] of [[0.16, 0.5, 0.06], [-0.24, 0.42, 0.1]] as const) {
        B.add(new THREE.BoxGeometry(len, 0.012, 0.02), black, mat4([x, yb + 0.012, zb], [-slope, yaw, 0]));
      }
      B.add(new THREE.BoxGeometry(1.2, 0.03, 0.05), plastic, mat4([0, roofY(-1.035) + 0.008, -1.035], [-slope * 0.3, 0, 0]));
    }

    // ---------------- ドアミラー (三角窓の後ろ、ドアの上端) ----------------
    {
      const m = mat4([0.79, 1.16, -0.82], [0, 0.08, 0]);
      B.add(rbox(0.17, 0.125, 0.085, 0.035, 4), paint, m, true);
      B.add(roundRect(0.15, 0.105, 0.03).translate(0, 0, 0.0435), mirrorGlass, m, true);
      B.add(rbox(0.06, 0.012, 0.06, 0.005).translate(0.035, -0.058, -0.03), amber, m, true);    // ミラーのウインカー
      B.add(rbox(0.08, 0.04, 0.07, 0.015), plastic, mat4([0.71, 1.10, -0.82], [0, 0.05, -0.15]), true);
    }

    // ---------------- 屋根のアンテナ ----------------
    B.add(new THREE.CylinderGeometry(0.004, 0.006, 0.16, 8), black, mat4([0, 1.83, 1.47], [-1.0, 0, 0]));
    B.add(rbox(0.04, 0.02, 0.06, 0.008), black, mat4([0, 1.795, 1.40]));

    // ---------------- リア ----------------
    {
      const zr = Z_DECK + 0.002;
      // ルーフスポイラー (リアゲートの上端に ボディ色の庇) とハイマウントストップランプ
      const sp = extrudeZY([[1.70, roofY(1.70) - 0.004], [1.735, roofY(1.735) + 0.002], [1.78, 1.748], [1.79, 1.734], [1.77, 1.722], [1.735, 1.722]], -0.5, 0.5, 0.006);
      B.add(sp, paint);
      B.add(new THREE.BoxGeometry(0.4, 0.01, 0.012), this.tailLamp, mat4([0, 1.734, 1.776]));
      // 縦長のテールランプ (ゲートの両脇。黒い枠 + 赤 + 白い後退灯 + 橙のウインカー)
      const lamp = (y0: number, y1: number, inset: number): V2[] => {
        const ox = (y: number) => 0.668 - 0.045 * (y - 1.06) / 0.5 - inset;
        return roundPoly([[0.525 + inset, y0 + inset], [ox(y0), y0 + inset], [ox(y1), y1 - inset], [0.535 + inset, y1 - inset]], 0.025);
      };
      const flat = (poly: V2[], m: THREE.Material, z: number) => B.add(orient(new THREE.ShapeGeometry(new THREE.Shape(poly.map(([x, y]) => new THREE.Vector2(x, y)))), v3(0, 0, 1)).translate(0, 0, z), m, undefined, true);
      flat(lamp(1.07, 1.56, 0), housing, zr);
      flat(lamp(1.31, 1.56, 0.012), this.tailLamp, zr + 0.003);
      flat(lamp(1.20, 1.30, 0.012), amber, zr + 0.003);
      flat(lamp(1.07, 1.19, 0.012), reverse, zr + 0.003);
      for (const y of [1.36, 1.42, 1.48]) B.add(new THREE.BoxGeometry(0.09, 0.006, 0.004), this.tailLamp, mat4([0.588, y, zr + 0.006]), true);
      flat(lamp(1.07, 1.56, 0), lens, zr + 0.008);
      // ゲートの取っ手まわりの メッキ (ガラスの下)
      B.add(rbox(0.5, 0.03, 0.01, 0.006), chrome, mat4([0, 1.13, zr + 0.004]));
      B.add(rbox(0.16, 0.035, 0.012, 0.008), black, mat4([0, 1.085, zr + 0.002]));
      // リアワイパー
      B.add(new THREE.BoxGeometry(0.42, 0.012, 0.012), black, mat4([0.17, 1.27, zr + 0.012], [0, 0, 0.35]));
      B.add(rbox(0.05, 0.05, 0.03, 0.012), black, mat4([0, 1.21, zr + 0.01]));
      // リアバンパー: 下の黒い部分、反射板、リアフォグ
      const rear = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, dz = 0.002, both = false) => {
        B.add(geo, m, mat4([x, y, Z_REAR + dz]));
        if (both) B.add(geo.clone(), m, mat4([-x, y, Z_REAR + dz]));
      };
      B.add(rbox(1.1, 0.05, 0.08, 0.015), plastic, mat4([0, 0.31, Z_REAR - 0.03]));
      rear(roundRect(0.1, 0.03, 0.012), reflector, 0.52, 0.43, 0.002, true);
      rear(roundRect(0.06, 0.03, 0.012), this.tailLamp, -0.32, 0.38, 0.003);
      // 排気管 (バンパーの下に 下向きに少し見える)
      B.add(new THREE.CylinderGeometry(0.025, 0.025, 0.12, 14, 1, true).rotateX(Math.PI / 2 + 0.25), steel, mat4([0.33, 0.235, Z_REAR - 0.07]));
    }
    B.build(this.group);
    for (const m of this.group.children) {
      if (!(m instanceof THREE.Mesh)) continue;
      m.geometry.computeBoundingBox();
      const bb = m.geometry.boundingBox!;
      if ((bb.min.z + bb.max.z) / 2 < Z_FRONT + 0.4) this.frontParts.push(m);
    }

    // ---------------- 外から見える室内 ----------------
    {
      const I = new Batcher();
      const floor = new THREE.MeshStandardMaterial({ color: 0x1b1c1e, roughness: 1 });
      const fabric = new THREE.MeshStandardMaterial({ color: 0x3a3a3c, roughness: 0.95, emissive: 0x111112, emissiveIntensity: 0.5 });
      const dash = new THREE.MeshStandardMaterial({ color: 0x26272a, roughness: 0.8 });
      const panel = new THREE.MeshStandardMaterial({ color: 0x55534f, roughness: 0.9, side: THREE.DoubleSide });
      I.add(new THREE.BoxGeometry(1.36, 0.04, 2.6), floor, mat4([0, 0.40, 0.42]));
      I.add(rbox(1.36, 0.28, 0.42, 0.06), dash, mat4([0, 0.90, -0.92], [-0.25, 0, 0]));
      I.add(rbox(1.3, 0.3, 0.2, 0.05), dash, mat4([0, 0.65, -0.86]));
      // 前席 (左右の独立した背もたれ) と 後席 (長いベンチ)
      for (const x of [-0.33, 0.33]) {
        I.add(rbox(0.5, 0.14, 0.5, 0.05), fabric, mat4([x, 0.66, -0.02]));
        I.add(rbox(0.5, 0.66, 0.13, 0.06), fabric, mat4([x, 1.02, 0.26], [0.18, 0, 0]));
        I.add(rbox(0.26, 0.17, 0.11, 0.04), fabric, mat4([x, 1.44, 0.33], [0.1, 0, 0]));
        I.add(rbox(0.26, 0.17, 0.11, 0.04), fabric, mat4([x * 0.95, 1.34, 1.38], [0.1, 0, 0]));
      }
      I.add(rbox(1.28, 0.14, 0.52, 0.05), fabric, mat4([0, 0.64, 1.0]));
      I.add(rbox(1.28, 0.62, 0.14, 0.06), fabric, mat4([0, 0.95, 1.31], [0.16, 0, 0]));
      // 内張り (左右の 窓の下)
      for (const s of [-1, 1]) I.add(new THREE.PlaneGeometry(2.62, 0.62).rotateY(Math.PI / 2), panel, mat4([s * 0.685, 0.72, 0.38]));
      I.add(new THREE.PlaneGeometry(1.36, 0.66), panel, mat4([0, 0.72, Z_DECK - 0.02]));
      I.build(this.interior, false);
      this.group.add(this.interior);
    }

    // ---------------- ホイール ----------------
    const wheel = this.buildWheel(R_W, 0.0775);
    for (const az of [AXLE_F, AXLE_R]) {
      for (const s of [-1, 1]) {
        const pivot = new THREE.Group();
        pivot.position.set(s * WHEEL_X, R_W, az);
        const side = new THREE.Group(); side.scale.x = s;
        const spin = new THREE.Group();
        for (const m of wheel.spinning) spin.add(m.clone());
        for (const m of wheel.fixed) side.add(m.clone());
        side.add(spin); pivot.add(side);
        this.wheels.add(pivot);
        if (az === AXLE_F) this.wheelPivots.push(pivot);
        this.wheelSpins.push(spin);
      }
    }
  }

  /** ホイール: 14 インチの鉄ホイール + 銀色のフルキャップ (細いスリットが放射状に並ぶ) */
  private buildWheel(R: number, hw: number) {
    const rim = 0.178;
    const tireTex = (() => {
      const { c, ctx } = makeCanvas(256, 32);
      const rnd = mulberry32(23);
      ctx.fillStyle = '#1b1b1c'; ctx.fillRect(0, 0, 256, 32);
      for (let i = 0; i < 64; i++) { ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(i * 4, 4 + (i % 2) * 6, 2, 10); }
      for (let i = 0; i < 400; i++) { ctx.fillStyle = `rgba(255,255,255,${rnd() * 0.04})`; ctx.fillRect(rnd() * 256, rnd() * 32, 2, 2); }
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1, 6);
      return t;
    })();
    const rubberM = new THREE.MeshStandardMaterial({ color: 0xffffff, map: tireTex, roughness: 0.92 });
    const capMat = new THREE.MeshStandardMaterial({ color: 0xb9bec4, roughness: 0.28, metalness: 0.75 });
    const steelBlack = new THREE.MeshStandardMaterial({ color: 0x1c1d20, roughness: 0.6, metalness: 0.4, side: THREE.DoubleSide });
    const disc = new THREE.MeshStandardMaterial({ color: 0x5b5d60, roughness: 0.4, metalness: 0.85 });
    this.envMats.push(capMat, disc);

    // タイヤ: 扁平率 65 (厚いサイドウォール)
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
    const xo = hw * 0.8;
    // キャップ: 円盤に 14 本の細いスリット (外周寄り) と 中央の丸い膨らみ。皿のように中央が少し出る
    const shape = new THREE.Shape(); shape.absarc(0, 0, rim + 0.004, 0, Math.PI * 2, false);
    for (let k = 0; k < 14; k++) {
      const a = (k / 14) * Math.PI * 2, r0 = 0.105, r1 = 0.158, w0 = 0.07, w1 = 0.1;
      const pts: V2[] = [[Math.cos(a - w0) * r0, Math.sin(a - w0) * r0], [Math.cos(a - w1 + 0.02) * r1, Math.sin(a - w1 + 0.02) * r1], [Math.cos(a + w1 - 0.02) * r1, Math.sin(a + w1 - 0.02) * r1], [Math.cos(a + w0) * r0, Math.sin(a + w0) * r0]];
      const rp = roundPoly(pts, 0.008);
      const h = new THREE.Path();
      rp.forEach(([x, y], i) => (i ? h.lineTo(x, y) : h.moveTo(x, y)));
      h.closePath();
      shape.holes.push(h);
    }
    const face = new THREE.ExtrudeGeometry(shape, { depth: 0.008, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 1, curveSegments: 28 });
    face.rotateY(Math.PI / 2);
    {
      const p = face.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) { const r = Math.hypot(p.getY(i), p.getZ(i)); p.setX(i, p.getX(i) + xo - 0.012 + (1 - (r / rim) ** 2) * 0.022); }
      face.computeVertexNormals();
    }
    const clean = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal') n.deleteAttribute(k); return n; };
    add(mergeGeometries([clean(face), clean(new THREE.TorusGeometry(rim + 0.002, 0.006, 8, 48).rotateY(Math.PI / 2).translate(xo - 0.006, 0, 0))])!, capMat);
    add(new THREE.CylinderGeometry(0.045, 0.05, 0.016, 24).rotateZ(Math.PI / 2).translate(xo + 0.022, 0, 0), capMat);   // 中央の膨らみ
    // スリットの奥 (黒い鉄ホイール)
    add(new THREE.CircleGeometry(rim - 0.004, 36).rotateY(Math.PI / 2).translate(xo - 0.03, 0, 0), steelBlack);
    add(new THREE.CylinderGeometry(rim - 0.01, rim - 0.01, hw * 1.4, 36, 1, true).rotateZ(Math.PI / 2), steelBlack);
    add(new THREE.CylinderGeometry(0.11, 0.11, 0.02, 28).rotateZ(Math.PI / 2).translate(-0.03, 0, 0), disc);
    return { spinning, fixed: [] as THREE.Mesh[] };
  }

  setEnvMap(tex: THREE.Texture | null) {
    for (const m of this.envMats) { m.envMap = tex; m.envMapIntensity = m.transparent ? 1.4 : 1; m.needsUpdate = true; }
  }

  setCockpitView(v: boolean) {
    for (const m of this.frontParts) m.visible = !v;
    this.interior.visible = !v;
    this.glass.opacity = v ? 0.12 : 0.5;
  }

  setLights(head: boolean, brake: number) {
    this.headLamp.emissiveIntensity = head ? 1.7 : 0;
    this.drl.emissiveIntensity = head ? 1.5 : 0.8;
    this.tailLamp.emissiveIntensity = 0.08 + (head ? 0.7 : 0) + brake * 2.2;
  }

  update(dt: number, vf: number, delta: number) {
    this.spin -= (vf / R_W) * dt;
    this.spin %= Math.PI * 2;
    for (const s of this.wheelSpins) s.rotation.x = this.spin;
    for (const p of this.wheelPivots) p.rotation.y = -delta;
  }
}

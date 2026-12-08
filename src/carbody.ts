/**
 * 外装 (90年代の国産4WDスポーツクーペ。R33 GT-R の雰囲気をイメージ。エンブレム・ロゴ類は入れない)
 *
 * 寸法: 全長 4.68m / 全幅 1.78m / 全高 1.36m、ホイールベース 2.70m、245/45R17
 * 車ローカル座標: x=右, y=上 (地面=0), z=後ろ (前方は -z)。原点は重心 (前軸 z=-1.25 / 後軸 z=+1.45)
 *
 * 作り方
 * - 下半身 (バンパー・フェンダー・ドア・ボンネット・トランク) は z 方向に並べた断面を
 *   Catmull-Rom で滑らかにつないだロフト面。断面形状は数表 (z → 幅や高さ) を単調3次補間して作る
 * - ホイールアーチは側面の面を円で抜き、境界の頂点を円周に吸着させて滑らかにする
 * - キャビン (ガラス・ピラー・ルーフ) も同じ方法のロフト面で、面ごとにガラス/塗装/黒モールを塗り分ける
 * - ヘッドライト・グリル・バンパー開口は面を実際に抜いて奥行きのある凹みにし、中にレンズ・反射板・桟などを置く
 * - 見切り線・ウインカーなどは車体表面に沿わせたデカール (表面から数mm浮かせたメッシュ)
 * - 静的部品は材質ごとに結合 (ドローコール削減)。ホイールだけ回転・操舵のため別オブジェクト
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeCanvas, mulberry32 } from './textures';
import { type V2, v3, table, makeProfile, mirrorX, pointInPoly, roundPoly, nearestOnPoly, orient, polyPatch, polyWall, extrudeZY, rbox, roundRect, mat4, Batcher, type BodyLike } from './body-kit';

export const AXLE_F = -1.25;
export const AXLE_R = 1.45;
export const WHEEL_X = 0.745;
export const WHEEL_RADIUS = 0.326;
const ARCH_R = 0.372;
const ARCH_Y = WHEEL_RADIUS;
const Z_COWL = -0.86;     // ボンネット後端 = フロントガラス下端
const Z_DECK = 1.75;      // リアガラス下端 = トランク前端
const Z_FRONT = -2.22;
const Z_REAR = 2.46;

// ---------------------------------------------------------------- 断面の数表

//            z     床下  ロッカー 最大幅 その高さ 肩幅  肩高さ 上面中央
const LOWER = table([
  [-2.22, 0.20, 0.60, 0.70, 0.40, 0.66, 0.52, 0.58],
  [-2.19, 0.16, 0.72, 0.80, 0.42, 0.77, 0.58, 0.645],
  [-2.14, 0.14, 0.77, 0.845, 0.44, 0.81, 0.63, 0.69],
  [-2.05, 0.13, 0.80, 0.87, 0.46, 0.835, 0.67, 0.725],
  [-1.90, 0.13, 0.81, 0.88, 0.48, 0.845, 0.71, 0.775],
  [-1.25, 0.13, 0.815, 0.89, 0.50, 0.85, 0.80, 0.855],
  [-0.95, 0.135, 0.805, 0.88, 0.51, 0.84, 0.835, 0.885],
  [-0.86, 0.14, 0.80, 0.875, 0.515, 0.835, 0.855, 0.90],
  [-0.40, 0.14, 0.79, 0.865, 0.53, 0.825, 0.885, 0.935],
  [0.40, 0.14, 0.785, 0.86, 0.54, 0.82, 0.905, 0.955],
  [0.95, 0.145, 0.795, 0.87, 0.55, 0.83, 0.92, 0.97],
  [1.45, 0.15, 0.815, 0.89, 0.56, 0.85, 0.94, 0.985],
  [1.75, 0.16, 0.815, 0.885, 0.57, 0.85, 0.945, 0.99],
  [2.10, 0.19, 0.80, 0.87, 0.58, 0.835, 0.94, 0.995],
  [2.32, 0.24, 0.76, 0.83, 0.58, 0.80, 0.92, 0.975],
  [2.42, 0.29, 0.70, 0.77, 0.58, 0.745, 0.88, 0.935],
  [2.46, 0.33, 0.64, 0.71, 0.57, 0.69, 0.845, 0.895],
]);
//            z    ルーフ中央 ルーフ端の幅 端の下がり
const CABIN = table([
  [-0.86, 0.90, 0.715, 0.025],
  [-0.50, 1.10, 0.695, 0.035],
  [-0.14, 1.285, 0.655, 0.045],
  [0.10, 1.335, 0.645, 0.045],
  [0.50, 1.355, 0.64, 0.045],
  [0.95, 1.34, 0.63, 0.045],
  [1.10, 1.30, 0.62, 0.042],
  [1.40, 1.16, 0.615, 0.035],
  [1.75, 0.995, 0.61, 0.015],
]);

const { lowerRing, cabinRing, LOWER_COUNTS, sideX, topY, sidePoint, topPoint, sideDecal, topDecal, surfaceLine, surfaceGrid, seamCap } = makeProfile(LOWER, CABIN);

// ---------------------------------------------------------------- フロントの開口 (上面 x,z の輪郭。右側)

/** ヘッドライト: 内側が高く、外側へ行くほど細くフェンダーへ回り込む */
const HL_OUT = roundPoly([
  [0.33, -2.208], [0.52, -2.199], [0.68, -2.17], [0.762, -2.104], [0.785, -2.025], [0.765, -1.98], [0.56, -2.031], [0.366, -2.083],
], 0.022);
/** グリル: ヘッドライトの間の横長の開口 (左右対称) */
const GR_OUT = roundPoly([[-0.302, -2.212], [0.302, -2.212], [0.336, -2.095], [-0.336, -2.095]], 0.014);
const NOSE_Z = -1.92;     // これより前の上面を細かい格子にして開口を抜く
/** バンパー正面 (x,y) の開口: 中央の大開口 (インタークーラー) と左右のブレーキダクト */
const INTAKE = roundPoly([[-0.42, 0.243], [0.42, 0.243], [0.395, 0.45], [-0.395, 0.45]], 0.045);
const DUCT_R = roundPoly([[0.478, 0.268], [0.57, 0.268], [0.64, 0.335], [0.64, 0.425], [0.478, 0.425]], 0.022);
const DUCT_L = DUCT_R.map(([x, y]): V2 => [-x, y]).reverse();
const BUMPER_HOLES = [INTAKE, DUCT_R, DUCT_L];

// ======================================================================

export class CarBody implements BodyLike {
  readonly cowlZ = Z_COWL;
  /** 車体 (ロール・ピッチする側に入れる) */
  readonly group = new THREE.Group();
  /** ホイール (車体の傾きとは独立。carRoot に入れる) */
  readonly wheels = new THREE.Group();

  private wheelPivots: THREE.Group[] = [];
  private wheelSpins: THREE.Group[] = [];
  private spin = 0;
  private envMats: THREE.MeshStandardMaterial[] = [];
  private headLamp: THREE.MeshStandardMaterial;
  private fogLamp: THREE.MeshStandardMaterial;
  private hlBack: THREE.MeshStandardMaterial;
  private tailLamp: THREE.MeshStandardMaterial;
  private frontParts: THREE.Mesh[] = [];

  constructor() {
    const B = new Batcher();

    // ---------------- 材質 ----------------
    const paint = new THREE.MeshPhysicalMaterial({ color: 0x1b47a6, metalness: 0.45, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.06 });
    const under = new THREE.MeshStandardMaterial({ color: 0x101113, roughness: 0.9 });
    const trim = new THREE.MeshStandardMaterial({ color: 0x0b0c0d, roughness: 0.45, side: THREE.DoubleSide });   // 窓まわりの黒モール
    const black = new THREE.MeshStandardMaterial({ color: 0x08090a, roughness: 0.7 });
    const plastic = new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.6 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x0d1418, roughness: 0.04, metalness: 0.2, transparent: true, opacity: 0.55, depthWrite: false });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xc9ced4, roughness: 0.12, metalness: 1 });
    const darkChrome = new THREE.MeshStandardMaterial({ color: 0x55595f, roughness: 0.25, metalness: 0.9 });
    this.headLamp = new THREE.MeshStandardMaterial({ color: 0xa7afb7, roughness: 0.16, metalness: 0.95, emissive: 0xfff3dc, emissiveIntensity: 0 });
    this.fogLamp = new THREE.MeshStandardMaterial({ color: 0x39434b, roughness: 0.04, metalness: 0.7, emissive: 0xfff0c8, emissiveIntensity: 0 });
    this.hlBack = new THREE.MeshStandardMaterial({ color: 0x8f979f, roughness: 0.22, metalness: 0.95, emissive: 0xfff3dc, emissiveIntensity: 0 });
    this.tailLamp = new THREE.MeshStandardMaterial({ color: 0xa3140f, roughness: 0.18, metalness: 0.1, emissive: 0xff1a0e, emissiveIntensity: 0.06 });
    const lens = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.02, metalness: 0, transparent: true, opacity: 0.18, depthWrite: false });
    const amber = new THREE.MeshStandardMaterial({ color: 0xd8780e, roughness: 0.2, emissive: 0x5a2600, emissiveIntensity: 0.3 });
    const plate = new THREE.MeshStandardMaterial({ color: 0xd9d9d2, roughness: 0.5 });
    this.envMats.push(paint, glass, chrome, darkChrome, this.headLamp, this.hlBack, this.fogLamp, lens, this.tailLamp);

    // ---------------- 下半身 (ロフト) ----------------
    {
      const stations: number[] = [];
      for (let z = Z_FRONT; z < Z_REAR - 1e-6; z += z < NOSE_Z ? 0.01 : 0.02) stations.push(z);
      stations.push(Z_REAR);
      // カウルとデッキの位置に必ず断面を置く (継ぎ目をふさぐ帯と ぴったり合わせる)
      for (const zz of [Z_COWL, Z_DECK]) if (!stations.some((q) => Math.abs(q - zz) < 1e-4)) stations.push(zz);
      stations.sort((a, b) => a - b);
      const rings = stations.map((z) => lowerRing(z));
      const W = rings[0].pts.length;        // 1周の頂点数 (始点と終点は同じ位置)
      const pos: number[] = [];
      rings.forEach((r, i) => r.pts.forEach(([x, y]) => pos.push(x, y, stations[i])));
      const vid = (i: number, j: number) => i * W + j;
      const segOf = (j: number) => { const s = rings[0].seg[j]; return s < 8 ? s : 15 - s; };   // 左右対称な区間番号
      // ノーズ上面の開口 (ヘッドライト・グリル): 輪郭の近くにある内側の頂点を輪郭上へ吸着 → 重心が内側の面を抜く
      const cuts = [HL_OUT, GR_OUT];
      const inCut = (x: number, z: number) => cuts.some((c) => pointInPoly(c === GR_OUT ? x : Math.abs(x), z, c));
      for (let i = 0; stations[i] < NOSE_Z; i++) {
        for (let j = 0; j < W; j++) {
          if (segOf(j) < 5) continue;
          const v = vid(i, j), x = pos[v * 3], z = pos[v * 3 + 2], sx = x < 0 ? -1 : 1;
          for (const c of cuts) {
            const lx = c === GR_OUT ? x : Math.abs(x);
            if (!pointInPoly(lx, z, c)) continue;
            const [nx, nz, d] = nearestOnPoly(lx, z, c);
            if (d > 0.03) continue;                                  // 深く内側の頂点は面ごと消えるのでそのまま
            const wx = c === GR_OUT ? nx : nx * sx;
            pos[v * 3] = wx; pos[v * 3 + 2] = nz; pos[v * 3 + 1] = topY(nz, Math.abs(wx));
          }
        }
      }
      const paintIdx: number[] = [], underIdx: number[] = [];
      const used = new Uint8Array(stations.length * W);
      const inArch = (z: number, y: number) => Math.min(Math.hypot(z - AXLE_F, y - ARCH_Y), Math.hypot(z - AXLE_R, y - ARCH_Y)) < ARCH_R;
      for (let i = 0; i < stations.length - 1; i++) {
        for (let j = 0; j < W - 1; j++) {
          const s = segOf(j);
          const a = vid(i, j), b = vid(i, j + 1), c = vid(i + 1, j + 1), d = vid(i + 1, j);
          const zc = (stations[i] + stations[i + 1]) / 2;
          const yc = (pos[a * 3 + 1] + pos[b * 3 + 1] + pos[c * 3 + 1] + pos[d * 3 + 1]) / 4;
          if (s >= 6 && zc > Z_COWL && zc < Z_DECK) continue;      // キャビン部分は上面なし (キャビン側で覆う)
          if (s <= 5 && inArch(zc, yc)) continue;                  // ホイールアーチ
          if (s >= 5 && zc < NOSE_Z) {
            // 三角形ごとに判定。対角線は残る三角形が多い方 (開口のすき間の細い塗装面を残す)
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
      // アーチの縁: 円の内側に残った頂点を円周へ吸着させる (ギザギザを消す)
      for (let v = 0; v < used.length; v++) {
        if (!used[v]) continue;
        const z = pos[v * 3 + 2], y = pos[v * 3 + 1], j = v % W;
        if (segOf(j) > 6) continue;
        for (const az of [AXLE_F, AXLE_R]) {
          const dz = z - az, dy = y - ARCH_Y, d = Math.hypot(dz, dy);
          if (d < ARCH_R && d > 1e-4) { pos[v * 3 + 2] = az + (dz / d) * ARCH_R; pos[v * 3 + 1] = ARCH_Y + (dy / d) * ARCH_R; }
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

      // バンパー正面: 断面の輪郭を、開口 (中央の大開口・左右のダクト) を抜いた平面で閉じる
      {
        const outline = lowerRing(Z_FRONT).pts.slice(0, -1);
        const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
        for (const h of BUMPER_HOLES) shape.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
        const cg = new THREE.ShapeGeometry(shape);
        orient(cg, v3(0, 0, -1));
        cg.translate(0, 0, Z_FRONT);
        B.add(cg, paint);
      }
      // テールパネル: 中心からの扇で閉じる。角はロフトの丸みで出ている
      for (const [z, sgn] of [[Z_REAR, 1]] as [number, number][]) {
        const ring = lowerRing(z).pts;
        const cy = ring.reduce((a, p) => a + p[1], 0) / ring.length;
        const cp: number[] = [];
        for (let j = 0; j < ring.length - 1; j++) {
          const p = ring[j], q = ring[j + 1];
          if (sgn < 0) cp.push(0, cy, z, q[0], q[1], z, p[0], p[1], z);
          else cp.push(0, cy, z, p[0], p[1], z, q[0], q[1], z);
        }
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
      const W = rings[0].pts.length, rows = W - 1, halfRows = rows / 2;   // 34 行 (左右 17 ずつ)
      // 後ろ寄りの側面は格子を斜めにずらす → リアクォーターガラス後端の斜めの線がギザギザにならない
      const Q_SLANT = 0.3, Q_MID = 1.27;
      const slant = (z: number) => Q_SLANT * THREE.MathUtils.smoothstep(z, 1.0, 1.25);
      const pos: number[] = [];
      rings.forEach((r, i) => r.pts.forEach(([x, y], j) => {
        const jj = j <= halfRows ? j : rows - j;          // 右側基準の頂点行 (0=ベルト .. 8=ルーフ端)
        const k = slant(stations[i]);
        if (jj <= 8 && k > 0) {
          const z2 = stations[i] - k * (jj / 8 - 0.5);
          const p = cabinRing(z2).pts[j];
          pos.push(p[0], p[1], z2);
        } else pos.push(x, y, stations[i]);
      }));
      const Z_WS = -0.14, Z_RW = 1.0;      // フロントガラス上端 / リアガラス上端
      const idx = { paint: [] as number[], trim: [] as number[], glass: [] as number[] };
      for (let i = 0; i < stations.length - 1; i++) {
        const zc = (stations[i] + stations[i + 1]) / 2;
        for (let r = 0; r < rows; r++) {
          const rr = r < halfRows ? r : rows - 1 - r;        // 右側基準の行番号 (0=ベルト .. 7=窓枠上, 8=ルーフ端 .. 16=中央)
          let k: keyof typeof idx = 'paint';
          if (rr < 8) {
            const f = (rr + 0.5) / 8;
            if (rr === 0 || rr === 7) k = 'trim';
            else if (zc < -0.8) k = 'trim';
            else if (zc < 0.865) k = 'glass';                // ドアガラス
            else if (zc < 0.935) k = 'trim';                 // Bピラー
            else if (zc < Q_MID) k = 'glass';                 // リアクォーターガラス (後端は格子ごと斜め)
            else k = 'paint';                                // Cピラー
          } else if (rr === 8) {
            k = 'paint';                                     // A/Cピラーとルーフの縁
          } else if (zc < -0.84) k = 'trim';
          else if (zc < Z_WS - 0.025) k = 'glass';           // フロントガラス
          else if (zc < Z_WS) k = 'trim';
          else if (zc < Z_RW) k = 'paint';                   // ルーフ
          else if (zc < Z_RW + 0.025) k = 'trim';
          else if (zc < Z_DECK - 0.03) k = 'glass';          // リアガラス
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
      // 同じ面を裏側から内張り色で描く → 車内から見たルーフ・ピラーの内側になる
      const inner = new THREE.BufferGeometry();
      inner.setAttribute('position', all.getAttribute('position'));
      inner.setAttribute('normal', all.getAttribute('normal'));
      inner.setIndex(idx.paint);
      const im = new THREE.Mesh(inner, new THREE.MeshStandardMaterial({ color: 0x8e8b85, roughness: 0.95, side: THREE.BackSide, emissive: 0x8e8b85, emissiveIntensity: 0.12 }));
      im.receiveShadow = true;
      this.group.add(im);
      const gg = new THREE.BufferGeometry();
      gg.setAttribute('position', all.getAttribute('position'));
      gg.setAttribute('normal', all.getAttribute('normal'));
      gg.setIndex(idx.glass);
      const gm = new THREE.Mesh(gg, glass);      // 片面: 外からは濃いガラス、車内からは見えない (車内側は cockpit の薄いガラス)
      gm.renderOrder = 6;
      this.group.add(gm);
    }

    // ---------------- ホイールハウス ----------------
    for (const az of [AXLE_F, AXLE_R]) {
      const well = new THREE.CylinderGeometry(ARCH_R + 0.01, ARCH_R + 0.01, 0.32, 28, 1, true, -0.45, Math.PI + 0.9);   // 上側だけ
      well.rotateZ(Math.PI / 2);
      for (const s of [-1, 1]) {
        const m = new THREE.Mesh(well, new THREE.MeshStandardMaterial({ color: 0x0c0c0d, roughness: 1, side: THREE.DoubleSide }));
        m.position.set(s * 0.71, ARCH_Y, az); m.receiveShadow = true;
        this.group.add(m);
        const disc = new THREE.Mesh(new THREE.CircleGeometry(ARCH_R + 0.01, 24, 0, Math.PI), new THREE.MeshStandardMaterial({ color: 0x0c0c0d, roughness: 1, side: THREE.DoubleSide }));
        disc.rotation.y = s * Math.PI / 2; disc.rotation.z = 0;
        disc.position.set(s * 0.55, ARCH_Y, az);
        this.group.add(disc);
      }
    }
    // アーチのフチ (ブリスターフェンダーの耳)
    for (const az of [AXLE_F, AXLE_R]) {
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k <= 40; k++) {
        const a = (-14 + (k / 40) * 208) * (Math.PI / 180);
        const z = az + Math.cos(a) * (ARCH_R + 0.004), y = ARCH_Y + Math.sin(a) * (ARCH_R + 0.004);
        pts.push(v3(sideX(z, y) - 0.004, y, z));
      }
      B.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 60, 0.013, 6, false), paint, undefined, true);
    }

    // ---------------- 見切り線 (ドア・ボンネット・トランク・バンパー) ----------------
    const seam = black, SW = 0.0045, SO = 0.0012;
    const sideSeams: V2[][] = [
      [[-0.845, 0.86], [-0.86, 0.6], [-0.85, 0.27]],                 // ドア前端
      [[0.875, 0.925], [0.885, 0.6], [0.87, 0.27]],                   // ドア後端
      [[-0.85, 0.27], [0.87, 0.27]],                                 // ドア下端
      [[-0.85, 0.235], [1.05, 0.235]],                               // サイドステップの段
      [[1.84, 0.58], [2.455, 0.58]],                                 // リアバンパー
      [[-1.64, 0.585], [-2.17, 0.585]],                              // フロントバンパー上端
    ];
    for (const s of sideSeams) B.add(surfaceLine(s, 'side', SW, SO), seam, undefined, true);
    const topSeams: V2[][] = [
      [[0, -2.075], [0.355, -2.075], [0.775, -1.965], [0.765, -1.6], [0.75, -1.2], [0.735, -0.9]],   // ボンネット
      [[0, 1.79], [0.7, 1.79], [0.7, 2.2], [0.66, 2.39], [0, 2.39]],                                 // トランク
    ];
    for (const s of topSeams) B.add(surfaceLine(s, 'top', SW, SO), seam, undefined, true);
    // ドアハンドル・サイドマーカー
    B.add(sideDecal(0.5, 0.64, 0.845, 0.872, 0.0015, 6, 2), black, undefined, true);
    B.add(sideDecal(0.515, 0.625, 0.85, 0.866, 0.004, 6, 2), darkChrome, undefined, true);
    B.add(sideDecal(-1.84, -1.74, 0.545, 0.567, 0.0015, 4, 2), amber, undefined, true);

    // ---------------- フロント ----------------
    // ヘッドライト・グリルはボンネット先端の面を実際に抜いて、奥行きのある凹みとして作る
    const cavity = new THREE.MeshStandardMaterial({ color: 0x060607, roughness: 0.95, side: THREE.DoubleSide });
    const housing = new THREE.MeshStandardMaterial({ color: 0x3d4248, roughness: 0.32, metalness: 0.75, side: THREE.DoubleSide });
    const grilleBar = new THREE.MeshStandardMaterial({ color: 0x1d1e21, roughness: 0.28, metalness: 0.55 });
    this.envMats.push(housing, grilleBar);
    const UP = v3(0, 1, 0);
    const closed = (poly: V2[]) => [...poly, poly[0]];
    /** 開口の奥へ沈める方向: その点の法線と開口全体の平均法線の中間 */
    const sinkDir = (x: number, z: number, avg: THREE.Vector3) => topPoint(x, z, 0).n.multiplyScalar(0.35).addScaledVector(avg, 0.65).normalize();
    const sinker = (avg: THREE.Vector3) => (x: number, z: number, d: number) => topPoint(x, z, 0).p.addScaledVector(sinkDir(x, z, avg), -d);
    /** 開口の外周の下に黒い縁 (塗装面との継ぎ目に隙間ができても車内が透けないように) */
    const flange = (poly: V2[], sink: (x: number, z: number, d: number) => THREE.Vector3) => {
      const cx = poly.reduce((a, p) => a + p[0], 0) / poly.length, cz = poly.reduce((a, p) => a + p[1], 0) / poly.length;
      return polyWall(poly, (x, z) => sink(x, z, 0.004), (x, z) => {
        const d = Math.hypot(x - cx, z - cz);
        // バンパー正面より前には出さない
        return sink(x + ((x - cx) / d) * 0.025, Math.max(z + ((z - cz) / d) * 0.025, Math.max(z, Z_FRONT + 0.006)), 0.004);
      });
    };

    // ヘッドライト (右側を作って左右反転)
    {
      const avg = topPoint(0.55, -2.1, 0).n;
      const sink = sinker(avg);
      const D = 0.055;
      B.add(polyWall(HL_OUT, (x, z) => sink(x, z, -0.001), (x, z) => sink(x, z, D)), housing, undefined, true);   // 側壁
      B.add(polyPatch(HL_OUT, (x, z) => sink(x, z, D), avg), this.hlBack, undefined, true);                    // 奥の反射面
      B.add(flange(HL_OUT, sink), cavity, undefined, true);
      // 透明レンズ (わずかに膨らませて映り込みを出す) と外周の黒い隙間
      B.add(polyPatch(HL_OUT, (x, z, t) => topPoint(x, z, 0.0012 + 0.0045 * (1 - t * t)).p, avg, 6), lens, undefined, true);
      B.add(surfaceLine(closed(HL_OUT), 'top', 0.007, 0.0016), black, undefined, true);
      // 上縁のガーニッシュ (レンズの内側)
      B.add(surfaceLine([[0.752, -1.995], [0.56, -2.043], [0.375, -2.094]], 'top', 0.016, -0.007), housing, undefined, true);
      const unit = (x: number, z: number, d: number, tilt = 0.35) => {
        const ax = sinkDir(x, z, avg).add(v3(0, 0, -tilt)).normalize();
        return new THREE.Matrix4().compose(sink(x, z, d), new THREE.Quaternion().setFromUnitVectors(UP, ax), v3(1, 1, 1));
      };
      {                                                   // 内側: プロジェクター (ロービーム)
        const m = unit(0.447, -2.14, 0.032);
        B.add(new THREE.CylinderGeometry(0.031, 0.034, 0.016, 28).translate(0, 0, 0), darkChrome, m, true);
        B.add(new THREE.TorusGeometry(0.037, 0.0035, 6, 28).rotateX(Math.PI / 2).translate(0, 0.009, 0), chrome, m, true);
        B.add(new THREE.SphereGeometry(0.029, 24, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.5, 1).translate(0, 0.008, 0), this.fogLamp, m, true);
      }
      {                                                   // 中央: リフレクター (ハイビーム) — 凹んだメッキの椀と電球
        const m = unit(0.6, -2.103, 0.01);
        const bowl = new THREE.SphereGeometry(0.043, 28, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, -0.55, 1);
        bowl.deleteAttribute('normal'); bowl.computeVertexNormals();
        B.add(bowl, this.headLamp, m, true);
        B.add(new THREE.TorusGeometry(0.044, 0.003, 6, 28).rotateX(Math.PI / 2), darkChrome, m, true);
        B.add(new THREE.SphereGeometry(0.008, 12, 8).translate(0, -0.013, 0), chrome, m, true);
      }
      // 外側: 車幅灯部 (仕切りと縦のカット)
      const zLo = (x: number) => -2.17 + (x - 0.68) * (0.066 / 0.082), zUp = (x: number) => -2.083 + (x - 0.366) * (0.103 / 0.399);
      B.add(surfaceLine([[0.693, zLo(0.693) + 0.006], [0.703, zUp(0.703) - 0.006]], 'top', 0.006, -0.004), housing, undefined, true);
      for (const x of [0.718, 0.733, 0.748]) B.add(surfaceLine([[x, zLo(x) + 0.012], [x + 0.006, zUp(x) - 0.014]], 'top', 0.0035, -0.03), chrome, undefined, true);
    }

    // グリル: 横長の開口に横桟
    {
      const avg = topPoint(0, -2.15, 0).n;
      const sink = sinker(avg);
      const D = 0.07;
      B.add(polyWall(GR_OUT, (x, z) => sink(x, z, -0.001), (x, z) => sink(x, z, D)), cavity);
      B.add(polyPatch(GR_OUT, (x, z) => sink(x, z, D), avg), cavity);
      B.add(flange(GR_OUT, sink), cavity);
      B.add(surfaceLine(closed(GR_OUT), 'top', 0.006, 0.0012), black);
      const z0 = -2.212, z1 = -2.095;
      for (const f of [0.2, 0.4, 0.6, 0.8]) {
        const z = z0 + (z1 - z0) * f, hw = 0.302 + 0.034 * f - 0.006;
        B.add(surfaceLine([[-hw, z], [hw, z]], 'top', 0.011, -0.013), grilleBar);
      }
      for (const x of [-0.16, 0.16]) B.add(surfaceLine([[x, z0 + 0.004], [x * 1.06, z1 - 0.004]], 'top', 0.007, -0.022), black);   // 縦の支え
    }

    // バンパーの開口: トンネル状の側壁と奥
    {
      for (const h of BUMPER_HOLES) {
        const depth = h === INTAKE ? 0.075 : 0.07;
        B.add(polyWall(h, (x, y) => v3(x, y, Z_FRONT + 0.001), (x, y) => v3(x, y, Z_FRONT + depth)), cavity);
        if (h !== INTAKE) {
          const back = new THREE.ShapeGeometry(new THREE.Shape(h.map(([x, y]) => new THREE.Vector2(x, y))));
          B.add(back.translate(0, 0, Z_FRONT + depth), cavity);
        }
      }
      for (const x of [0.508, 0.542, 0.576]) B.add(new THREE.BoxGeometry(0.005, 0.14, 0.05), plastic, mat4([x, 0.347, Z_FRONT + 0.03]), true);   // ダクトの縦フィン
      // 中央の奥にインタークーラーのコア (フィンの模様)
      const { c, ctx } = makeCanvas(64, 64);
      ctx.fillStyle = '#26282b'; ctx.fillRect(0, 0, 64, 64);
      for (let x = 0; x < 64; x += 2) { ctx.fillStyle = x % 4 ? '#3a3d41' : '#16171a'; ctx.fillRect(x, 0, 1, 64); }
      for (let y = 0; y < 64; y += 8) { ctx.fillStyle = '#55595e'; ctx.fillRect(0, y, 64, 3); ctx.fillStyle = '#0e0f10'; ctx.fillRect(0, y + 3, 64, 1); }
      const tex = new THREE.CanvasTexture(c);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(9, 9); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      const coreMat = new THREE.MeshStandardMaterial({ map: tex, color: 0xb0b4b8, roughness: 0.5, metalness: 0.6 });
      this.envMats.push(coreMat);
      const core = new THREE.ShapeGeometry(new THREE.Shape(INTAKE.map(([x, y]) => new THREE.Vector2(x, y))));
      orient(core, v3(0, 0, -1));
      const cm = new THREE.Mesh(core.translate(0, 0, Z_FRONT + 0.075), coreMat);
      this.group.add(cm);
    }

    // バンパー角のウインカー (正面〜側面に回り込む)
    {
      const y0 = 0.447, y1 = 0.49, e0 = sideX(Z_FRONT, y0) - 0.0015, e1 = sideX(Z_FRONT, y1) - 0.0015;   // 外側は角の丸みまで
      const sg = new THREE.ShapeGeometry(new THREE.Shape(roundPoly([[0.555, y0], [e0 - 0.002, y0], [e0, y0 + 0.004], [e1, y1 - 0.004], [e1 - 0.002, y1], [0.555, y1]], 0.006).map(([x, y]) => new THREE.Vector2(x, y))));
      orient(sg, v3(0, 0, -1));
      B.add(sg.translate(0, 0, Z_FRONT - 0.002), amber, undefined, true);
      B.add(sideDecal(Z_FRONT + 0.0002, -2.135, y0, y1, 0.002, 10, 3), amber, undefined, true);
    }

    // リップスポイラー: 正面の下で少し前に張り出す
    {
      const s = new THREE.Shape();
      const N = 24, X = 0.63;
      for (let i = 0; i <= N; i++) {
        const x = -X + (2 * X * i) / N, k = (x / X) ** 4;
        const z = Z_FRONT - 0.038 + 0.032 * k;
        i ? s.lineTo(x, -z) : s.moveTo(x, -z);
      }
      s.lineTo(X, -(Z_FRONT + 0.06)); s.lineTo(-X, -(Z_FRONT + 0.06)); s.closePath();
      const g = new THREE.ExtrudeGeometry(s, { depth: 0.016, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 1, curveSegments: 4 });
      g.rotateX(-Math.PI / 2);
      B.add(g, plastic, mat4([0, 0.188, 0]));
    }
    // カウルとワイパー
    B.add(new THREE.BoxGeometry(1.42, 0.015, 0.09), plastic, mat4([0, 0.893, -0.905], [-0.08, 0, 0]));
    for (const [x, a] of [[-0.22, 0.1], [0.33, 0.12]] as V2[]) {
      B.add(new THREE.BoxGeometry(0.6, 0.011, 0.011), black, mat4([x, 0.915, -0.885], [0.55, a, 0]));
      B.add(new THREE.BoxGeometry(0.56, 0.007, 0.018), black, mat4([x, 0.909, -0.878], [0.55, a, 0]));
    }

    // ---------------- ドアミラー ----------------
    {
      const housing = rbox(0.165, 0.098, 0.08, 0.036, 4);
      {                                                 // 前側をすぼめた空力形状
        const p = housing.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < p.count; i++) { const z = p.getZ(i); if (z < 0) { const k = 1 + (z / 0.04) * 0.18; p.setX(i, p.getX(i) * k); p.setY(i, p.getY(i) * k); } }
        housing.computeVertexNormals();
      }
      const m = mat4([0.93, 0.985, -0.6], [0, 0.16, 0]);
      B.add(housing, paint, m, true);
      B.add(roundRect(0.148, 0.082, 0.03).translate(0, 0, 0.0405), new THREE.MeshStandardMaterial({ color: 0x5a6672, roughness: 0.05, metalness: 1 }), m, true);
      B.add(rbox(0.11, 0.035, 0.065, 0.014), paint, mat4([0.84, 0.945, -0.625], [0, 0.16, -0.25]), true);
    }

    // ---------------- リア ----------------
    const rear = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, dz = 0.002, both = false) => {
      B.add(geo, m, mat4([x, y, Z_REAR + dz]));
      if (both) B.add(geo.clone(), m, mat4([-x, y, Z_REAR + dz]));
    };
    for (const x of [0.4, 0.575]) {                                                    // 丸型4灯テール
      rear(new THREE.CircleGeometry(0.064, 28), black, x, 0.745, 0.002, true);
      rear(new THREE.CircleGeometry(0.056, 28), this.tailLamp, x, 0.745, 0.004, true);
      rear(new THREE.TorusGeometry(0.06, 0.006, 8, 28), darkChrome, x, 0.745, 0.004, true);
      rear(new THREE.CircleGeometry(0.02, 16), this.tailLamp, x, 0.745, 0.012, true);
    }
    rear(roundRect(0.6, 0.075, 0.02), black, 0, 0.745);                               // ガーニッシュ
    rear(roundRect(0.5, 0.13, 0.02), black, 0, 0.49);                                 // ナンバー枠
    rear(roundRect(0.4, 0.1, 0.01), plate, 0, 0.49, 0.005);
    B.add(rbox(1.25, 0.05, 0.08, 0.012), plastic, mat4([0, 0.36, Z_REAR - 0.02]));    // ディフューザー
    B.add(new THREE.CylinderGeometry(0.046, 0.046, 0.14, 20, 1, true).rotateX(Math.PI / 2), chrome, mat4([0.5, 0.37, Z_REAR]));   // マフラー
    B.add(new THREE.CircleGeometry(0.04, 16), black, mat4([0.5, 0.37, Z_REAR + 0.05]));
    // リアウイング (翼断面 + 左右の支柱)
    const foil: V2[] = [[2.12, 1.125], [2.15, 1.143], [2.22, 1.152], [2.31, 1.154], [2.4, 1.153], [2.435, 1.157], [2.43, 1.141], [2.33, 1.128], [2.22, 1.116], [2.15, 1.112]];
    B.add(extrudeZY(foil, -0.71, 0.71, 0.006), paint);
    B.add(extrudeZY([[2.06, 0.98], [2.31, 0.98], [2.34, 1.125], [2.19, 1.118]], 0.59, 0.615, 0.004), paint, undefined, true);
    B.add(extrudeZY([[2.18, 1.148], [2.42, 1.151], [2.43, 1.156], [2.2, 1.153]], -0.2, 0.2), this.tailLamp);   // ハイマウントストップ

    // カウル (ボンネット後端) とデッキ (トランク前端) の継ぎ目: 下半身の上面とキャビンの間の隙間をふさぐ
    B.add(seamCap(Z_COWL), paint);
    B.add(seamCap(Z_DECK), paint);
    B.build(this.group);
    // 車内視点では見えない 前端 (ライト・グリル。ボンネットの線より下) — 車内では隠す (C8: 描画命令 約 9 回)
    for (const m of this.group.children) {
      if (!(m instanceof THREE.Mesh)) continue;
      m.geometry.computeBoundingBox();
      const bb = m.geometry.boundingBox!;
      if ((bb.min.z + bb.max.z) / 2 < Z_FRONT + 0.3) this.frontParts.push(m);
    }

    // ---------------- ホイール ----------------
    const wheel = this.buildWheel();
    for (const az of [AXLE_F, AXLE_R]) {
      for (const s of [-1, 1]) {
        const pivot = new THREE.Group();
        pivot.position.set(s * WHEEL_X, WHEEL_RADIUS, az);
        const side = new THREE.Group(); side.scale.x = s;            // 左は鏡像 (外側の面を外へ)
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

  private buildWheel() {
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
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xb8bcc2, roughness: 0.28, metalness: 0.85 });
    const rimInner = new THREE.MeshStandardMaterial({ color: 0x55585c, roughness: 0.5, metalness: 0.6, side: THREE.DoubleSide });
    const disc = new THREE.MeshStandardMaterial({ color: 0x6d6e70, roughness: 0.45, metalness: 0.8 });
    const caliper = new THREE.MeshStandardMaterial({ color: 0x9b1712, roughness: 0.4, metalness: 0.2 });
    this.envMats.push(rimMat, disc);

    // タイヤ: 断面を回転体に (x 方向が車軸)
    const prof: [number, number][] = [
      [0.212, -0.104], [0.236, -0.117], [0.27, -0.123], [0.3, -0.12], [0.318, -0.112], [0.325, -0.098], [0.326, -0.07],
      [0.326, 0.07], [0.325, 0.098], [0.318, 0.112], [0.3, 0.12], [0.27, 0.123], [0.236, 0.117], [0.212, 0.104],
    ];
    const tire = new THREE.LatheGeometry(prof.map(([r, h]) => new THREE.Vector2(r, h)), 48);
    tire.rotateZ(-Math.PI / 2);
    const spinning: THREE.Mesh[] = [];
    const add = (g: THREE.BufferGeometry, m: THREE.Material, list: THREE.Mesh[] = spinning) => {
      const mesh = new THREE.Mesh(g, m); mesh.castShadow = true; mesh.receiveShadow = true; list.push(mesh); return mesh;
    };
    add(tire, rubber);
    // ホイール (5本スポーク、外側ほど外へ張り出すコンケイブ形状)
    const rimParts: THREE.BufferGeometry[] = [];
    rimParts.push(new THREE.TorusGeometry(0.205, 0.009, 8, 40).rotateY(Math.PI / 2).translate(0.098, 0, 0));
    rimParts.push(new THREE.CylinderGeometry(0.2, 0.2, 0.012, 40, 1, true).rotateZ(Math.PI / 2).translate(0.09, 0, 0));
    const spokeShape = new THREE.Shape();
    spokeShape.moveTo(-0.019, 0.055); spokeShape.lineTo(0.019, 0.055); spokeShape.lineTo(0.033, 0.196); spokeShape.lineTo(-0.033, 0.196); spokeShape.closePath();
    const spoke = new THREE.ExtrudeGeometry(spokeShape, { depth: 0.016, bevelEnabled: true, bevelThickness: 0.005, bevelSize: 0.005, bevelSegments: 2, curveSegments: 2 });
    spoke.rotateY(Math.PI / 2);
    {
      const p = spoke.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) + 0.05 + ((p.getY(i) - 0.055) / 0.141) * 0.03);
    }
    for (let k = 0; k < 5; k++) rimParts.push(spoke.clone().rotateX((k * Math.PI * 2) / 5));
    rimParts.push(new THREE.CylinderGeometry(0.062, 0.066, 0.03, 24).rotateZ(Math.PI / 2).translate(0.065, 0, 0));
    rimParts.push(new THREE.CylinderGeometry(0.03, 0.03, 0.012, 20).rotateZ(Math.PI / 2).translate(0.084, 0, 0));
    for (let k = 0; k < 5; k++) {
      const a = (k + 0.5) * (Math.PI * 2) / 5;
      rimParts.push(new THREE.CylinderGeometry(0.009, 0.009, 0.016, 6).rotateZ(Math.PI / 2).translate(0.08, Math.cos(a) * 0.045, Math.sin(a) * 0.045));
    }
    add(mergeGeometries(rimParts.map((g) => { const n = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal') n.deleteAttribute(k); return n; }))!, rimMat);
    add(new THREE.CylinderGeometry(0.203, 0.203, 0.2, 40, 1, true).rotateZ(Math.PI / 2), rimInner);
    add(new THREE.CylinderGeometry(0.165, 0.165, 0.028, 36).rotateZ(Math.PI / 2).translate(-0.01, 0, 0), disc);
    // キャリパー (回らない)
    const fixed: THREE.Mesh[] = [];
    const cal = add(rbox(0.06, 0.15, 0.065, 0.018), caliper, fixed);
    cal.position.set(-0.005, 0.07, 0.13); cal.rotation.x = -0.5;
    return { spinning, fixed };
  }

  setEnvMap(tex: THREE.Texture | null) {
    for (const m of this.envMats) { m.envMap = tex; m.envMapIntensity = m.transparent ? 1.4 : 1; m.needsUpdate = true; }
  }

  /** ライト: head=前照灯/尾灯 点灯, brake=ブレーキ 0..1 */
  /** 車内視点: 運転席から見えない部品を描かない */
  setCockpitView(v: boolean) { for (const m of this.frontParts) m.visible = !v; }

  setLights(head: boolean, brake: number) {
    this.headLamp.emissiveIntensity = head ? 1.5 : 0;     // リフレクター
    this.hlBack.emissiveIntensity = head ? 0.7 : 0;      // 奥の反射面はほんのり
    this.fogLamp.emissiveIntensity = head ? 4 : 0;        // プロジェクターと電球がいちばん明るい
    this.tailLamp.emissiveIntensity = 0.06 + (head ? 0.7 : 0) + brake * 2.2;
  }

  /** ホイールの回転と操舵 */
  update(dt: number, vf: number, delta: number) {
    this.spin -= (vf / WHEEL_RADIUS) * dt;
    this.spin %= Math.PI * 2;
    for (const s of this.wheelSpins) s.rotation.x = this.spin;
    for (const p of this.wheelPivots) p.rotation.y = -delta;
  }
}

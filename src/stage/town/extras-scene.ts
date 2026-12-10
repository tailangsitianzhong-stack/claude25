/**
 * 追加の物 (C5) の描画: 歩行者天国 (石畳・ボラード・ベンチ・植え込み・入口のゲート・アーケード) と
 * モール (看板・塔の看板・生け垣・駐車場の 止まっている車)。
 *
 * 止まっている車は 千台を超えるので、ふだんは 箱の車 (車体 + 窓の箱、12 三角形) を 1 つの InstancedMesh で描く。
 * カメラの近く (40 m・16 台まで) だけは 走っている車と同じ 車の形 (traffic-scene) へ回す (nearCars)。
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeCanvas, mulberry32 } from '../../textures';
import { CAR_SPECS } from './car-types';
import { BOLLARD, type Extras, type Neon, type Sign, type StaticCar } from './extras';

/** traffic-scene に渡す 止まっている車 (路上駐車と同じ形) */
export interface LotCarDraw {
  id: number; kind: number; color: number; odo: number; v: number; brake: number; crashT: number; turn: null; next: null;
  x: number; y: number; z: number; heading: number; pitch: number; roll: number; side: 1;
}

const NEAR_D = 40, NEAR_N = 16;

type Part = { geo: THREE.BufferGeometry; color: number };
function parts(list: Part[]) {
  const geos = list.map(({ geo, color }) => {
    const g = geo.index ? geo.toNonIndexed() : geo;
    const c = new THREE.Color(color), n = g.getAttribute('position').count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    g.deleteAttribute('uv');
    return g;
  });
  return mergeGeometries(geos)!;
}
const bx = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const cyl = (r0: number, r1: number, h: number, y: number, seg = 8) => new THREE.CylinderGeometry(r1, r0, h, seg).translate(0, y + h / 2, 0);

/** 石畳 (御影石の 乱れ貼り、2 m で 1 枚) */
function stoneTexture(aniso: number) {
  const N = 256, { c, ctx: g } = makeCanvas(N, N), rnd = mulberry32(77);
  g.fillStyle = '#8d8a84'; g.fillRect(0, 0, N, N);
  const rows = 8, h = N / rows;
  for (let j = 0; j < rows; j++) {
    let x = (j % 2) * 20 - 20;
    while (x < N) {
      const w = 28 + rnd() * 30, v = 150 + rnd() * 50, t = rnd() * 14 - 7;
      g.fillStyle = `rgb(${v + t},${v - 2},${v - 8 - t})`;
      g.fillRect(x + 1.5, j * h + 1.5, w - 3, h - 3);
      for (let k = 0; k < 10; k++) { g.fillStyle = `rgba(0,0,0,${rnd() * 0.08})`; g.fillRect(x + rnd() * w, j * h + rnd() * h, 2, 2); }
      x += w;
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = aniso; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** 看板の絵 (白地の文字 / 色地の文字)。夜は 自分で光る */
function signTexture(s: { text: string; sub: string; color: string }, w: number, h: number, invert = false) {
  const H = 128, W = Math.max(128, Math.round(H * w / h / 16) * 16), { c, ctx: g } = makeCanvas(W, H);
  g.fillStyle = invert ? '#ffffff' : s.color; g.fillRect(0, 0, W, H);
  g.fillStyle = invert ? s.color : '#ffffff';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const big = s.sub ? H * 0.5 : H * 0.62;
  g.font = `bold ${big}px sans-serif`;
  const m = g.measureText(s.text).width, sx = Math.min(1, W * 0.92 / m);
  g.save(); g.translate(W / 2, s.sub ? H * 0.4 : H * 0.52); g.scale(sx, 1); g.fillText(s.text, 0, 0); g.restore();
  if (s.sub) { g.font = `bold ${H * 0.2}px sans-serif`; g.fillText(s.sub, W / 2, H * 0.82); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

/**
 * ネオンの絵 (2048×1024)。縦 8 種 = 左上 128×512 ずつ、横 16 種 = 512×128 ずつ (右上 2×4 と 下半分 4×4 の うち 16)。
 * 暗い地に光る文字・枠、または 白地の 行灯看板
 */
const NEON_V: [string, string][] = [['カラオケ', '#ff3fa4'], ['ラーメン', '#ffb000'], ['居酒屋', '#ff4b2b'], ['焼肉', '#ff6a00'], ['喫茶', '#58e0ff'], ['ホテル', '#b06bff'], ['麻雀', '#43ff7a'], ['書店', '#ffe14d']];
const NEON_H: [string, string, boolean][] = [
  ['BAR', '#ff3fa4', false], ['CAFE', '#58e0ff', false], ['GAME', '#43ff7a', false], ['寿司', '#ff4b2b', true], ['KARAOKE', '#ff3fa4', false], ['24H', '#ffe14d', false],
  ['ドラッグ', '#1aa34a', true], ['ラーメン', '#ffb000', false], ['シューズ', '#2f6bd8', true], ['時計 宝飾', '#ffd24d', false], ['PIZZA', '#ff6a00', false], ['映画館', '#b06bff', false],
  ['洋服', '#d81b60', true], ['BOOKS', '#ffe14d', false], ['SALE', '#ff2a2a', true], ['ホテル', '#b06bff', false],
];
const NA_W = 2048, NA_H = 1024;
/** 横の絵 i の 左上 (px) */
const hTile = (i: number): [number, number] => i < 8 ? [1024 + (i % 2) * 512, Math.floor(i / 2) * 128] : [((i - 8) % 4) * 512, 512 + Math.floor((i - 8) / 4) * 128];
function neonAtlas(aniso: number) {
  const { c, ctx: g } = makeCanvas(NA_W, NA_H);
  g.fillStyle = '#101216'; g.fillRect(0, 0, NA_W, NA_H);
  const glow = (col: string, blur: number) => { g.shadowColor = col; g.shadowBlur = blur; };
  g.textAlign = 'center'; g.textBaseline = 'middle';
  NEON_V.forEach(([t, col], i) => {
    const x = i * 128;
    g.fillStyle = '#15171c'; g.fillRect(x + 4, 4, 120, 504);
    glow(col, 14); g.strokeStyle = col; g.lineWidth = 5; g.strokeRect(x + 12, 12, 104, 488);
    const chars = [...t].map((ch) => (ch === 'ー' ? '｜' : ch)), n = chars.length, size = Math.min(84, 440 / n);
    g.font = `bold ${size}px sans-serif`;
    glow(col, 18);
    chars.forEach((ch, k) => { const y = 256 + (k - (n - 1) / 2) * size * 1.08; g.fillStyle = col; g.fillText(ch, x + 64, y); g.fillStyle = 'rgba(255,255,255,0.55)'; g.fillText(ch, x + 64, y); });
    g.shadowBlur = 0;
  });
  NEON_H.forEach(([t, col, box], i) => {
    const [x, y] = hTile(i);
    if (box) {                                                   // 行灯看板: 白地に色の文字
      g.fillStyle = '#f4f1e8'; g.fillRect(x + 4, y + 4, 504, 120);
      g.fillStyle = col; g.fillRect(x + 4, y + 4, 504, 12); g.fillRect(x + 4, y + 112, 504, 12);
      g.font = 'bold 76px sans-serif'; const m = g.measureText(t).width;
      g.save(); g.translate(x + 256, y + 66); g.scale(Math.min(1, 440 / m), 1); g.fillText(t, 0, 0); g.restore();
    } else {
      g.fillStyle = '#15171c'; g.fillRect(x + 4, y + 4, 504, 120);
      glow(col, 12); g.strokeStyle = col; g.lineWidth = 4; g.strokeRect(x + 12, y + 12, 488, 104);
      g.font = 'bold 72px sans-serif'; const m = g.measureText(t).width;
      glow(col, 16);
      g.save(); g.translate(x + 256, y + 66); g.scale(Math.min(1, 420 / m), 1);
      g.fillStyle = col; g.fillText(t, 0, 0); g.fillStyle = 'rgba(255,255,255,0.5)'; g.fillText(t, 0, 0); g.restore();
      g.shadowBlur = 0;
    }
  });
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso;
  return t;
}
/** ネオンの絵の 板 (表・裏) を 1 つの形に。uv は アトラスの 1 枚 */
function neonGeometry(list: Neon[]) {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  for (const n of list) {
    const ax = n.nz, az = -n.nx;                                  // 表から見て 右向き
    let u0: number, v0: number, u1: number, v1: number;
    if (n.kind === 'v') { u0 = n.design * 128 + 4; v0 = 4; u1 = u0 + 120; v1 = 508; }
    else { const [x, y] = hTile(n.design); u0 = x + 4; v0 = y + 4; u1 = x + 508; v1 = y + 124; }
    const U0 = u0 / NA_W, U1 = u1 / NA_W, V0 = 1 - v1 / NA_H, V1 = 1 - v0 / NA_H;
    const d = n.back / 2 + 0.01;
    for (const s of n.both ? [1, -1] : [1]) {
      const cx = n.x + n.nx * d * s, cz = n.z + n.nz * d * s, rx = ax * s * n.w / 2, rz = az * s * n.w / 2, b = pos.length / 3;
      pos.push(cx - rx, n.y - n.h / 2, cz - rz, cx + rx, n.y - n.h / 2, cz + rz, cx + rx, n.y + n.h / 2, cz + rz, cx - rx, n.y + n.h / 2, cz - rz);
      for (let k = 0; k < 4; k++) nor.push(n.nx * s, 0, n.nz * s);
      uv.push(U0, V0, U1, V0, U1, V1, U0, V1);
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeBoundingSphere();
  return g;
}

export class ExtrasScene {
  readonly group = new THREE.Group();
  readonly nearCars: LotCarDraw[] = [];
  private lit: THREE.MeshStandardMaterial[] = [];
  private stdMats: THREE.MeshStandardMaterial[] = [];
  private boxCars: THREE.InstancedMesh | null = null;
  private neonMat: THREE.MeshStandardMaterial | null = null;
  private blinkMat: THREE.MeshStandardMaterial | null = null;
  private nightK = 0;
  private all: LotCarDraw[];
  private last = new THREE.Vector3(1e9, 0, 1e9);
  private m4 = new THREE.Matrix4(); private q = new THREE.Quaternion(); private v = new THREE.Vector3(); private s = new THREE.Vector3(); private up = new THREE.Vector3(0, 1, 0);

  constructor(private ex: Extras, aniso: number) {
    const mat = (o: THREE.MeshStandardMaterialParameters = {}) => { const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0, ...o }); this.stdMats.push(m); return m; };
    const base = mat(), metal = mat({ roughness: 0.45, metalness: 0.4 });
    const add = (o: THREE.Mesh, shadow = true) => { o.castShadow = shadow; o.receiveShadow = true; this.group.add(o); return o; };
    const inst = (geo: THREE.BufferGeometry, m: THREE.Material, list: { x: number; y: number; z: number; dx: number; dz: number }[], shadow = true) => {
      if (!list.length) return;
      const im = new THREE.InstancedMesh(geo, m, list.length);
      list.forEach((p, i) => {
        this.q.setFromAxisAngle(this.up, Math.atan2(p.dx, p.dz));
        im.setMatrixAt(i, this.m4.compose(this.v.set(p.x, p.y, p.z), this.q, this.s.set(1, 1, 1)));
      });
      im.computeBoundingSphere();
      add(im, shadow);
    };

    // 石畳
    if (ex.paving.length) {
      const pos: number[] = [], uv: number[] = [], idx: number[] = [];
      for (const q of ex.paving) {
        const k = pos.length / 3;
        for (const p of q) { pos.push(p[0], p[1], p[2]); uv.push(p[0] / 4, p[2] / 4); }
        idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx); g.computeVertexNormals();   // 4 点は (x0,z0) (x0,z1) (x1,z1) (x1,z0) の順 → 上向き
      const pm = new THREE.MeshStandardMaterial({ map: stoneTexture(aniso), roughness: 0.85, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      this.stdMats.push(pm);
      add(new THREE.Mesh(g, pm), false);
    }
    // ボラード (黒い柱 + 反射の帯 + 丸い頭)
    inst(parts([
      { geo: cyl(BOLLARD.r, BOLLARD.r * 0.9, BOLLARD.h - 0.1, 0, 10), color: 0x2c2f33 },
      { geo: cyl(BOLLARD.r * 0.93, BOLLARD.r * 0.93, 0.08, BOLLARD.h - 0.3, 10), color: 0xd8d8d0 },
      { geo: new THREE.SphereGeometry(BOLLARD.r * 0.9, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, BOLLARD.h - 0.1, 0), color: 0x2c2f33 },
    ]), metal, ex.bollards);
    // ベンチ (木の座面と背、鉄の脚)。ローカル +z が 座る人の前
    inst(parts([
      { geo: bx(1.8, 0.07, 0.5, 0, 0.45, 0), color: 0x9a6a3c },
      { geo: bx(1.8, 0.4, 0.06, 0, 0.75, -0.24), color: 0x9a6a3c },
      { geo: bx(0.06, 0.45, 0.5, -0.75, 0.22, 0), color: 0x3a3d40 },
      { geo: bx(0.06, 0.45, 0.5, 0.75, 0.22, 0), color: 0x3a3d40 },
    ]), base, ex.benches);
    // 植え込み (御影石の枡 + 低木 + 木)
    inst(parts([
      { geo: bx(1.5, 0.55, 1.5, 0, 0.275, 0), color: 0xb5b0a6 },
      { geo: bx(1.3, 0.1, 1.3, 0, 0.55, 0), color: 0x4a3a2c },
      { geo: new THREE.IcosahedronGeometry(0.55, 0).scale(1.1, 0.6, 1.1).translate(0, 0.75, 0), color: 0x4d7a32 },
      { geo: cyl(0.09, 0.07, 2.6, 0.55, 6), color: 0x5b4636 },
      { geo: new THREE.IcosahedronGeometry(1.5, 1).scale(1, 0.9, 1).translate(0, 3.9, 0), color: 0x5a8a3a },
    ]), base, ex.planters);
    // 生け垣 (単位の箱を 引き伸ばす)
    if (ex.hedges.length) {
      const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshStandardMaterial({ color: 0x3f6b2c, roughness: 0.95 }), ex.hedges.length);
      ex.hedges.forEach((h, i) => {
        const L = Math.hypot(h.bx - h.ax, h.bz - h.az);
        this.q.setFromAxisAngle(this.up, Math.atan2(h.bx - h.ax, h.bz - h.az));
        im.setMatrixAt(i, this.m4.compose(this.v.set((h.ax + h.bx) / 2, h.y - 0.1, (h.az + h.bz) / 2), this.q, this.s.set(0.9, 1.15, L)));
      });
      im.computeBoundingSphere();
      add(im);
    }
    // 入口のゲート: 2 本の柱と 上の梁、名前の看板 (表と裏)
    const gateTex = new Map<string, THREE.MeshStandardMaterial>();
    for (const gt of ex.gates) {
      const ux = -gt.dz, uz = gt.dx, half = gt.span / 2, H = 5.6;   // 通りを横切る向き
      const ang = Math.atan2(gt.dx, gt.dz);
      const grp = new THREE.Group();
      grp.position.set(gt.x, gt.y, gt.z); grp.rotation.y = ang;
      const frame = parts([
        { geo: bx(0.4, H, 0.4, -half, H / 2, 0), color: 0x6d7378 },
        { geo: bx(0.4, H, 0.4, half, H / 2, 0), color: 0x6d7378 },
        { geo: bx(gt.span + 0.8, 0.35, 0.5, 0, H + 0.1, 0), color: 0x6d7378 },
        { geo: bx(gt.span * 0.62, 1.7, 0.3, 0, H - 0.75, 0), color: 0x30343a },
      ]);
      grp.add(add(new THREE.Mesh(frame, metal)));
      let sm = gateTex.get(gt.name);
      if (!sm) {
        const t = signTexture({ text: gt.name, sub: '', color: '#1d4f91' }, gt.span * 0.6, 1.5);
        sm = new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0, roughness: 0.6 });
        gateTex.set(gt.name, sm); this.lit.push(sm);
      }
      for (const side of [-1, 1]) {
        const pl = new THREE.Mesh(new THREE.PlaneGeometry(gt.span * 0.6, 1.5), sm);
        pl.position.set(0, H - 0.75, side * 0.16); if (side < 0) pl.rotation.y = Math.PI;
        grp.add(pl);
      }
      void ux; void uz;
      this.group.add(grp);
    }
    // アーケード: 鉄骨の門形 (6 m ごと) と 半透明の 切妻の屋根、夜は 棟の照明
    for (const a of ex.arcades) {
      const zc = (a.z0 + a.z1) / 2, hw = (a.z1 - a.z0) / 2, rise = 2.0, n = Math.round((a.x1 - a.x0 - 6) / 6);
      const fr: Part[] = [];
      for (let i = 0; i <= n; i++) {
        const x = a.x0 + 3 + (a.x1 - a.x0 - 6) * i / n;
        for (const s of [-1, 1]) {
          fr.push({ geo: bx(0.24, a.y + 0.2 - (a.y - 9), 0.24, x, a.y - 4.4, zc + s * (hw - 0.35)), color: 0x7c858c });
          const len = Math.hypot(hw, rise);
          fr.push({ geo: bx(0.18, 0.3, len, 0, 0, 0).rotateX(s * Math.atan2(rise, hw)).translate(x, a.y + rise / 2, zc + s * hw / 2), color: 0x7c858c });
        }
      }
      for (const s of [-1, 1]) fr.push({ geo: bx(a.x1 - a.x0, 0.35, 0.3, (a.x0 + a.x1) / 2, a.y, zc + s * (hw - 0.35)), color: 0x7c858c });
      add(new THREE.Mesh(parts(fr), metal));
      const roof = new THREE.BufferGeometry(), L = a.x1 - a.x0 + 1;
      const xA = a.x0 - 0.5, xB = xA + L, yr = a.y + rise;
      roof.setAttribute('position', new THREE.Float32BufferAttribute([
        xA, a.y, a.z0, xB, a.y, a.z0, xB, yr, zc, xA, yr, zc,
        xB, a.y, a.z1, xA, a.y, a.z1, xA, yr, zc, xB, yr, zc,
      ], 3));
      roof.setIndex([0, 2, 1, 0, 3, 2, 4, 6, 5, 4, 7, 6]); roof.computeVertexNormals();
      const rm = new THREE.MeshStandardMaterial({ color: 0xe4eef2, transparent: true, opacity: 0.42, side: THREE.DoubleSide, depthWrite: false, roughness: 0.3, metalness: 0.1 });
      this.stdMats.push(rm);
      const rmesh = new THREE.Mesh(roof, rm); rmesh.renderOrder = 2; this.group.add(rmesh);
      const strip = new THREE.MeshStandardMaterial({ color: 0xf2efe6, emissive: 0xfff1d6, emissiveIntensity: 0 });
      this.lit.push(strip);
      for (const s of [-1, 1]) this.group.add(new THREE.Mesh(bx(L - 2, 0.12, 0.25, (a.x0 + a.x1) / 2, a.y + rise * 0.55 - 0.2, zc + s * hw * 0.45), strip));
    }
    // 看板 (壁) と 塔の看板
    const signMesh = (s: Sign, both: boolean) => {
      const t = signTexture(s, s.w, s.h, true);
      const m = new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0, roughness: 0.5 });
      this.lit.push(m);
      const ang = Math.atan2(s.nx, s.nz);
      for (const side of both ? [1, -1] : [1]) {
        const p = new THREE.Mesh(new THREE.PlaneGeometry(s.w, s.h), m);
        p.position.set(s.x + s.nx * 0.05 * side, s.y, s.z + s.nz * 0.05 * side); p.rotation.y = side > 0 ? ang : ang + Math.PI;
        this.group.add(p);
      }
    };
    for (const s of ex.signs) signMesh(s, false);
    for (const p of ex.pylons) {
      add(new THREE.Mesh(parts([
        { geo: bx(1.2, p.h - 2.5, 1.0, p.x, p.y + (p.h - 2.5) / 2, p.z), color: 0xe8e6e0 },
        { geo: bx(p.sign.w + 0.4, p.sign.h + 0.4, 0.8, p.x, p.sign.y, p.z), color: 0xe8e6e0 },
      ]), base));
      signMesh({ ...p.sign, x: p.x + p.sign.nx * 0.36, z: p.z + p.sign.nz * 0.36 }, false);
      signMesh({ ...p.sign, x: p.x - p.sign.nx * 0.36, z: p.z - p.sign.nz * 0.36, nx: -p.sign.nx, nz: -p.sign.nz }, false);
    }
    // 夜に光る看板 (C8): 絵は 1 枚のアトラス、板は 点灯 / 点滅 の 2 つの形、箱と脚は 1 つの形 → 描画命令 3 回
    if (ex.neon.length) {
      const atlas = neonAtlas(aniso);
      const nm = () => { const m = new THREE.MeshStandardMaterial({ map: atlas, emissiveMap: atlas, emissive: 0xffffff, emissiveIntensity: 0, roughness: 0.5 }); this.stdMats.push(m); return m; };
      this.neonMat = nm(); this.blinkMat = nm();
      for (const [list, m] of [[ex.neon.filter((n) => !n.blink), this.neonMat], [ex.neon.filter((n) => n.blink), this.blinkMat]] as const) {
        if (list.length) add(new THREE.Mesh(neonGeometry(list), m), false);
      }
      const fr: Part[] = [];
      for (const n of ex.neon) {
        const ang = Math.atan2(n.nx, n.nz);
        if (n.back > 0) fr.push({ geo: bx(n.w + 0.16, n.h + 0.16, n.back, 0, 0, 0).rotateY(ang).translate(n.x, n.y, n.z), color: 0x24272d });
        if (n.toWall) {                                            // 突き出し看板の 腕 (上下 2 本、壁まで 0.35 m)
          const [tx, tz] = n.toWall, L = 0.4, o = n.w / 2 + L / 2;
          for (const dy of [-n.h / 2 + 0.3, n.h / 2 - 0.3]) fr.push({ geo: bx(0.07, 0.07, L, 0, 0, 0).rotateY(Math.atan2(tx, tz)).translate(n.x + tx * o, n.y + dy, n.z + tz * o), color: 0x3a3e44 });
        }
        if (n.post > 0) for (const s of [-0.35, 0.35]) {
          const rx = n.nz * s * n.w, rz = -n.nx * s * n.w;
          fr.push({ geo: bx(0.25, n.post + 0.3, 0.25, n.x + rx, n.y - n.h / 2 - (n.post + 0.3) / 2 + 0.15, n.z + rz), color: 0x3a3e44 });
        }
      }
      if (fr.length) add(new THREE.Mesh(parts(fr), metal), false);
    }
    // 止まっている車
    this.all = ex.cars.map((c: StaticCar, i) => ({ id: 2e6 + i, kind: c.kind, color: c.color, odo: (i * 7) % 6, v: 0, brake: 0, crashT: 0, turn: null, next: null, x: c.x, y: c.y, z: c.z, heading: c.heading, pitch: 0, roll: 0, side: 1 as const }));
    if (this.all.length) {
      const geo = parts([
        { geo: bx(1, 0.5, 1, 0, 0.42, 0), color: 0xffffff },
        { geo: bx(0.84, 0.36, 0.5, 0, 0.85, 0.06), color: 0x3c4148 },
        { geo: bx(0.98, 0.17, 0.96, 0, 0.085, 0), color: 0x1c1d20 },
      ]);
      this.boxCars = new THREE.InstancedMesh(geo, mat({ roughness: 0.45, metalness: 0.25 }), this.all.length);
      this.boxCars.castShadow = true; this.boxCars.receiveShadow = true;
      this.group.add(this.boxCars);
    }
  }

  /** カメラが 10 m 動いたら 近くの車を 本物の形へ、それ以外を 箱へ */
  update(cam: THREE.Vector3, now = 0) {
    // 点滅するネオン: 0.6 秒点いて 0.25 秒消える
    if (this.blinkMat) this.blinkMat.emissiveIntensity = this.nightK * ((now % 850) < 600 ? 1.6 : 0.15);
    const bc = this.boxCars;
    if (!bc || Math.hypot(cam.x - this.last.x, cam.z - this.last.z) < 10) return;
    this.last.copy(cam);
    const near = this.nearCars; near.length = 0;
    const cand: { c: LotCarDraw; d: number }[] = [];
    for (const c of this.all) { const d = Math.hypot(c.x - cam.x, c.y - cam.y, c.z - cam.z); if (d < NEAR_D) cand.push({ c, d }); }
    cand.sort((a, b) => a.d - b.d);
    const nearSet = new Set<LotCarDraw>();
    for (const { c } of cand.slice(0, NEAR_N)) { near.push(c); nearSet.add(c); }
    let n = 0;
    const col = new THREE.Color();
    for (const c of this.all) {
      if (nearSet.has(c)) continue;
      const sp = CAR_SPECS[c.kind];
      this.q.setFromAxisAngle(this.up, c.heading);
      bc.setMatrixAt(n, this.m4.compose(this.v.set(c.x, c.y, c.z), this.q, this.s.set(sp.W, sp.H, sp.L)));
      bc.setColorAt(n, col.setHex(c.color));
      n++;
    }
    bc.count = n;
    bc.instanceMatrix.needsUpdate = true;
    if (bc.instanceColor) bc.instanceColor.needsUpdate = true;
    bc.computeBoundingSphere();
  }

  setNight(lamps: number) {
    const k = Math.min(1, lamps / 4); for (const m of this.lit) m.emissiveIntensity = k * 0.9;
    this.nightK = k;
    if (this.neonMat) this.neonMat.emissiveIntensity = k * 1.6;
  }
  setEnvMap(env: THREE.Texture | null) { for (const m of this.stdMats) { m.envMap = env; m.envMapIntensity = 0.6; m.needsUpdate = true; } }
}

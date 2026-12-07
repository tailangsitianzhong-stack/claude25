/**
 * 潮見の街並みの描画 (M1): 建物 (チャンクごとに1メッシュ)、街灯・電柱・信号・踏切 (近くだけインスタンス描画)、電線、夜の灯り。
 *
 * 建物の壁・屋根は1枚のアトラス (オフィス窓 / 住宅窓 / 店舗 / 無地) をタイル状に貼る。
 * 頂点ごとに「アトラスのどの区画を繰り返すか」(arect) を持たせ、シェーダで fract して区画内を繰り返す。
 * → 種類の違う建物も1回の描画命令で描ける。夜は同じ配置の「点いている窓」の画像を発光に使う。
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeCanvas, mulberry32 } from '../../textures';
import { SCALE } from '../scale';
import type { Building, Prop, Signal, TownData } from './blocks';
import { signalPhase } from './signals';

// ---------- アトラス (1024 x 1024) ----------
const A = 1024;
type Rect = [number, number, number, number];   // u0, v0, du, dv (UV 空間、v は下から)
const px = (x: number, y: number, w: number, h: number): Rect => {
  const i = 2;   // にじみ防止の内側余白
  return [(x + i) / A, 1 - (y + h - i) / A, (w - 2 * i) / A, (h - 2 * i) / A];
};
const R_OFFICE = px(0, 0, 512, 512);     // 8 スパン × 8 階
const R_HOUSE = px(512, 0, 512, 512);    // 8 × 8
const R_SHOP = px(0, 512, 512, 128);     // 8 スパン × 1 階
const R_OLD = px(0, 640, 512, 256);      // 木造 8 × 4
const R_PLAIN = px(512, 512, 128, 128);

function atlas(aniso: number) {
  const day = makeCanvas(A, A), night = makeCanvas(A, A);
  const g = day.ctx, e = night.ctx, rnd = mulberry32(5);
  g.fillStyle = '#ececea'; g.fillRect(0, 0, A, A);
  e.fillStyle = '#000'; e.fillRect(0, 0, A, A);
  const lit = (p: number) => rnd() < p;
  const warm = () => ['#ffd9a0', '#ffe8c0', '#fff1d8', '#d8e8ff', '#ffcf8a'][Math.floor(rnd() * 5)];
  // オフィス: 横長の窓、スパンごとに柱
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
    const x = i * 64, y = j * 64;
    g.fillStyle = '#dcdcd8'; g.fillRect(x, y, 64, 64);
    g.fillStyle = '#c4c4c0'; g.fillRect(x, y + 52, 64, 12);                         // 床スラブの帯
    const grd = g.createLinearGradient(0, y + 10, 0, y + 50);
    grd.addColorStop(0, '#5f7488'); grd.addColorStop(1, '#2e3d4c');
    g.fillStyle = grd; g.fillRect(x + 5, y + 10, 54, 40);
    g.fillStyle = 'rgba(255,255,255,.16)'; g.fillRect(x + 5, y + 10, 54, 6);
    g.fillStyle = '#9aa2a8'; g.fillRect(x + 31, y + 10, 2, 40);                       // 方立
    if (lit(0.3)) { e.fillStyle = warm(); e.fillRect(x + 5, y + 10, 54, 40); e.fillStyle = 'rgba(0,0,0,.35)'; e.fillRect(x + 31, y + 10, 2, 40); }
  }
  // 住宅・アパート: 小さめの窓と庇、ところどころ壁
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
    const x = 512 + i * 64, y = j * 64;
    g.fillStyle = '#ecebe6'; g.fillRect(x, y, 64, 64);
    if (rnd() < 0.18) continue;
    const big = rnd() < 0.35, wy = big ? 14 : 18, wh = big ? 40 : 24;
    g.fillStyle = '#8f8a80'; g.fillRect(x + 12, wy - 4, 40, 3);                     // 庇
    g.fillStyle = '#d8d4cc'; g.fillRect(x + 13, wy - 1, 38, wh + 2);
    g.fillStyle = '#3f4a55'; g.fillRect(x + 15, wy, 34, wh);
    g.fillStyle = '#cfcac0'; g.fillRect(x + 31, wy, 2, wh);
    if (big) { g.fillStyle = '#b8b4aa'; g.fillRect(x + 8, wy + wh - 8, 48, 10); }   // ベランダの手すり
    if (lit(0.45)) { e.fillStyle = warm(); e.fillRect(x + 15, wy, 34, wh); }
  }
  // 店舗の1階: ガラス張り + 看板の帯
  const signs = ['#c0392b', '#2471a3', '#1e8449', '#d4ac0d', '#7d3c98', '#e67e22', '#34495e', '#16a085'];
  for (let i = 0; i < 8; i++) {
    const x = i * 64, y = 512;
    g.fillStyle = '#d8d6d0'; g.fillRect(x, y, 64, 128);
    const s = signs[Math.floor(rnd() * signs.length)];
    g.fillStyle = s; g.fillRect(x + 2, y + 8, 60, 30);
    g.fillStyle = 'rgba(255,255,255,.85)'; for (let k = 0; k < 3; k++) g.fillRect(x + 10 + k * 15, y + 18, 10, 10);   // 架空の店名 (記号)
    g.fillStyle = '#26313a'; g.fillRect(x + 4, y + 46, 56, 82);
    g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(x + 4, y + 46, 56, 10);
    g.fillStyle = '#7f8a92'; g.fillRect(x + 31, y + 46, 2, 82);
    e.fillStyle = s; e.fillRect(x + 2, y + 8, 60, 30);
    e.fillStyle = lit(0.85) ? '#fff2d6' : '#000'; e.fillRect(x + 4, y + 46, 56, 82);
  }
  // 旧市街の木造: 板壁・格子窓
  for (let j = 0; j < 4; j++) for (let i = 0; i < 8; i++) {
    const x = i * 64, y = 640 + j * 64;
    g.fillStyle = '#b9ab92'; g.fillRect(x, y, 64, 64);
    g.fillStyle = 'rgba(0,0,0,.12)'; for (let k = 0; k < 64; k += 8) g.fillRect(x, y + k, 64, 1);
    if (rnd() < 0.25) continue;
    g.fillStyle = '#3a2c22'; g.fillRect(x + 14, y + 16, 36, 30);
    g.fillStyle = '#8a7356'; for (let k = 0; k < 36; k += 6) g.fillRect(x + 14 + k, y + 16, 2, 30);
    if (lit(0.5)) { e.fillStyle = '#ffcf8a'; e.fillRect(x + 14, y + 16, 36, 30); e.fillStyle = '#000'; for (let k = 0; k < 36; k += 6) e.fillRect(x + 14 + k, y + 16, 2, 30); }
  }
  g.fillStyle = '#ffffff'; g.fillRect(512, 512, 128, 128);
  const mk = (c: HTMLCanvasElement) => {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    return t;
  };
  return { map: mk(day.c), emissive: mk(night.c) };
}

/** 頂点ごとのアトラス区画で繰り返すマテリアル */
export function buildingMaterial(aniso: number) {
  const { map, emissive } = atlas(aniso);
  const m = new THREE.MeshStandardMaterial({ map, emissiveMap: emissive, emissive: 0xffffff, emissiveIntensity: 0, vertexColors: true, roughness: 0.85, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 arect;\nvarying vec4 vRect;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvRect = arect;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec4 vRect;')
      .replace('#include <map_fragment>', `
        vec2 aUv = vRect.xy + fract(vMapUv) * vRect.zw;
        vec2 aGx = dFdx(vMapUv) * vRect.zw, aGy = dFdy(vMapUv) * vRect.zw;
        diffuseColor *= textureGrad(map, aUv, aGx, aGy);`)
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance *= textureGrad(emissiveMap, aUv, aGx, aGy).rgb;');
  };
  m.customProgramCacheKey = () => 'atlas-building';
  return m;
}

/** 建物のメッシュ用バッファ */
class BBuf {
  pos: number[] = []; nor: number[] = []; col: number[] = []; uv: number[] = []; rect: number[] = []; idx: number[] = [];
  /** 四角形 a,b,c,d (外から見て反時計回り)。uv は [u0,v0,u1,v1] (区画の繰り返し回数単位) */
  quad(a: number[], b: number[], c: number[], d: number[], color: THREE.Color, uv: number[], r: Rect) {
    const k = this.pos.length / 3;
    this.pos.push(...a, ...b, ...c, ...d);
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    for (let i = 0; i < 4; i++) { this.nor.push(nx, ny, nz); this.col.push(color.r, color.g, color.b); this.rect.push(...r); }
    this.uv.push(uv[0], uv[1], uv[2], uv[1], uv[2], uv[3], uv[0], uv[3]);
    this.idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
  }
  tri(a: number[], b: number[], c: number[], color: THREE.Color, r: Rect) {
    const k = this.pos.length / 3;
    this.pos.push(...a, ...b, ...c);
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    for (let i = 0; i < 3; i++) { this.nor.push(nx, ny, nz); this.col.push(color.r, color.g, color.b); this.rect.push(...r); this.uv.push(0.5, 0.5); }
    this.idx.push(k, k + 1, k + 2);
  }
  get empty() { return this.idx.length === 0; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('arect', new THREE.Float32BufferAttribute(this.rect, 4));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

const tmpC = new THREE.Color(), tmpR = new THREE.Color();
/** 建物1棟をバッファへ */
export function addBuilding(buf: BBuf, b: Building) {
  const wall = tmpC.set(b.wall), roof = tmpR.set(b.roofColor);
  const C = [[b.x0, b.z0], [b.x0, b.z1], [b.x1, b.z1], [b.x1, b.z0]];
  const bay = SCALE.building.bay;
  const tile = b.kind === 'office' ? R_OFFICE : b.kind === 'old' ? R_OLD : R_HOUSE;
  const rows = b.kind === 'old' ? 4 : 8;
  // 階の帯: 地面の低い側から上へ。1階が店舗ならそこだけ店舗の区画
  const top = b.y1, groundTop = b.y0 + 0.3 + b.fh;
  const off = (b.seed % 8) / 8, voff = (Math.floor(b.seed / 8) % rows) / rows;
  for (let k = 0; k < 4; k++) {
    const [ax, az] = C[k], [bx, bz] = C[(k + 1) % 4];
    const len = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.round(len / bay)) / 8;
    if (b.shop) {
      buf.quad([ax, b.y0, az], [bx, b.y0, bz], [bx, groundTop, bz], [ax, groundTop, az], wall, [off, 0, off + n, (groundTop - b.y0) / b.fh * 0.92], R_SHOP);
      buf.quad([ax, groundTop, az], [bx, groundTop, bz], [bx, top, bz], [ax, top, az], wall, [off, voff, off + n, voff + (top - groundTop) / b.fh / rows], tile);
    } else {
      // 地面より下に埋まった部分は窓の割り付けに入れない (下端が地面)
      const v0 = voff - 0.3 / b.fh / rows;
      buf.quad([ax, b.y0, az], [bx, b.y0, bz], [bx, top, bz], [ax, top, az], wall, [off, v0, off + n, voff + (top - b.y0 - 0.3) / b.fh / rows], tile);
    }
  }
  if (b.roof === 'flat') {
    const rc = tmpR.set(b.kind === 'office' ? 0x8c8c88 : 0x9a968e);
    buf.quad([b.x0, top, b.z0], [b.x0, top, b.z1], [b.x1, top, b.z1], [b.x1, top, b.z0], rc, [0, 0, 1, 1], R_PLAIN);
    // 屋上の設備 (中高層のみ)
    if (b.floors >= 6) {
      const w = Math.min(8, (b.x1 - b.x0) * 0.3), d = Math.min(6, (b.z1 - b.z0) * 0.3), h = 2.5, cx = (b.x0 + b.x1) / 2 + ((b.seed % 3) - 1) * w * 0.6, cz = (b.z0 + b.z1) / 2;
      addBox(buf, cx - w / 2, cz - d / 2, cx + w / 2, cz + d / 2, top, top + h, tmpR.set(0xa4a4a0));
    }
  } else {
    // 切妻屋根: 勾配 約 27°、軒の出 0.45 m
    const o = 0.45, rx = b.ridgeX, half = (rx ? b.z1 - b.z0 : b.x1 - b.x0) / 2, rise = half * 0.5, ridge = top + rise;
    const x0 = b.x0 - o, x1 = b.x1 + o, z0 = b.z0 - o, z1 = b.z1 + o, eave = top - o * 0.5;
    if (rx) {
      const zm = (b.z0 + b.z1) / 2;
      buf.quad([x1, eave, z0], [x0, eave, z0], [x0, ridge, zm], [x1, ridge, zm], roof, [0, 0, 1, 1], R_PLAIN);
      buf.quad([x0, eave, z1], [x1, eave, z1], [x1, ridge, zm], [x0, ridge, zm], roof, [0, 0, 1, 1], R_PLAIN);
      buf.tri([b.x0, top, b.z0], [b.x0, top, b.z1], [b.x0, ridge, zm], wall, R_PLAIN);
      buf.tri([b.x1, top, b.z1], [b.x1, top, b.z0], [b.x1, ridge, zm], wall, R_PLAIN);
    } else {
      const xm = (b.x0 + b.x1) / 2;
      buf.quad([x0, eave, z0], [x0, eave, z1], [xm, ridge, z1], [xm, ridge, z0], roof, [0, 0, 1, 1], R_PLAIN);
      buf.quad([x1, eave, z1], [x1, eave, z0], [xm, ridge, z0], [xm, ridge, z1], roof, [0, 0, 1, 1], R_PLAIN);
      buf.tri([b.x1, top, b.z0], [b.x0, top, b.z0], [xm, ridge, b.z0], wall, R_PLAIN);
      buf.tri([b.x0, top, b.z1], [b.x1, top, b.z1], [xm, ridge, b.z1], wall, R_PLAIN);
    }
  }
}
function addBox(buf: BBuf, x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, c: THREE.Color) {
  const C = [[x0, z0], [x0, z1], [x1, z1], [x1, z0]];
  for (let k = 0; k < 4; k++) { const [ax, az] = C[k], [bx, bz] = C[(k + 1) % 4]; buf.quad([ax, y0, az], [bx, y0, bz], [bx, y1, bz], [ax, y1, az], c, [0, 0, 1, 1], R_PLAIN); }
  buf.quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], c, [0, 0, 1, 1], R_PLAIN);
}
export { BBuf };

// ---------- 小物 (インスタンス描画) ----------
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
const cyl = (r0: number, r1: number, h: number, y: number, x = 0, z = 0, seg = 6) => new THREE.CylinderGeometry(r1, r0, h, seg).translate(x, y + h / 2, z);
const bx = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

/** 街灯 (高さ 8 m、腕 1.6 m)。ローカル +z が道路側 */
function lampGeo() {
  const H = SCALE.lamp.height;
  return parts([{ geo: cyl(0.11, 0.07, H, 0), color: 0x8a9096 }, { geo: bx(0.08, 0.08, 1.7, 0, H - 0.1, 0.8), color: 0x8a9096 }, { geo: bx(0.32, 0.12, 0.7, 0, H - 0.2, 1.5), color: 0x5a5f66 }]);
}
/** 電柱 (12 m) + 腕木 + 変圧器 + 防犯灯 */
function poleGeo() {
  const H = SCALE.pole.height;
  return parts([
    { geo: cyl(0.17, 0.12, H, 0, 0, 0, 7), color: 0xa7a59d },
    { geo: bx(0.1, 0.1, 1.8, 0, H - 1.2, 0), color: 0x6b6b66 },
    { geo: bx(0.1, 0.1, 1.2, 0, H - 2.4, 0), color: 0x6b6b66 },
    { geo: cyl(0.28, 0.28, 0.9, H - 4.4, 0, -0.38, 8), color: 0x8f9a8c },
    { geo: bx(0.06, 0.06, 0.7, 0, 6.6, 0.35), color: 0x7b7f84 },
    { geo: bx(0.2, 0.1, 0.35, 0, 6.55, 0.75), color: 0x5a5f66 },
  ]);
}
/** 信号機: 柱 5.5 m + 腕 (ローカル +x が車線側) + 灯器の箱 */
function signalGeo() {
  const H = SCALE.signal.height;
  return parts([
    { geo: cyl(0.12, 0.1, H + 0.3, 0), color: 0x8a9096 },
    { geo: cyl(0.14, 0.14, 7, -7), color: 0x6f757b },       // 盛土の上に立つとき 地面まで届く根もと (ふつうは地中)
    { geo: bx(5.6, 0.12, 0.12, 2.8, H, 0), color: 0x8a9096 },
    { geo: bx(1.3, 0.42, 0.28, 5.0, H - 0.05, 0), color: 0x4c5560 },
    { geo: bx(1.4, 0.06, 0.4, 5.0, H + 0.2, 0.06), color: 0x4c5560 },
    // 歩行者用 (柱の横)
    { geo: bx(0.3, 0.6, 0.22, 0.25, 2.8, 0), color: 0x4c5560 },
  ]);
}
/**
 * 踏切の警報機の動かない所 (柱・縞・踏切警標・赤色灯の台とひさし・方向指示器の箱・非常ボタン)。
 * 赤色灯・矢印の光・遮断機の箱と遮断かんは crossing-scene.ts (動く・光る)。
 */
function crossingGeo() {
  const list: Part[] = [{ geo: cyl(0.08, 0.08, 3.6, 0), color: 0x202020 }];
  for (let k = 0; k < 4; k++) list.push({ geo: cyl(0.085, 0.085, 0.3, 0.15 + k * 0.6), color: 0xf2c21a });
  const x1 = new THREE.BoxGeometry(1.1, 0.16, 0.04).rotateZ(0.55).translate(0, 3.25, 0.06);
  const x2 = new THREE.BoxGeometry(1.1, 0.16, 0.04).rotateZ(-0.55).translate(0, 3.25, 0.06);
  list.push({ geo: x1, color: 0xf2c21a }, { geo: x2, color: 0xf2c21a });
  // 赤色灯の台 (横の腕) と、2 つの灯の黒い丸い背板とひさし
  list.push({ geo: bx(1.0, 0.09, 0.07, 0, 2.6, 0.05), color: 0x202020 });
  for (const x of [-0.4, 0.4]) {
    list.push({ geo: new THREE.CylinderGeometry(0.2, 0.2, 0.04, 14).rotateX(Math.PI / 2).translate(x, 2.6, 0.1), color: 0x111111 });
    list.push({ geo: new THREE.CylinderGeometry(0.17, 0.17, 0.14, 12, 1, true, -Math.PI / 2, Math.PI).rotateX(Math.PI / 2).translate(x, 2.6, 0.19), color: 0x161616 });
  }
  // 方向指示器 (列車の来る向きの矢印) の箱
  list.push({ geo: bx(0.62, 0.22, 0.12, 0, 2.18, 0.06), color: 0x151515 });
  // 警報音の鳴る所 (柱の上の小さな筒) と 非常ボタンの箱
  list.push({ geo: cyl(0.1, 0.1, 0.18, 3.6), color: 0x2a2a2a });
  list.push({ geo: bx(0.18, 0.26, 0.1, 0, 1.25, 0.11), color: 0xd8b11a }, { geo: bx(0.09, 0.09, 0.03, 0, 1.25, 0.17), color: 0xb01818 });
  return parts(list);
}

interface Kind { items: Prop[]; mesh: THREE.InstancedMesh }

/** 近くの小物だけをインスタンスに詰め直す (カメラが一定距離動いたら) */
export class TownProps {
  readonly group = new THREE.Group();
  private kinds: Kind[] = [];
  private heads: THREE.InstancedMesh;        // 街灯・防犯灯の灯具 (夜に光る)
  private headItems: { p: Prop; small: boolean }[] = [];
  private pools: THREE.InstancedMesh;        // 路面に落ちる灯りの輪 (夜だけ)
  private sigLamps: THREE.InstancedMesh;     // 信号の灯 (3 × 信号機)
  private signals: Signal[];
  private headMat: THREE.MeshBasicMaterial;
  private poolMat: THREE.MeshBasicMaterial;
  private last = new THREE.Vector3(1e9, 0, 1e9);
  private radius = 400;
  private phase = -1;
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private s = new THREE.Vector3(1, 1, 1); private p = new THREE.Vector3(); private up = new THREE.Vector3(0, 1, 0);

  constructor(data: TownData) {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.2 });
    const add = (items: Prop[], geo: THREE.BufferGeometry, max: number, shadow: boolean) => {
      const mesh = new THREE.InstancedMesh(geo, mat, Math.min(max, items.length) || 1);
      mesh.count = 0; mesh.castShadow = shadow; mesh.frustumCulled = false;
      this.group.add(mesh); this.kinds.push({ items, mesh });
    };
    add(data.lamps, lampGeo(), 700, true);
    add(data.poles, poleGeo(), 600, true);
    add(data.signals, signalGeo(), 200, true);
    add(data.crossings, crossingGeo(), 60, true);

    this.headMat = new THREE.MeshBasicMaterial({ color: 0x777777 });
    for (const p of data.lamps) this.headItems.push({ p, small: false });
    for (const p of data.poles) this.headItems.push({ p, small: true });
    this.heads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.34, 0.06, 0.66), this.headMat, 1300);
    this.heads.count = 0; this.heads.frustumCulled = false; this.group.add(this.heads);

    // 灯りの輪: 中心ほど明るい円 (加算合成)
    const { c, ctx } = makeCanvas(64, 64);
    const grd = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(255,220,170,1)'); grd.addColorStop(0.5, 'rgba(255,200,140,.45)'); grd.addColorStop(1, 'rgba(255,190,120,0)');
    ctx.fillStyle = grd; ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    this.poolMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -16 });
    this.pools = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.poolMat, 1300);
    this.pools.count = 0; this.pools.frustumCulled = false; this.pools.renderOrder = 2; this.group.add(this.pools);

    // 信号の灯: 青・黄・赤 (運転席から見て左から)
    this.signals = data.signals;
    const lampG = new THREE.CylinderGeometry(0.16, 0.16, 0.05, 12).rotateX(Math.PI / 2);
    this.sigLamps = new THREE.InstancedMesh(lampG, new THREE.MeshBasicMaterial({ color: 0xffffff }), data.signals.length * 3 || 1);
    this.sigLamps.frustumCulled = false;
    data.signals.forEach((sg, k) => {
      for (let j = 0; j < 3; j++) {
        this.place(sg, 4.6 + j * 0.4, SCALE.signal.height - 0.05, 0.16);
        this.sigLamps.setMatrixAt(k * 3 + j, this.m);
        this.sigLamps.setColorAt(k * 3 + j, new THREE.Color(0x222222));
      }
    });
    this.group.add(this.sigLamps);
  }

  /** 部品のローカル座標 (lx, ly, lz) をワールドへ置く行列 (+z が正面 dx,dz、+x がその右) */
  private place(p: Prop, lx: number, ly: number, lz: number, scale = 1) {
    const th = Math.atan2(p.dx, p.dz);
    this.q.setFromAxisAngle(this.up, th);
    const c = Math.cos(th), s = Math.sin(th);
    this.p.set(p.x + lx * c + lz * s, p.y + ly, p.z - lx * s + lz * c);
    this.s.set(scale, 1, scale);
    this.m.compose(this.p, this.q, this.s);
  }

  setRadius(r: number) { this.radius = r; this.last.set(1e9, 0, 1e9); }

  /** 夜の明るさ (0 = 昼) */
  setNight(lamps: number) {
    const k = Math.min(1, lamps / 5);
    this.headMat.color.setRGB(0.45 + 0.55 * k, 0.45 + 0.5 * k, 0.45 + 0.35 * k);
    if (k > 0.1) this.headMat.color.multiplyScalar(1 + 1.5 * k);
    this.poolMat.opacity = lamps < 0.5 ? 0 : Math.min(1, 0.9 * k);
    this.poolMat.color.setRGB(1, 0.88, 0.7).multiplyScalar(1 + 1.4 * k);
    this.pools.visible = lamps >= 0.5;
  }

  update(cam: THREE.Vector3, now: number) {
    // 信号の周期 (signals.ts。交通と同じ時計)
    const ph = (axis: number, plan = 0) => signalPhase(axis, now / 1000, plan);
    const key = ph(0) * 27 + ph(1) * 9 + ph(0, 1) * 3 + ph(1, 1);
    if (key !== this.phase) {
      this.phase = key;
      const ON = [new THREE.Color(0x19e6a8), new THREE.Color(0xffc21a), new THREE.Color(0xff3020)], OFF = new THREE.Color(0x26292c);
      this.signals.forEach((sg, k) => { const p = ph(sg.axis, sg.plan); for (let j = 0; j < 3; j++) this.sigLamps.setColorAt(k * 3 + j, j === p ? ON[j] : OFF); });
      if (this.sigLamps.instanceColor) this.sigLamps.instanceColor.needsUpdate = true;
    }
    if (Math.hypot(cam.x - this.last.x, cam.z - this.last.z) < 25) return;
    this.last.copy(cam);
    const R2 = this.radius * this.radius;
    const near = (p: Prop) => (p.x - cam.x) ** 2 + (p.z - cam.z) ** 2 < R2;
    for (const k of this.kinds) {
      let n = 0;
      const cap = k.mesh.instanceMatrix.count;
      const list = k.items.filter(near);
      if (list.length > cap) list.sort((a, b) => (a.x - cam.x) ** 2 + (a.z - cam.z) ** 2 - ((b.x - cam.x) ** 2 + (b.z - cam.z) ** 2));
      for (const p of list) { if (n >= cap) break; this.place(p, 0, 0, 0); k.mesh.setMatrixAt(n++, this.m); }
      k.mesh.count = n; k.mesh.instanceMatrix.needsUpdate = true;
    }
    let h = 0, q = 0;
    const capH = this.heads.instanceMatrix.count;
    for (const { p, small } of this.headItems) {
      if (!near(p) || h >= capH) continue;
      if (small) this.place(p, 0, 6.48, 0.75, 0.6); else this.place(p, 0, SCALE.lamp.height - 0.28, 1.5);
      this.heads.setMatrixAt(h++, this.m);
      // 路面の灯りの輪 (街灯は半径 9 m、防犯灯は 5 m)
      const r = small ? 10 : 18, fwd = small ? 1.5 : 3.0;
      this.place(p, 0, (p.base ?? p.y) - p.y + 0.06, fwd, r);
      this.pools.setMatrixAt(q++, this.m);
    }
    this.heads.count = h; this.heads.instanceMatrix.needsUpdate = true;
    this.pools.count = q; this.pools.instanceMatrix.needsUpdate = true;
  }
}

/** 電線: 電柱どうしを垂れた線で結ぶ (チャンクごとの線分) */
export function wireSegments(data: TownData, out: (mx: number, mz: number) => number[]) {
  const H = SCALE.pole.height;
  for (const { a, b } of data.wires) {
    const arr = out((a.x + b.x) / 2, (a.z + b.z) / 2);
    // 腕木の両端と中央 (道路に垂直 = 正面方向)、下に通信線
    for (const [lz, ly, sag] of [[-0.8, H - 1.2, 0.5], [0, H - 1.0, 0.5], [0.8, H - 1.2, 0.5], [-0.5, H - 2.4, 0.4], [0.5, H - 2.4, 0.4], [0.2, 7.4, 0.6]]) {
      const ax = a.x + a.dx * lz, az = a.z + a.dz * lz, bx2 = b.x + b.dx * lz, bz = b.z + b.dz * lz, ay = a.y + ly, by = b.y + ly;
      const N = 6;
      let px = ax, py = ay, pz = az;
      for (let k = 1; k <= N; k++) {
        const u = k / N, x = ax + (bx2 - ax) * u, z = az + (bz - az) * u, y = ay + (by - ay) * u - sag * 4 * u * (1 - u);
        arr.push(px, py, pz, x, y, z);
        px = x; py = y; pz = z;
      }
    }
  }
}

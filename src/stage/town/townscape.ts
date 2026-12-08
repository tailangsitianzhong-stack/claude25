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
import type { Terrace } from './terrace';
import { signalPhase } from './signals';
import { PODIUM_FH, towerParts, type PartSkin } from './tower';
import { ATRIUM, mallAtria } from './extras';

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
// 超高層 (C4)。潮見の区画の後ろの 空いた所に描き足す (潮見の見た目は変わらない)
const R_GLASS = px(512, 640, 512, 256);  // カーテンウォール 8 スパン × 4 階
const R_RES = px(0, 896, 512, 128);      // タワーマンションのバルコニー 8 × 2 階
const R_LIT = px(640, 512, 128, 128);    // 夜に光る面 (冠)
const R_RED = px(768, 512, 128, 128);    // 航空障害灯
const R_STONE = px(896, 512, 128, 128);  // 石積み (D4 の段の壁)。1 区画 = 2 m 四方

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
  // ---- 超高層 (C4): 夜の窓は すべて点けて描き、点くかどうかは シェーダが 窓ごとに決める ----
  const cool = () => ['#f4e6cc', '#e4eaf4', '#f2d6aa', '#d8e2f0', '#f0eadc'][Math.floor(rnd() * 5)];
  // カーテンウォール: 細い方立、床の帯 (スパンドレル)、空の映る ガラス
  for (let j = 0; j < 4; j++) for (let i = 0; i < 8; i++) {
    const x = 512 + i * 64, y = 640 + j * 64;
    const grd = g.createLinearGradient(0, y, 0, y + 64);
    const t = 0.85 + rnd() * 0.15;
    grd.addColorStop(0, `rgb(${Math.round(222 * t)},${Math.round(232 * t)},${Math.round(240 * t)})`); grd.addColorStop(0.75, `rgb(${Math.round(150 * t)},${Math.round(168 * t)},${Math.round(186 * t)})`);
    g.fillStyle = grd; g.fillRect(x, y, 64, 64);
    g.fillStyle = '#5c646c'; g.fillRect(x, y + 54, 64, 10);                          // 床の帯
    g.fillStyle = '#d8dde2'; g.fillRect(x, y, 2, 64); g.fillRect(x + 32, y, 1, 54);   // 方立
    const eg = e.createLinearGradient(0, y + 2, 0, y + 52);                       // 天井の照明 (上が明るい)
    eg.addColorStop(0, cool()); eg.addColorStop(1, '#5a5046');
    e.fillStyle = eg; e.fillRect(x + 2, y + 2, 62, 50);
    e.fillStyle = 'rgba(0,0,0,.55)'; e.fillRect(x + 32, y + 2, 1, 50); e.fillRect(x + 2, y + 2, 62, 3);
  }
  // タワーマンション: バルコニーの床 (白) とガラスの手すり、奥の窓、隣との仕切り
  for (let j = 0; j < 2; j++) for (let i = 0; i < 8; i++) {
    const x = i * 64, y = 896 + j * 64;
    g.fillStyle = '#e9e7e2'; g.fillRect(x, y, 64, 64);
    g.fillStyle = '#3b4650'; g.fillRect(x + 4, y + 8, 56, 34);                       // 奥の窓
    g.fillStyle = '#c8ccce'; g.fillRect(x + 31, y + 8, 2, 34);
    g.fillStyle = 'rgba(170,196,210,.75)'; g.fillRect(x, y + 38, 64, 16);            // ガラスの手すり
    g.fillStyle = '#f4f3f0'; g.fillRect(x, y + 54, 64, 10);                          // バルコニーの床
    g.fillStyle = '#d6d3cc'; g.fillRect(x, y + 8, 3, 46);                            // 仕切り
    e.fillStyle = warm(); e.fillRect(x + 4, y + 8, 56, 30);
    e.fillStyle = 'rgba(0,0,0,.4)'; e.fillRect(x + 31, y + 8, 2, 30);
  }
  // 石積み: 互い違いの 切石 (約 0.5 × 0.33 m)、目地は暗く。区画の上下・左右で つながるように 6 段 × 4 個
  g.fillStyle = '#6f6c66'; g.fillRect(896, 512, 128, 128);
  for (let j = 0; j < 6; j++) for (let i = -1; i < 4; i++) {
    const x = 896 + i * 32 + (j % 2) * 16, y = 512 + j * 128 / 6, w = 32, h = 128 / 6;
    const t = 0.82 + rnd() * 0.22, c = (v: number) => Math.round(v * t);
    g.fillStyle = `rgb(${c(184)},${c(180)},${c(170)})`;
    const xa = Math.max(896, x + 1.5), xb = Math.min(1024, x + w - 1.5);
    if (xb > xa) g.fillRect(xa, y + 1.5, xb - xa, h - 3);
    g.fillStyle = 'rgba(255,255,255,.10)'; if (xb > xa) g.fillRect(xa, y + 1.5, xb - xa, 3);
  }
  g.fillStyle = '#e4e6e8'; g.fillRect(640, 512, 128, 128); e.fillStyle = '#fff6e4'; e.fillRect(640, 512, 128, 128);
  g.fillStyle = '#8a2a24'; g.fillRect(768, 512, 128, 128); e.fillStyle = '#ff2a1a'; e.fillRect(768, 512, 128, 128);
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

/**
 * 超高層の材質 (C4): 建物と同じアトラスに 2 つを足す。
 *  1) 夜の窓: acell (区画の中の スパン × 階の数) がある面は、窓ごと (階ごとの傾向 + 窓ごとの乱数) に 点く/消えるを決める。
 *     遠くで 窓が 1 画素より細かくなったら 平均の明るさに寄せる (ちらつかない)
 *  2) 高さで薄くなる霧: 高い所ほど霧を薄くして、遠くの超高層が 霧の上に スカイラインとして見える
 */
export function towerMaterial(base: THREE.MeshStandardMaterial) {
  const m = base.clone();
  m.roughness = 0.42; m.metalness = 0.35; m.envMapIntensity = 0.9;   // ガラスに空が映る
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 arect;\nattribute vec2 acell;\nvarying vec4 vRect;\nvarying vec2 vCell;\nvarying float vWY;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvRect = arect; vCell = acell;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvWY = (modelMatrix * vec4(transformed, 1.0)).y;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec4 vRect; varying vec2 vCell; varying float vWY;
        float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }`)
      .replace('#include <map_fragment>', `
        vec2 aUv = vRect.xy + fract(vMapUv) * vRect.zw;
        vec2 aGx = dFdx(vMapUv) * vRect.zw, aGy = dFdy(vMapUv) * vRect.zw;
        diffuseColor *= textureGrad(map, aUv, aGx, aGy);`)
      .replace('#include <emissivemap_fragment>', `
        vec3 eTex = textureGrad(emissiveMap, aUv, aGx, aGy).rgb;
        if (vCell.x > 0.0) {
          vec2 cu = vMapUv * vCell, c = floor(cu);
          float fl = h21(vec2(c.y * 0.37, 7.1)), win = h21(c + vec2(3.7, 1.3));
          float on = step(0.66, 0.55 * fl + 0.45 * win + 0.12 * h21(vec2(floor(c.x / 4.0), c.y)));
          vec2 fw = fwidth(cu);
          on = mix(on, 0.32, smoothstep(0.35, 0.9, max(fw.x, fw.y)));
          eTex *= on * (0.5 + 0.5 * win);
        }
        totalEmissiveRadiance *= eTex;`)
      .replace('#include <fog_fragment>', `
        #ifdef USE_FOG
          float fogD = fogDensity * mix(1.0, 0.3, smoothstep(25.0, 260.0, vWY)), fogE = fogD * 0.55;
          float fF = 1.0 - exp(-fogD * fogD * vFogDepth * vFogDepth), fE = 1.0 - exp(-fogE * fogE * vFogDepth * vFogDepth);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fF);
          // 窓の明かりは 霧を通りやすい (夜景のスカイライン)
          gl_FragColor.rgb += min(totalEmissiveRadiance, vec3(1.0)) * max(0.0, fF - fE) * 0.9;
        #endif`);
  };
  m.customProgramCacheKey = () => 'atlas-tower';
  return m;
}

/** 建物のメッシュ用バッファ */
class BBuf {
  pos: number[] = []; nor: number[] = []; col: number[] = []; uv: number[] = []; rect: number[] = []; idx: number[] = [];
  /** 超高層用: 頂点ごとの 窓の数 (区画の中の スパン × 階)。null = 使わない (ふつうの建物) */
  cell: number[] | null = null;
  /** 次に足す面の 窓の数 */
  curCell: [number, number] = [0, 0];
  private pushCell(n: number) { if (this.cell) for (let i = 0; i < n; i++) this.cell.push(this.curCell[0], this.curCell[1]); }
  /** 四角形 (頂点ごとの uv) */
  quadUV(a: number[], b: number[], c: number[], d: number[], color: THREE.Color, uv: number[], r: Rect) {
    const k = this.pos.length / 3;
    this.pos.push(...a, ...b, ...c, ...d);
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    for (let i = 0; i < 4; i++) { this.nor.push(nx, ny, nz); this.col.push(color.r, color.g, color.b); this.rect.push(...r); }
    this.uv.push(...uv);
    this.idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
    this.pushCell(4);
  }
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
    this.pushCell(4);
  }
  tri(a: number[], b: number[], c: number[], color: THREE.Color, r: Rect) {
    const k = this.pos.length / 3;
    this.pos.push(...a, ...b, ...c);
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    for (let i = 0; i < 3; i++) { this.nor.push(nx, ny, nz); this.col.push(color.r, color.g, color.b); this.rect.push(...r); this.uv.push(0.5, 0.5); }
    this.idx.push(k, k + 1, k + 2);
    this.pushCell(3);
  }
  get empty() { return this.idx.length === 0; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('arect', new THREE.Float32BufferAttribute(this.rect, 4));
    if (this.cell) g.setAttribute('acell', new THREE.Float32BufferAttribute(this.cell, 2));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

const tmpC = new THREE.Color(), tmpR = new THREE.Color(), tmpP = new THREE.Color();
/** 段 (D4) の色: 上面 (砂利と土の庭)・石積み・天端の笠石 */
const T_TOP = 0xa89f8c, T_STONE = 0xe2ded6, T_CAP = 0xb4b1aa;
/** 敷地の造成 (D4): 段の上面、石積みの壁 (外向き、目地は 世界の高さでそろえる)、天端の笠石 */
function addTerrace(buf: BBuf, t: Terrace) {
  const y = t.y, cap = 0.18;
  buf.quad([t.x0, y, t.z0], [t.x0, y, t.z1], [t.x1, y, t.z1], [t.x1, y, t.z0], tmpP.set(T_TOP), [0, 0, 1, 1], R_PLAIN);
  for (const w of t.walls) {
    const len = Math.hypot(w.bx - w.ax, w.bz - w.az), u0 = (w.ax + w.az) / 2, u1 = u0 + len / 2;
    buf.quadUV([w.ax, w.ya, w.az], [w.bx, w.yb, w.bz], [w.bx, y - cap, w.bz], [w.ax, y - cap, w.az], tmpP.set(T_STONE), [u0, w.ya / 2, u1, w.yb / 2, u1, (y - cap) / 2, u0, (y - cap) / 2], R_STONE);
    buf.quad([w.ax, y - cap, w.az], [w.bx, y - cap, w.bz], [w.bx, y + 0.02, w.bz], [w.ax, y + 0.02, w.az], tmpP.set(T_CAP), [0, 0, 1, 1], R_PLAIN);
  }
}
/** 基壇 (建物の床より下の 見えている基礎) の色: コンクリート */
const PLINTH = 0x9c9a94;
/** 建物1棟をバッファへ */
export function addBuilding(buf: BBuf, b: Building) {
  if (b.mall) { addMall(buf, b); return; }
  if (b.terrace) addTerrace(buf, b.terrace);
  const wall = tmpC.set(b.wall), roof = tmpR.set(b.roofColor);
  const C = [[b.x0, b.z0], [b.x0, b.z1], [b.x1, b.z1], [b.x1, b.z0]];
  const bay = SCALE.building.bay;
  const tile = b.kind === 'office' ? R_OFFICE : b.kind === 'old' ? R_OLD : R_HOUSE;
  const rows = b.kind === 'old' ? 4 : 8;
  // 階の帯: 1 階の床から上へ。1階が店舗ならそこだけ店舗の区画。床より 1 m 以上 低い地面がある建物は 下に基壇 (コンクリート)
  const top = b.y1, floor = b.floor ?? b.y0 + 0.3, groundTop = floor + b.fh;
  const plinth = floor - b.y0 > 1.3, y0 = plinth ? floor : b.y0, base = tmpP.set(PLINTH);
  const off = (b.seed % 8) / 8, voff = (Math.floor(b.seed / 8) % rows) / rows;
  for (let k = 0; k < 4; k++) {
    const [ax, az] = C[k], [bx, bz] = C[(k + 1) % 4];
    const len = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.round(len / bay)) / 8;
    if (plinth) buf.quad([ax, b.y0, az], [bx, b.y0, bz], [bx, floor, bz], [ax, floor, az], base, [0, 0, 1, 1], R_PLAIN);
    if (b.shop) {
      buf.quad([ax, y0, az], [bx, y0, bz], [bx, groundTop, bz], [ax, groundTop, az], wall, [off, 0, off + n, (groundTop - y0) / b.fh * 0.92], R_SHOP);
      buf.quad([ax, groundTop, az], [bx, groundTop, bz], [bx, top, bz], [ax, top, az], wall, [off, voff, off + n, voff + (top - groundTop) / b.fh / rows], tile);
    } else {
      // 床より下の部分は窓の割り付けに入れない (窓の帯は 床から)
      const v0 = voff - (floor - y0) / b.fh / rows;
      buf.quad([ax, y0, az], [bx, y0, bz], [bx, top, bz], [ax, top, az], wall, [off, v0, off + n, voff + (top - floor) / b.fh / rows], tile);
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
/** 超高層の部品の外形 (長方形 / 角を落とした八角形)。addBuilding の C と同じ回り */
function outline(x0: number, z0: number, x1: number, z1: number, c: number): number[][] {
  if (c <= 0.05) return [[x0, z0], [x0, z1], [x1, z1], [x1, z0]];
  return [[x0, z0 + c], [x0, z1 - c], [x0 + c, z1], [x1 - c, z1], [x1, z1 - c], [x1, z0 + c], [x1 - c, z0], [x0 + c, z0]];
}
const SKIN_RECT: Record<PartSkin, Rect> = { glass: R_GLASS, office: R_OFFICE, res: R_RES, shop: R_SHOP, roof: R_PLAIN, plain: R_PLAIN, lit: R_LIT, red: R_RED };
/** 区画の中の スパン × 階 (シェーダが 窓ごとに点ける)。0 = アトラスの模様のまま */
const SKIN_CELL: Record<PartSkin, [number, number]> = { glass: [8, 4], res: [8, 2], office: [0, 0], shop: [0, 0], roof: [0, 0], plain: [0, 0], lit: [0, 0], red: [0, 0] };
const SKIN_ROWS: Record<PartSkin, number> = { glass: 4, res: 2, office: 8, shop: 1, roof: 1, plain: 1, lit: 1, red: 1 };
const PLAIN_COL: Partial<Record<PartSkin, number>> = { roof: 0x8e8e8a, plain: 0xa8a8a4, lit: 0xe8e8e8, red: 0xb03028 };

/** 超高層 1 棟 (C4)。部品ごとに 側面 (窓の帯は 階にそろえ、周りを回って続く) と 上面 (平ら・斜め・四角錐) */
export function addTower(buf: BBuf, b: Building) {
  const parts = towerParts(b.tower!, b);
  const wall = new THREE.Color(b.wall), tint = new THREE.Color();
  const bay = SCALE.building.bay, off = (b.seed % 8) / 8;
  for (const p of parts) {
    const ring = outline(p.x0, p.z0, p.x1, p.z1, p.chamfer);
    const t = p.taper, sx = p.x1 - p.x0, sz = p.z1 - p.z0;
    const top = t > 0 ? outline(p.x0 + t, p.z0 + t, p.x1 - t, p.z1 - t, p.chamfer * Math.max(0, 1 - 2 * t / Math.min(sx, sz))) : ring;
    const yTop = (x: number, z: number) => p.y1 + (p.slant ? p.slant.dy * (p.slant.axis === 0 ? (x - p.x0) / sx : (z - p.z0) / sz) : 0);
    const plain = PLAIN_COL[p.walls];
    const col = plain !== undefined ? tint.set(plain) : p.walls === 'shop' ? wall : wall;
    // 台座: 1 階は店舗、上は 本体と同じ外装 (マンションは 窓の並ぶ壁)
    const upper: PartSkin = b.tower!.skin === 'glass' ? 'glass' : 'office';
    let u = off;
    for (let k = 0; k < ring.length; k++) {
      const [ax, az] = ring[k], [bx, bz] = ring[(k + 1) % ring.length], [tax, taz] = top[k], [tbx, tbz] = top[(k + 1) % ring.length];
      const len = Math.hypot(bx - ax, bz - az), du = Math.max(0.25, Math.round(len / bay)) / 8;
      const ya = yTop(tax, taz), yb = yTop(tbx, tbz);
      const band = (skin: PartSkin, y0: number, y1a: number, y1b: number, base: number, fh: number, ta: number[], tb: number[]) => {
        const rows = SKIN_ROWS[skin], v0 = (y0 - base) / fh / rows, v1a = (y1a - base) / fh / rows, v1b = (y1b - base) / fh / rows;
        buf.curCell = SKIN_CELL[skin];
        const c = PLAIN_COL[skin] !== undefined ? tint.set(PLAIN_COL[skin]!) : col;
        const plainUv = PLAIN_COL[skin] !== undefined;
        buf.quadUV([ax, y0, az], [bx, y0, bz], [tb[0], y1b, tb[1]], [ta[0], y1a, ta[1]], c,
          plainUv ? [0, 0, 1, 0, 1, 1, 0, 1] : [u, v0, u + du, v0, u + du, v1b, u, v1a], SKIN_RECT[skin]);
      };
      // 基壇: 最下段の部品が 床より 1 m 以上 下まで 下りている所 (敷地の低い側)
      const py0 = p.base - p.y0 > 1.3 ? p.base : p.y0;
      if (py0 > p.y0) {
        buf.curCell = [0, 0];
        buf.quadUV([ax, p.y0, az], [bx, p.y0, bz], [bx, py0, bz], [ax, py0, az], tmpP.set(PLINTH), [0, 0, 1, 0, 1, 1, 0, 1], R_PLAIN);
      }
      if (p.walls === 'shop') {
        const g1 = p.base + PODIUM_FH;
        // 1 階 (店舗) は 縦に まっすぐ
        buf.curCell = [0, 0];
        buf.quadUV([ax, py0, az], [bx, py0, bz], [bx, g1, bz], [ax, g1, az], wall, [u, 0, u + du, 0, u + du, (g1 - py0) / PODIUM_FH * 0.92, u, (g1 - py0) / PODIUM_FH * 0.92], R_SHOP);
        if (p.y1 > g1 + 0.1) {
          const fhU = upper === 'glass' ? PODIUM_FH : SCALE.floor.shop;
          const rows = SKIN_ROWS[upper];
          buf.curCell = SKIN_CELL[upper];
          buf.quadUV([ax, g1, az], [bx, g1, bz], [bx, p.y1, bz], [ax, p.y1, az], wall, [u, 0, u + du, 0, u + du, (p.y1 - g1) / fhU / rows, u, (p.y1 - g1) / fhU / rows], SKIN_RECT[upper]);
        }
      } else band(p.walls, py0, ya, yb, p.base, p.fh, [tax, taz], [tbx, tbz]);
      u += du;
    }
    // 上面
    buf.curCell = [0, 0];
    const capCol = tint.set(PLAIN_COL[p.cap] ?? 0x5a6670);
    const capR = p.cap === 'glass' || p.cap === 'office' || p.cap === 'res' ? R_PLAIN : SKIN_RECT[p.cap];
    if (p.apex) {
      const cx = (p.x0 + p.x1) / 2, cz = (p.z0 + p.z1) / 2, ay = p.y1 + p.apex;
      const roofC = tint.set(0x6f7a84);
      for (let k = 0; k < top.length; k++) { const a = top[k], c = top[(k + 1) % top.length]; buf.tri([a[0], p.y1, a[1]], [c[0], p.y1, c[1]], [cx, ay, cz], roofC, R_PLAIN); }
    } else {
      // 扇形 (外形は凸): 回りの向きを 上向きの法線に
      for (let k = 1; k < top.length - 1; k++) {
        const a = top[0], c1 = top[k], c2 = top[k + 1];
        buf.tri([a[0], yTop(a[0], a[1]), a[1]], [c1[0], yTop(c1[0], c1[1]), c1[1]], [c2[0], yTop(c2[0], c2[1]), c2[1]], capCol, capR);
      }
    }
  }
  buf.curCell = [0, 0];
}

/**
 * ショッピングモール (C5): 窓の少ない 大きな箱。1 階は 店の並ぶ面 (北・西 = 駐車場の側)、上は 外装の板と 階ごとの帯。
 * 入口は 2 階分の ガラスの吹き抜け (張り出し) と 庇。屋上は 駐車場 (舗装・手すり壁・天窓)、東に 屋上へ上がる 斜路の棟
 */
function addMall(buf: BBuf, b: Building) {
  const m = b.mall!, c = new THREE.Color(), H = b.floors * b.fh, roofY = b.y1 - 1.1, g = roofY - H, top = b.y1;
  const wall = new THREE.Color(b.wall), band = new THREE.Color(0x8c8f94), dark = new THREE.Color(0x4a4e54);
  const ym = g - b.y0 > 1.3 ? g : b.y0;     // 床より 1 m 以上 低い地面の所は 基壇
  const C = [[b.x0, b.z0], [b.x0, b.z1], [b.x1, b.z1], [b.x1, b.z0]];
  // 辺 k (C の k → k+1) が 向いている方位: 0 = 西, 1 = 南, 2 = 東, 3 = 北
  const atria = mallAtria(b);
  for (let k = 0; k < 4; k++) {
    const [ax, az] = C[k], [bx, bz] = C[(k + 1) % 4], len = Math.hypot(bx - ax, bz - az), tx = (bx - ax) / len, tz = (bz - az) / len;
    const nx = tz, nz = -tx;   // 外向き
    const front = k === 0 || k === 3;
    // 吹き抜けの区間 (辺の上の t)
    const cuts: [number, number][] = [];
    for (const r of atria) {
      const onEdge = k === 3 ? r[3] === b.z0 : k === 1 ? r[1] === b.z1 : k === 2 ? r[0] === b.x1 : r[2] === b.x0;
      if (!onEdge) continue;
      const t0 = ((k === 0 || k === 2 ? r[1] : r[0]) - (k === 0 || k === 2 ? az : ax)) * (k === 0 || k === 2 ? tz : tx);
      const t1 = ((k === 0 || k === 2 ? r[3] : r[2]) - (k === 0 || k === 2 ? az : ax)) * (k === 0 || k === 2 ? tz : tx);
      cuts.push([Math.min(t0, t1), Math.max(t0, t1)]);
    }
    cuts.sort((p, q) => p[0] - q[0]);
    const P = (t: number, y: number, o = 0) => [ax + tx * t + nx * o, y, az + tz * t + nz * o];
    const atH = g + ATRIUM.floors * b.fh;
    let t = 0;
    const seg = (t0: number, t1: number, hole: boolean) => {
      if (t1 - t0 < 0.05) return;
      const n = (t1 - t0) / SCALE.building.bay / 8, u0 = t0 / SCALE.building.bay / 8;
      const yb = hole ? atH : g + b.fh;
      if (ym > b.y0) buf.quad(P(t0, b.y0), P(t1, b.y0), P(t1, ym), P(t0, ym), tmpP.set(PLINTH), [0, 0, 1, 1], R_PLAIN);
      if (!hole) {
        if (front) buf.quad(P(t0, ym), P(t1, ym), P(t1, g + b.fh), P(t0, g + b.fh), wall, [u0, 0, u0 + n, b.fh / b.fh * 0.92], R_SHOP);
        else buf.quad(P(t0, ym), P(t1, ym), P(t1, g + b.fh), P(t0, g + b.fh), wall, [0, 0, 1, 1], R_PLAIN);
      }
      buf.quad(P(t0, yb), P(t1, yb), P(t1, top), P(t0, top), wall, [0, 0, 1, 1], R_PLAIN);
      // 階ごとの 帯 (少し外へ)
      for (let f = 1; f <= b.floors; f++) {
        const y = g + f * b.fh; if (y < yb + 0.1) continue;
        buf.quad(P(t0, y - 0.7, 0.08), P(t1, y - 0.7, 0.08), P(t1, y, 0.08), P(t0, y, 0.08), band, [0, 0, 1, 1], R_PLAIN);
      }
      // 正面の 3 階: 横長の 窓の帯
      if (front) buf.quad(P(t0, g + 2 * b.fh + 1.2, 0.05), P(t1, g + 2 * b.fh + 1.2, 0.05), P(t1, g + 3 * b.fh - 1.0, 0.05), P(t0, g + 3 * b.fh - 1.0, 0.05), wall, [u0, 0, u0 + n, 0.25], R_GLASS);
    };
    for (const [c0, c1] of cuts) { seg(t, c0, false); seg(c0, c1, true); t = c1; }
    seg(t, len, false);
    // 屋上の手すり壁の内側
    buf.quad(P(len, roofY, -0.3), P(0, roofY, -0.3), P(0, top, -0.3), P(len, top, -0.3), dark.clone().lerp(wall, 0.6), [0, 0, 1, 1], R_PLAIN);
    buf.quad(P(0, top), P(len, top), P(len, top, -0.3), P(0, top, -0.3), c.set(0xc8c4bc), [0, 0, 1, 1], R_PLAIN);
  }
  // 屋上 (駐車場の舗装)
  buf.quad([b.x0, roofY, b.z0], [b.x0, roofY, b.z1], [b.x1, roofY, b.z1], [b.x1, roofY, b.z0], c.set(0x5d6064), [0, 0, 1, 1], R_PLAIN);
  // 天窓 (ガラスの ふくらみ)
  const [sx0, sz0, sx1, sz1] = m.skylight;
  const sk = new THREE.Color(0xa8c0d0);
  addBox(buf, sx0, sz0, sx1, sz1, roofY, roofY + 1.0, c.set(0xb8b4ac));
  buf.quad([sx0 + 1, roofY + 1.0, sz0 + 1], [sx0 + 1, roofY + 1.0, sz1 - 1], [(sx0 + sx1) / 2, roofY + 3.2, sz1 - 1], [(sx0 + sx1) / 2, roofY + 3.2, sz0 + 1], sk, [0, 0, 8, 1], R_GLASS);
  buf.quad([sx1 - 1, roofY + 1.0, sz1 - 1], [sx1 - 1, roofY + 1.0, sz0 + 1], [(sx0 + sx1) / 2, roofY + 3.2, sz0 + 1], [(sx0 + sx1) / 2, roofY + 3.2, sz1 - 1], sk, [0, 0, 8, 1], R_GLASS);
  // 入口の吹き抜け: ガラスの箱 + 庇
  for (const [x0, z0, x1, z1] of atria) {
    const R = [[x0, z0], [x0, z1], [x1, z1], [x1, z0]], yt = g + ATRIUM.floors * b.fh + 1.0;
    for (let k = 0; k < 4; k++) {
      const [ax, az] = R[k], [bx, bz] = R[(k + 1) % 4], l = Math.hypot(bx - ax, bz - az) / 4 / 8;
      buf.quad([ax, ym, az], [bx, ym, bz], [bx, yt, bz], [ax, yt, az], c.set(0xe8eef2), [0, 0, l, (yt - g) / b.fh / 4], R_GLASS);
    }
    buf.quad([x0, yt, z0], [x0, yt, z1], [x1, yt, z1], [x1, yt, z0], c.set(0xd0d0cc), [0, 0, 1, 1], R_PLAIN);
    // 庇 (入口の前へ 3 m)
    const w = x1 - x0 > z1 - z0, cy = g + 4.2;
    const e = w ? [x0 - 2, (z0 + z1) / 2 < (b.z0 + b.z1) / 2 ? z0 - 3 : z0, x1 + 2, (z0 + z1) / 2 < (b.z0 + b.z1) / 2 ? z1 : z1 + 3]
      : [(x0 + x1) / 2 < (b.x0 + b.x1) / 2 ? x0 - 3 : x0, z0 - 2, (x0 + x1) / 2 < (b.x0 + b.x1) / 2 ? x1 : x1 + 3, z1 + 2];
    addBox(buf, e[0], e[1], e[2], e[3], cy, cy + 0.45, c.set(0xb02030));
  }
  // 斜路の棟 (屋上へ上がる)。開いた階の帯 (暗い) と コンクリートの帯
  const [rx0, rz0, rx1, rz1] = m.ramp, RC = [[rx0, rz0], [rx0, rz1], [rx1, rz1], [rx1, rz0]], con = new THREE.Color(0xcdc8be);
  for (let k = 0; k < 4; k++) {
    const [ax, az] = RC[k], [bx, bz] = RC[(k + 1) % 4];
    for (let y = b.y0; y < top - 0.01; y += 2.75) {
      const y1 = Math.min(top, y + 1.15), y2 = Math.min(top, y + 2.75);
      buf.quad([ax, y, az], [bx, y, bz], [bx, y1, bz], [ax, y1, az], con, [0, 0, 1, 1], R_PLAIN);
      if (y2 > y1) buf.quad([ax, y1, az], [bx, y1, bz], [bx, y2, bz], [ax, y2, az], dark, [0, 0, 1, 1], R_PLAIN);
    }
  }
  buf.quad([rx0, top, rz0], [rx0, top, rz1], [rx1, top, rz1], [rx1, top, rz0], con, [0, 0, 1, 1], R_PLAIN);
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
  private sigMats: Float32Array;
  /** 描いている信号の番号 (近い順ではなく 番号順) */
  private sigNear: number[] = [];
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
    // 灯の行列は 1 回だけ計算し、近くの信号 (小物と同じ半径) の分だけ 前へ詰めて描く (C8: 瑞都は 信号 970 基)
    this.sigMats = new Float32Array(data.signals.length * 3 * 16);
    data.signals.forEach((sg, k) => {
      for (let j = 0; j < 3; j++) {
        this.place(sg, 4.6 + j * 0.4, SCALE.signal.height - 0.05, 0.16);
        this.m.toArray(this.sigMats, (k * 3 + j) * 16);
        this.sigLamps.setColorAt(k * 3 + j, new THREE.Color(0x222222));
      }
    });
    this.sigLamps.count = 0;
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
    const moved = Math.hypot(cam.x - this.last.x, cam.z - this.last.z) >= 25;
    if (moved) {
      const R2 = this.radius * this.radius, arr = this.sigLamps.instanceMatrix.array as Float32Array;
      this.sigNear = [];
      this.signals.forEach((sg, k) => { if ((sg.x - cam.x) ** 2 + (sg.z - cam.z) ** 2 < R2) this.sigNear.push(k); });
      this.sigNear.forEach((k, n) => arr.set(this.sigMats.subarray(k * 48, k * 48 + 48), n * 48));
      this.sigLamps.count = this.sigNear.length * 3; this.sigLamps.instanceMatrix.needsUpdate = true;
    }
    if (key !== this.phase || moved) {
      this.phase = key;
      const ON = [new THREE.Color(0x19e6a8), new THREE.Color(0xffc21a), new THREE.Color(0xff3020)], OFF = new THREE.Color(0x26292c);
      this.sigNear.forEach((k, n) => { const sg = this.signals[k], p = ph(sg.axis, sg.plan); for (let j = 0; j < 3; j++) this.sigLamps.setColorAt(n * 3 + j, j === p ? ON[j] : OFF); });
      if (this.sigLamps.instanceColor) this.sigLamps.instanceColor.needsUpdate = true;
    }
    if (!moved) return;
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

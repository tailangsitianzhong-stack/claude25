/**
 * 標識の絵柄のアトラス: roadside.ts の Face.key ごとに1回だけ描き、棚詰めで1枚のテクスチャに並べる。
 * 規制 (速度)・警戒 (屈曲・落石)・補助 (推奨速度)・矢羽根・案内 (緑・青)・トンネルの名板。地名は架空。
 */
import * as THREE from 'three';
import { makeCanvas } from '../../textures';
import type { Face } from './roadside';

const SIZE = 2048;
const PPM = 110;          // 1 m あたりの画素
const FONT = '"Noto Sans JP","Hiragino Sans","Yu Gothic",system-ui,sans-serif';

export interface SignAtlas {
  texture: THREE.Texture;
  emissive: THREE.Texture;
  /** key → UV (u0, v0, u1, v1)。v は下から */
  uv: Map<string, [number, number, number, number]>;
  /** 柱など無地 (白) の点の UV */
  white: [number, number];
}

function drawFace(g: CanvasRenderingContext2D, key: string, w: number, h: number) {
  const [kind, ...rest] = key.split(/[:|]/);
  const YEL = '#f5c400', BLK = '#111';
  const text = (t: string, x: number, y: number, size: number, color: string, weight = 700, align: CanvasTextAlign = 'center') => {
    g.fillStyle = color; g.font = `${weight} ${size}px ${FONT}`; g.textAlign = align; g.textBaseline = 'middle';
    let s = size;
    while (g.measureText(t).width > w * 0.92 && s > 8) { s -= 2; g.font = `${weight} ${s}px ${FONT}`; }
    g.fillText(t, x, y);
  };
  const diamond = () => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
    g.save(); g.translate(w / 2, h / 2); g.rotate(Math.PI / 4);
    const s = w / Math.SQRT2 * 0.98;
    g.fillStyle = BLK; g.fillRect(-s / 2, -s / 2, s, s);
    g.fillStyle = YEL; g.fillRect(-s / 2 + w * 0.035, -s / 2 + w * 0.035, s - w * 0.07, s - w * 0.07);
    g.restore();
  };
  if (kind === 'lim') {
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
    g.beginPath(); g.arc(w / 2, h / 2, w * 0.48, 0, Math.PI * 2); g.fillStyle = '#d0201c'; g.fill();
    g.beginPath(); g.arc(w / 2, h / 2, w * 0.36, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
    text(rest[0], w / 2, h * 0.53, w * 0.36, '#1d4fa0', 700);
    return;
  }
  if (kind === 'curve') {
    diamond();
    const right = rest[0][0] === 'R', hair = rest[0].length > 1;
    g.save(); g.translate(w / 2, h / 2); if (!right) g.scale(-1, 1);
    g.strokeStyle = BLK; g.lineWidth = w * 0.075; g.lineCap = 'butt'; g.lineJoin = 'round';
    g.beginPath();
    if (hair) {         // つづら折り: 右 → 左 に折り返す
      g.moveTo(-w * 0.12, h * 0.28); g.lineTo(-w * 0.12, h * 0.02); g.quadraticCurveTo(-w * 0.12, -h * 0.12, w * 0.02, -h * 0.12); g.quadraticCurveTo(w * 0.14, -h * 0.12, w * 0.14, -h * 0.02);
      g.stroke();
      g.beginPath(); g.moveTo(w * 0.14, -h * 0.02); g.lineTo(w * 0.14, h * 0.06); g.stroke();
      g.fillStyle = BLK; g.beginPath(); g.moveTo(w * 0.04, h * 0.04); g.lineTo(w * 0.24, h * 0.04); g.lineTo(w * 0.14, h * 0.2); g.closePath(); g.fill();
    } else {
      g.moveTo(-w * 0.08, h * 0.28); g.lineTo(-w * 0.08, -h * 0.02); g.quadraticCurveTo(-w * 0.08, -h * 0.13, w * 0.06, -h * 0.13);
      g.stroke();
      g.fillStyle = BLK; g.beginPath(); g.moveTo(w * 0.05, -h * 0.25); g.lineTo(w * 0.24, -h * 0.13); g.lineTo(w * 0.05, -h * 0.01); g.closePath(); g.fill();
    }
    g.restore();
    return;
  }
  if (kind === 'warn') {          // 落石のおそれあり
    diamond();
    g.fillStyle = BLK;
    g.beginPath(); g.moveTo(w * 0.3, h * 0.3); g.lineTo(w * 0.3, h * 0.72); g.lineTo(w * 0.52, h * 0.72); g.closePath(); g.fill();
    for (const [x, y, r] of [[0.52, 0.36, 0.05], [0.6, 0.5, 0.06], [0.66, 0.66, 0.07]]) { g.beginPath(); g.arc(w * x, h * y, w * r, 0, Math.PI * 2); g.fill(); }
    return;
  }
  if (kind === 'adv') {
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#1d4fa0'; g.lineWidth = h * 0.06; g.strokeRect(h * 0.05, h * 0.05, w - h * 0.1, h - h * 0.1);
    text(`推奨 ${rest[0]} km/h`, w / 2, h * 0.52, h * 0.55, '#1d4fa0', 700);
    return;
  }
  if (kind === 'chev') {
    g.fillStyle = YEL; g.fillRect(0, 0, w, h);
    g.fillStyle = BLK;
    const right = rest[0] === 'R';
    g.save(); g.translate(w / 2, h / 2); if (!right) g.scale(-1, 1);
    for (const dy of [-0.2, 0.2]) {
      g.beginPath(); g.moveTo(-w * 0.32, h * (dy - 0.17)); g.lineTo(w * 0.05, h * dy); g.lineTo(-w * 0.32, h * (dy + 0.17)); g.lineTo(-w * 0.12, h * dy); g.closePath(); g.fill();
      g.beginPath(); g.moveTo(-w * 0.02, h * (dy - 0.17)); g.lineTo(w * 0.35, h * dy); g.lineTo(-w * 0.02, h * (dy + 0.17)); g.lineTo(w * 0.18, h * dy); g.closePath(); g.fill();
    }
    g.restore();
    return;
  }
  if (kind === 'guide') {
    const bg = rest[0] === 'green' ? '#0f7b45' : rest[0] === 'red' ? '#c0392b' : '#1d4fa0';
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#fff'; g.lineWidth = Math.max(3, h * 0.03); g.strokeRect(h * 0.05, h * 0.05, w - h * 0.1, h - h * 0.1);
    const title = rest[1] ?? '', sub = rest[2] ?? '';
    if (sub) { text(title, w / 2, h * 0.4, h * 0.36, '#fff', 700); text(sub, w / 2, h * 0.76, h * 0.17, '#fff', 500); }
    else text(title, w / 2, h * 0.52, h * 0.55, '#fff', 700);
    return;
  }
  if (kind === 'plate') {
    g.fillStyle = '#2c2f33'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#c9c9c4'; g.lineWidth = h * 0.05; g.strokeRect(h * 0.05, h * 0.05, w - h * 0.1, h - h * 0.1);
    text(rest[0] ?? '', w * 0.42, h * 0.52, h * 0.52, '#f2f2ee', 700);
    text(rest[1] ?? '', w * 0.86, h * 0.56, h * 0.3, '#f2f2ee', 500);
    return;
  }
  g.fillStyle = '#ccc'; g.fillRect(0, 0, w, h);
}

export function buildSignAtlas(faces: Face[], aniso: number): SignAtlas {
  const { c, ctx } = makeCanvas(SIZE, SIZE);
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, SIZE, SIZE);
  const uv = new Map<string, [number, number, number, number]>();
  const uniq = new Map<string, Face>();
  for (const f of faces) if (!uniq.has(f.key)) uniq.set(f.key, f);
  // 背の高い順に棚へ
  const list = [...uniq.values()].sort((a, b) => b.h - a.h);
  let x = 4, y = 4 + 16, shelf = 0;          // 左上 16 px は無地 (柱用)
  const rects: { f: Face; x: number; y: number; w: number; h: number }[] = [];
  let scale = PPM;
  // はみ出す場合は縮める
  for (let tries = 0; tries < 6; tries++) {
    rects.length = 0; x = 4; y = 24; shelf = 0;
    let ok = true;
    for (const f of list) {
      const w = Math.ceil(f.w * scale), h = Math.ceil(f.h * scale);
      if (x + w + 4 > SIZE) { x = 4; y += shelf + 6; shelf = 0; }
      if (y + h + 4 > SIZE) { ok = false; break; }
      rects.push({ f, x, y, w, h }); x += w + 6; shelf = Math.max(shelf, h);
    }
    if (ok) break;
    scale *= 0.8;
  }
  for (const r of rects) {
    ctx.save(); ctx.translate(r.x, r.y);
    ctx.beginPath(); ctx.rect(0, 0, r.w, r.h); ctx.clip();
    drawFace(ctx, r.f.key, r.w, r.h);
    ctx.restore();
    const i = 1.5;
    uv.set(r.f.key, [(r.x + i) / SIZE, 1 - (r.y + r.h - i) / SIZE, (r.x + r.w - i) / SIZE, 1 - (r.y + i) / SIZE]);
  }
  // 夜の再帰反射 (柱の無地は光らせない)
  const e = makeCanvas(SIZE, SIZE);
  e.ctx.drawImage(c, 0, 0);
  e.ctx.fillStyle = '#000'; e.ctx.fillRect(0, 0, 20, 20);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = aniso; tex.generateMipmaps = true;
  const emi = new THREE.CanvasTexture(e.c); emi.colorSpace = THREE.SRGBColorSpace;
  return { texture: tex, emissive: emi, uv, white: [8 / SIZE, 1 - 8 / SIZE] };
}

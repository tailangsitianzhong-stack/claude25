import * as THREE from 'three';

export function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeCanvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return { c, ctx: c.getContext('2d')! };
}

function noise(ctx: CanvasRenderingContext2D, w: number, h: number, base: [number, number, number], amp: number, rnd: () => number) {
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const n = (rnd() - 0.5) * amp;
    img.data[i * 4] = base[0] + n;
    img.data[i * 4 + 1] = base[1] + n;
    img.data[i * 4 + 2] = base[2] + n;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

function finish(c: HTMLCanvasElement, aniso: number, repeatS: boolean, srgb = true) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = repeatS ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = aniso;
  return t;
}

/** u: 道幅方向 0..1, v: 進行方向 (20m で1周) */
export function asphaltTexture(aniso: number) {
  const W = 256, H = 512;
  const { c, ctx } = makeCanvas(W, H);
  const rnd = mulberry32(7);
  noise(ctx, W, H, [66, 67, 70], 34, rnd);
  // タイヤ跡
  for (const x of [0.28, 0.72]) {
    const g = ctx.createLinearGradient((x - 0.1) * W, 0, (x + 0.1) * W, 0);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.5, 'rgba(0,0,0,.18)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect((x - 0.1) * W, 0, 0.2 * W, H);
  }
  // 補修跡
  for (let i = 0; i < 14; i++) {
    ctx.fillStyle = `rgba(0,0,0,${0.05 + rnd() * 0.08})`;
    ctx.fillRect(rnd() * W, rnd() * H, 20 + rnd() * 80, 6 + rnd() * 30);
  }
  ctx.fillStyle = '#e9e9e4';
  ctx.fillRect(W * 0.03, 0, 5, H);
  ctx.fillRect(W * 0.97 - 5, 0, 5, H);
  ctx.fillRect(W * 0.5 - 2.5, 0, 5, H * 0.35);
  return finish(c, aniso, false);
}

export function grassTexture(aniso: number) {
  const W = 256;
  const { c, ctx } = makeCanvas(W, W);
  const rnd = mulberry32(21);
  noise(ctx, W, W, [64, 96, 48], 38, rnd);
  for (let i = 0; i < 90; i++) {
    ctx.fillStyle = `rgba(${30 + rnd() * 40},${60 + rnd() * 40},20,0.12)`;
    ctx.beginPath(); ctx.arc(rnd() * W, rnd() * W, 6 + rnd() * 24, 0, 6.3); ctx.fill();
  }
  const t = finish(c, aniso, true);
  return t;
}

export function facadeTextures(aniso: number) {
  const S = 512, cells = 8, cs = S / cells;
  const a = makeCanvas(S, S), b = makeCanvas(S, S);
  const rnd = mulberry32(99);
  noise(a.ctx, S, S, [178, 176, 172], 22, rnd);
  b.ctx.fillStyle = '#000'; b.ctx.fillRect(0, 0, S, S);
  for (let y = 0; y < cells; y++) for (let x = 0; x < cells; x++) {
    const px = x * cs + cs * 0.2, py = y * cs + cs * 0.22, pw = cs * 0.6, ph = cs * 0.52;
    const lit = rnd() < 0.32;
    a.ctx.fillStyle = lit ? '#f1d9a0' : (rnd() < 0.5 ? '#2a3848' : '#35465a');
    a.ctx.fillRect(px, py, pw, ph);
    if (!lit) { a.ctx.fillStyle = 'rgba(255,255,255,.15)'; a.ctx.fillRect(px, py, pw * 0.4, ph * 0.3); }
    if (lit) { b.ctx.fillStyle = '#ffd78a'; b.ctx.fillRect(px, py, pw, ph); }
    a.ctx.fillStyle = 'rgba(0,0,0,.25)'; a.ctx.fillRect(px - 2, py + ph, pw + 4, 3);
  }
  return { map: finish(a.c, aniso, true), emissive: finish(b.c, aniso, true) };
}

export function checkerBanner(aniso: number) {
  const { c, ctx } = makeCanvas(512, 64);
  const s = 16;
  for (let y = 0; y < 64 / s; y++) for (let x = 0; x < 512 / s; x++) {
    ctx.fillStyle = (x + y) % 2 ? '#111' : '#f4f4f4';
    ctx.fillRect(x * s, y * s, s, s);
  }
  ctx.fillStyle = 'rgba(0,0,0,.75)'; ctx.fillRect(150, 10, 212, 44);
  ctx.fillStyle = '#fff'; ctx.font = 'bold 34px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('START / GOAL', 256, 33);
  return finish(c, aniso, false);
}

/** 区画線なしの舗装 (UV はメートル単位で繰り返す) */
export function roadTexture(aniso: number) {
  const W = 256;
  const { c, ctx } = makeCanvas(W, W);
  const rnd = mulberry32(17);
  noise(ctx, W, W, [70, 71, 74], 30, rnd);
  for (let i = 0; i < 10; i++) {
    ctx.fillStyle = `rgba(0,0,0,${0.04 + rnd() * 0.07})`;
    ctx.fillRect(rnd() * W, rnd() * W, 16 + rnd() * 70, 6 + rnd() * 26);
  }
  const t = finish(c, aniso, true);
  return t;
}

/** 地面の細かい模様 (白っぽい灰色。頂点色に掛けて使う) */
export function groundDetailTexture(aniso: number) {
  const W = 256;
  const { c, ctx } = makeCanvas(W, W);
  const rnd = mulberry32(31);
  noise(ctx, W, W, [222, 222, 222], 46, rnd);
  for (let i = 0; i < 120; i++) {
    const v = 150 + rnd() * 90;
    ctx.fillStyle = `rgba(${v},${v},${v},0.16)`;
    ctx.beginPath(); ctx.arc(rnd() * W, rnd() * W, 4 + rnd() * 22, 0, 6.3); ctx.fill();
  }
  return finish(c, aniso, true);
}

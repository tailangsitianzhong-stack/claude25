/**
 * ミニマップ (街のステージ): 地形と道路を一度だけ画像に描いておき、
 * 毎フレームは車の位置を中心に「進行方向が上」に回して切り出す。
 */
import type { TownStage } from './stage/town/index';
import { Ground } from './stage/terrain';
import { TRAIN_LEN, trainLat, type Train } from './stage/town/trains';
import { railFrame } from './stage/town/rail-profile';
import { plotAt } from './stage/town/fields';

/** 田 (苗)・田 (実り)・野菜・麦・耕した畑 */
const CROP_RGB: Record<number, [number, number, number]> = { 1: [62, 96, 52], 2: [118, 110, 54], 3: [58, 84, 44], 4: [112, 104, 64], 5: [84, 68, 50] };

const MPP = 3;   // 下絵の 1 px = 3 m

const ROAD_COLOR: Record<string, string> = {
  expressway: '#5a63d8', avenue: '#ff8a5c', coast: '#4fc3e8', touge: '#ff5c8a', 'touge-wide': '#ffb547', link: '#c9d2dc', rural: '#d8cfa0', farm: '#a8a088',
  arterial: '#f2f2f2', collector: '#e6e6e6', local: '#cfcfcf', railway: '#3a3a3a',
};

export class Minimap {
  private base: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private size = 0;
  private x0: number; private z0: number;
  private rail: import('./stage/roads').Road | null;
  private station: { x: number; z: number } | null;

  constructor(private canvas: HTMLCanvasElement, stage: TownStage) {
    const hf = stage.terrain.hf, kind = stage.terrain.kind;
    this.x0 = hf.x0; this.z0 = hf.z0;
    this.rail = stage.railSide?.rail ?? null;
    this.station = stage.railSide ? { x: stage.railSide.stationX, z: stage.railSide.stationZ } : null;
    const W = Math.ceil(((hf.nx - 1) * hf.step) / MPP), H = Math.ceil(((hf.nz - 1) * hf.step) / MPP);
    this.base = document.createElement('canvas');
    this.base.width = W; this.base.height = H;
    const g = this.base.getContext('2d')!;
    const img = g.createImageData(W, H);
    for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
      const x = hf.x0 + px * MPP, z = hf.z0 + py * MPP;
      const i = Math.min(hf.nx - 1, Math.round((x - hf.x0) / hf.step)), j = Math.min(hf.nz - 1, Math.round((z - hf.z0) / hf.step));
      const k = j * hf.nx + i, h = hf.h[k];
      let r: number, gg: number, b: number;
      const kd = kind[k];
      if (kd === Ground.Sea || h < -0.2) { r = 28; gg = 66; b = 92; }
      else if (kd === Ground.Lot) { r = 92; gg = 92; b = 88; }
      else if (kd === Ground.Sand) { r = 120; gg = 112; b = 86; }
      else if (kd === Ground.River) { r = 40; gg = 90; b = 110; }
      else {
        const t = Math.min(1, Math.max(0, h / 160)); r = 44 + 30 * t; gg = 66 + 14 * t; b = 42 + 22 * t;
        // 田畑: 作物ごとの色 (平らな所だけ)
        const q = stage.kind === 'town' ? plotAt(x, z) : null;
        if (q && q.crop && Math.abs(h - stage.terrain.shaped.sample(x, z)) < 0.25) [r, gg, b] = CROP_RGB[q.crop];
      }
      const o = (py * W + px) * 4; img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = b; img.data[o + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    // 建物
    g.fillStyle = '#7d7a72';
    for (const bd of stage.town.buildings) g.fillRect((bd.x0 - hf.x0) / MPP, (bd.z0 - hf.z0) / MPP, Math.max(1, (bd.x1 - bd.x0) / MPP), Math.max(1, (bd.z1 - bd.z0) / MPP));
    // 田舎の部品: 農家の建物・ビニールハウス (向きのある矩形)
    const rect = (r: { x: number; z: number; ux: number; uz: number; hl: number; hw: number }) => {
      g.beginPath();
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([a, b], k) => {
        const X = (r.x + r.ux * a * r.hl - r.uz * b * r.hw - hf.x0) / MPP, Y = (r.z + r.uz * a * r.hl + r.ux * b * r.hw - hf.z0) / MPP;
        if (k) g.lineTo(X, Y); else g.moveTo(X, Y);
      });
      g.closePath(); g.fill();
    };
    if (stage.farm) {
      g.fillStyle = '#7d7a72';
      for (const s of stage.farm.steads) for (const pt of s.parts) rect(pt);
      g.fillStyle = '#b8c8bf';
      for (const gh of stage.farm.greenhouses) rect(gh);
    }
    // PA・SA・駐車場・岸壁・防波堤
    for (const pad of stage.sites.pads) {
      g.fillStyle = pad.surface === 'asphalt' ? '#6c6f74' : '#9c9a92';
      g.beginPath();
      pad.poly.forEach(([x, z], k) => { const X = (x - hf.x0) / MPP, Y = (z - hf.z0) / MPP; if (k) g.lineTo(X, Y); else g.moveTo(X, Y); });
      g.closePath(); g.fill();
    }
    g.lineCap = 'round'; g.lineJoin = 'round';
    const order = [...stage.net.roads].sort((a, b) => a.rank - b.rank);
    for (const r of order) {
      g.strokeStyle = ROAD_COLOR[r.type] ?? '#ccc';
      g.lineWidth = Math.max(1.6, (r.hw * 2) / MPP);
      g.beginPath();
      for (let i = 0; i < r.n; i++) { const X = (r.x[i] - hf.x0) / MPP, Y = (r.z[i] - hf.z0) / MPP; if (i) g.lineTo(X, Y); else g.moveTo(X, Y); }
      g.stroke();
    }
    // トンネル: 道路の上を暗い破線で
    g.lineCap = 'butt'; g.setLineDash([6, 4]);
    for (const t of stage.roadside.tunnels) {
      const r = t.road;
      g.strokeStyle = 'rgba(10,14,20,.7)'; g.lineWidth = Math.max(1.6, (r.hw * 2) / MPP) + 1;
      g.beginPath();
      for (let i = t.i0; i <= t.i1; i++) { const X = (r.x[i] - hf.x0) / MPP, Y = (r.z[i] - hf.z0) / MPP; if (i > t.i0) g.lineTo(X, Y); else g.moveTo(X, Y); }
      g.stroke();
    }
    g.setLineDash([]);
    // 駅
    if (stage.railSide) { const st = stage.railSide; g.fillStyle = '#fff'; g.strokeStyle = '#1f5fa8'; g.lineWidth = 2; g.beginPath(); g.rect((st.stationX - hf.x0) / MPP - 4, (st.stationZ - hf.z0) / MPP - 4, 8, 8); g.fill(); g.stroke(); }
    // 灯台
    { const L = stage.roadside.lighthouse; if (L) { g.fillStyle = '#fff'; g.beginPath(); g.arc((L.x - hf.x0) / MPP, (L.z - hf.z0) / MPP, 4, 0, Math.PI * 2); g.fill(); } }
    this.ctx = canvas.getContext('2d')!;
  }

  draw(x: number, z: number, heading: number, speed: number, trains: Train[] = []) {
    const c = this.canvas, dpr = Math.min(2, devicePixelRatio || 1), css = c.clientWidth;
    if (!css) return;
    const px = Math.round(css * dpr);
    if (px !== this.size) { c.width = c.height = px; this.size = px; }
    const g = this.ctx, R = px / 2;
    // 速いほど広く (半径 180 m → 420 m)
    const metersR = 180 + Math.min(1, Math.abs(speed) / 40) * 240, s = R / metersR * MPP;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, px, px);
    g.save();
    g.beginPath(); g.arc(R, R, R - 1, 0, Math.PI * 2); g.clip();
    g.fillStyle = '#14202a'; g.fillRect(0, 0, px, px);
    g.translate(R, R);
    g.rotate(heading);           // 進行方向が上
    g.scale(s, s);
    g.translate(-(x - this.x0) / MPP, -(z - this.z0) / MPP);
    g.imageSmoothingEnabled = true;
    g.drawImage(this.base, 0, 0);
    // 電車: 線路の上の車体の長さぶん (橙の太い線)
    if (this.rail && trains.length) {
      g.lineCap = 'butt'; g.strokeStyle = '#ffb02e'; g.lineWidth = 3.2 * dpr / s;
      for (const t of trains) {
        const off = trainLat(t, t.head - t.dir * TRAIN_LEN / 2), a = railFrame(this.rail, t.head), b = railFrame(this.rail, t.head - t.dir * TRAIN_LEN);
        g.beginPath();
        g.moveTo((a.x - a.tz * off - this.x0) / MPP, (a.z + a.tx * off - this.z0) / MPP);
        g.lineTo((b.x - b.tz * off - this.x0) / MPP, (b.z + b.tx * off - this.z0) / MPP);
        g.stroke();
      }
    }
    g.restore();
    // 自車
    g.fillStyle = '#fff'; g.strokeStyle = 'rgba(0,0,0,.6)'; g.lineWidth = 1.5 * dpr;
    g.beginPath(); g.moveTo(R, R - 7 * dpr); g.lineTo(R + 5 * dpr, R + 6 * dpr); g.lineTo(R, R + 3 * dpr); g.lineTo(R - 5 * dpr, R + 6 * dpr); g.closePath(); g.fill(); g.stroke();
    // 北
    const nx = Math.sin(-heading) * -(R - 9 * dpr), ny = -Math.cos(-heading) * (R - 9 * dpr);
    g.fillStyle = '#ff6b4a'; g.font = `700 ${10 * dpr}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('N', R + nx, R + ny);
    g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1 * dpr; g.beginPath(); g.arc(R, R, R - 1, 0, Math.PI * 2); g.stroke();
  }
}

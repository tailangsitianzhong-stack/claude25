/**
 * 瑞都 (山向こうの大都会) — C1 の 試験用の土地。
 * 東の山のトンネル (湾岸高速の続き) から出ると 平らな舗装の造成地。西に 建設中のビル群の影。
 * C2 以降で 潮見と同じ仕組み (道路網・地形・建物・交通・電車) の 本物の街に置き換える。
 * このファイルは 瑞都へ来た時だけ読み込む (game.ts の動的 import)。
 */
import * as THREE from 'three';
import type { Car } from '../../car';
import type { Gate, GroundInfo, Pose, Stage } from '../stage';
import type { Scenery } from '../../world';
import type { Tier } from '../../quality';

/** 試験用の土地の寸法 */
export const CITY_TEST = {
  /** 造成地 (舗装) の範囲 */
  x0: -1400, x1: 1150, z0: -1400, z1: 1400,
  /** トンネル: x = tx0 (坑口) 〜 tx1 (奥の壁)、道路の中心 z = 0、半幅 hw (湾岸高速と同じ 31.5 m) */
  tx0: 1150, tx1: 1500, hw: 15.75, tunnelH: 7.5,
  /** 移動ゾーンの入口 (東へ過ぎると 潮見へ) と 到着の位置 */
  gateX: 1350, arriveX: 1300,
};

const T = CITY_TEST;
/** 左側通行: 西へ向かう時の 左 (+z) の端の車線 (湾岸高速と同じ断面: 中央分離 4 m・内側の路肩 0.75 m・3 車線 3.5 m) */
const LANE_OFF = 2 + 0.75 + 2.5 * 3.5;

export class CityStage implements Stage {
  readonly kind = 'city' as const;
  readonly buildMs: number;
  readonly gates: Gate[];
  /** 当たり判定の壁 (線分) */
  readonly walls: [number, number, number, number][] = [];

  constructor() {
    const t0 = Date.now();
    const W = this.walls, hw = T.hw;
    // 造成地の外周 (東は トンネルの坑口だけ開ける)
    W.push([T.x0, T.z0, T.x1, T.z0], [T.x0, T.z1, T.x1, T.z1], [T.x0, T.z0, T.x0, T.z1]);
    W.push([T.x1, T.z0, T.x1, -hw], [T.x1, hw, T.x1, T.z1]);
    // トンネルの側壁と 奥の壁
    W.push([T.tx0, -hw, T.tx1, -hw], [T.tx0, hw, T.tx1, hw], [T.tx1, -hw, T.tx1, hw]);
    this.gates = [{
      id: 'exp', name: '湾岸高速 (東のトンネル)', x: T.gateX, z: 0, dx: 1, dz: 0, hw: hw + 1,
      to: { map: 'town', gate: 'exp' },
      arrive: { x: T.arriveX, z: LANE_OFF, heading: Math.PI / 2, y: 0 },
    }];
    this.buildMs = Date.now() - t0;
  }

  ground(x: number, z: number, out: GroundInfo) {
    const inTunnel = x > T.tx0 && Math.abs(z) <= T.hw;
    const paved = inTunnel || (x >= T.x0 && x <= T.x1 && z >= T.z0 && z <= T.z1);
    out.y = 0; out.gx = 0; out.gz = 0; out.water = false; out.onRoad = paved;
    out.mu = paved ? 1.1 : 0.7; out.rolling = paved ? 0 : 2.5;
    out.road = inTunnel ? '湾岸高速 (瑞都トンネル)' : x > 600 && Math.abs(z) <= T.hw ? '湾岸高速 (瑞都)' : '瑞都 (造成地)';
    return out;
  }

  collide(car: Car) {
    let hit = 0;
    for (const [ax, az, bx, bz] of this.walls) {
      // 遠い壁は飛ばす (線分の外接箱 + 6 m)
      if (car.x < Math.min(ax, bx) - 6 || car.x > Math.max(ax, bx) + 6 || car.z < Math.min(az, bz) - 6 || car.z > Math.max(az, bz) + 6) continue;
      hit = Math.max(hit, car.collideSegment(ax, az, bx, bz));
    }
    return hit;
  }

  start(): Pose { const a = this.gates[0].arrive; return { x: a.x - 200, z: a.z, heading: a.heading }; }

  respawn(x: number, z: number, heading: number): Pose {
    // 造成地の中へ (トンネルの中なら 西向きの車線)
    if (x > T.tx0 - 5) return { x: Math.min(x, T.arriveX), z: LANE_OFF, heading: Math.PI / 2 };
    return { x: Math.max(T.x0 + 20, Math.min(T.x1 - 20, x)), z: Math.max(T.z0 + 20, Math.min(T.z1 - 20, z)), heading };
  }
}

// ---------------------------------------------------------------- 描画

function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void, repeat = true) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  draw(cv.getContext('2d')!);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/** 道路の白線 (横断方向 = 画像の縦 31.5 m、進む向き = 画像の横 20 m で繰り返し) */
function laneTex() {
  return canvasTex(256, 512, (c) => {
    c.fillStyle = '#4a4f57'; c.fillRect(0, 0, 256, 512);
    const y = (m: number) => (m / 31.5) * 512;
    c.fillStyle = '#e9e9e2';
    for (const m of [2.5, 31.5 - 2.5]) c.fillRect(0, y(m) - 2, 256, 4);                 // 外側線
    for (const m of [15.75 - 2 - 0.75, 15.75 + 2 + 0.75]) c.fillRect(0, y(m) - 2, 256, 4);  // 内側の線
    for (const m of [6, 9.5, 22, 25.5]) c.fillRect(0, y(m) - 1.5, 102, 3);              // 車線境界 (8 m 実線 + 12 m あき)
    c.fillStyle = '#7d7f78'; c.fillRect(0, y(15.75 - 2), 256, y(4));                    // 中央分離帯
  });
}

function windowTex() {
  return canvasTex(64, 128, (c) => {
    c.fillStyle = '#000'; c.fillRect(0, 0, 64, 128);
    for (let j = 0; j < 32; j++) for (let i = 0; i < 8; i++) {
      const on = Math.sin(i * 12.9898 + j * 78.233) * 43758.5453 % 1;
      c.fillStyle = Math.abs(on) > 0.55 ? '#ffd9a0' : '#101418';
      c.fillRect(i * 8 + 2, j * 4 + 1, 5, 2);
    }
  });
}

export class CityScene implements Scenery {
  readonly group = new THREE.Group();
  private mats: THREE.MeshStandardMaterial[] = [];
  private towerMat: THREE.MeshStandardMaterial;
  private tunnelLights: THREE.MeshBasicMaterial;

  constructor(_stage: CityStage) {
    const g = this.group;
    const std = (color: number, o: Partial<THREE.MeshStandardMaterialParameters> = {}) => {
      const m = new THREE.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0, ...o });
      this.mats.push(m); return m;
    };
    // 造成地 (舗装) と まわりの原っぱ
    const field = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), std(0x6f7a58));
    field.rotation.x = -Math.PI / 2; field.position.y = -0.05; field.receiveShadow = true; g.add(field);
    const lot = new THREE.Mesh(new THREE.PlaneGeometry(T.x1 - T.x0, T.z1 - T.z0), std(0x6b6e72));
    lot.rotation.x = -Math.PI / 2; lot.position.set((T.x0 + T.x1) / 2, 0, (T.z0 + T.z1) / 2); lot.receiveShadow = true; g.add(lot);
    // 湾岸高速の続き (x 600 〜 トンネルの奥)
    const L = T.tx1 - 600, lt = laneTex(); lt.repeat.set(L / 20, 1);
    const road = new THREE.Mesh(new THREE.PlaneGeometry(L, T.hw * 2), std(0xffffff, { map: lt }));
    road.rotation.x = -Math.PI / 2; road.position.set(600 + L / 2, 0.02, 0); road.receiveShadow = true; g.add(road);
    // 外周の柵 (低い壁)
    const fence = std(0x9a9d98);
    const wall = (ax: number, az: number, bx: number, bz: number, h: number, m: THREE.Material) => {
      const len = Math.hypot(bx - ax, bz - az);
      const b = new THREE.Mesh(new THREE.BoxGeometry(len, h, 0.4), m);
      b.position.set((ax + bx) / 2, h / 2, (az + bz) / 2); b.rotation.y = -Math.atan2(bz - az, bx - ax); g.add(b);
    };
    wall(T.x0, T.z0, T.x1, T.z0, 1.2, fence); wall(T.x0, T.z1, T.x1, T.z1, 1.2, fence); wall(T.x0, T.z0, T.x0, T.z1, 1.2, fence);
    wall(T.x1, T.z0, T.x1, -T.hw - 8, 1.2, fence); wall(T.x1, T.hw + 8, T.x1, T.z1, 1.2, fence);

    // 東の山 (トンネルが抜ける)。坑口の上は 坑門の高さから登り、トンネルの上を ふさがない
    const H = T.tunnelH, hw = T.hw, PH = H + 6, WING = hw + 48;
    const sst = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const hill = (x: number, z: number) => {
      const base = 170 * Math.max(0, 1 - ((x - 1900) / 750) ** 2 - (z / 1500) ** 2) ** 0.6;   // まるい山
      const ridge = Math.min(40, PH + (x - T.tx0) * 0.5) * (1 - sst(hw + 8, WING, Math.abs(z)));
      return Math.max(base, ridge);
    };
    {
      const X0 = T.tx0, X1 = 2700, Z0 = -1600, Z1 = 1600, nx = 63, nz = 128;
      const geo = new THREE.PlaneGeometry(1, 1, nx, nz), pos = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const u = pos.getX(i) + 0.5, v = pos.getY(i) + 0.5;
        const x = X0 + (X1 - X0) * u, z = Z0 + (Z1 - Z0) * v;
        pos.setXYZ(i, x, hill(x, z) - 0.3, z);
      }
      geo.index!.array.reverse();          // 上向きの面にする (並びを反転)
      geo.computeVertexNormals();
      const mt = new THREE.Mesh(geo, std(0x55663f, { flatShading: true }));
      mt.receiveShadow = true; g.add(mt);
    }
    // 坑門: 山の切り口の形の 板に トンネルの穴
    const conc = std(0xb9b6ad, { side: THREE.DoubleSide }), inner = std(0x55524c, { side: THREE.DoubleSide });
    {
      const sh = new THREE.Shape();
      sh.moveTo(-WING, -1);
      for (let z = -WING; z <= WING + 0.01; z += 4) sh.lineTo(z, Math.max(0.5, hill(T.tx0, z)));
      sh.lineTo(WING, -1); sh.closePath();
      const hole = new THREE.Path(); hole.moveTo(-hw, 0); hole.lineTo(hw, 0); hole.lineTo(hw, H); hole.lineTo(-hw, H); hole.closePath();
      sh.holes.push(hole);
      const face = new THREE.Mesh(new THREE.ShapeGeometry(sh), conc);
      face.rotation.y = -Math.PI / 2; face.position.set(T.tx0, 0, 0); g.add(face);
    }
    // トンネルの内側: 両側の壁・天井・奥の壁 (坑口の側は開けておく)
    const L2 = T.tx1 - T.tx0, cx2 = (T.tx0 + T.tx1) / 2;
    for (const sgn of [-1, 1]) { const w = new THREE.Mesh(new THREE.PlaneGeometry(L2, H), inner); w.position.set(cx2, H / 2, sgn * hw); g.add(w); }
    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(L2, hw * 2), inner); ceil.rotation.x = Math.PI / 2; ceil.position.set(cx2, H, 0); g.add(ceil);
    const endw = new THREE.Mesh(new THREE.PlaneGeometry(hw * 2, H), inner); endw.rotation.y = -Math.PI / 2; endw.position.set(T.tx1, H / 2, 0); g.add(endw);
    // 天井の照明 (2 列)
    this.tunnelLights = new THREE.MeshBasicMaterial({ color: 0xffe2b0 });
    for (const zz of [-hw / 2, hw / 2]) for (let x = T.tx0 + 8; x < T.tx1 - 4; x += 12) {
      const l = new THREE.Mesh(new THREE.BoxGeometry(3, 0.12, 0.4), this.tunnelLights); l.position.set(x, H - 0.1, zz); g.add(l);
    }
    // 案内の板: トンネルの手前 (西向きに出てくる車から見える面と、東へ入る車から見える面)
    const sign = (text: string, sub: string, x: number, face: number) => {
      const t = canvasTex(512, 160, (c) => {
        c.fillStyle = '#1f6b3a'; c.fillRect(0, 0, 512, 160); c.strokeStyle = '#fff'; c.lineWidth = 6; c.strokeRect(6, 6, 500, 148);
        c.fillStyle = '#fff'; c.textAlign = 'center'; c.font = 'bold 54px sans-serif'; c.fillText(text, 256, 78); c.font = '30px sans-serif'; c.fillText(sub, 256, 128);
      }, false);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(14, 4.4), new THREE.MeshBasicMaterial({ map: t, side: THREE.DoubleSide }));
      m.position.set(x, 8.5, face > 0 ? -8.5 : 8.5); m.rotation.y = face > 0 ? -Math.PI / 2 : Math.PI / 2; g.add(m);
      const post = std(0x8a8d90);
      for (const dz of [-6, 6]) { const p = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 10.5), post); p.position.set(x, 5.25, m.position.z + dz); g.add(p); }
    };
    sign('潮見  ↑', '湾岸高速 東行き  12 km', T.tx0 - 120, 1);
    sign('瑞都  ただいま建設中', 'ここから先は 次の段階 (C3〜) で街になります', T.tx0 - 60, -1);

    // 西の 建設中のビル群 (影絵)
    const win = windowTex();
    this.towerMat = std(0x7d8794, { emissive: 0xffffff, emissiveMap: win, emissiveIntensity: 0, roughness: 0.6, metalness: 0.2 });
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let k = 0; k < 46; k++) {
      const x = -2400 + rnd() * 900, z = -700 + rnd() * 1400, w = 30 + rnd() * 40, d = 30 + rnd() * 40, h = 60 + rnd() * rnd() * 240;
      const geo = new THREE.BoxGeometry(w, h, d);
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w / 32, uv.getY(i) * h / 64);   // 1 枚 = 幅 32 m・高さ 64 m (8 列 × 16 階)
      const b = new THREE.Mesh(geo, this.towerMat); b.position.set(x, h / 2, z); g.add(b);
      // 工事中のクレーン (いくつか)
      if (k % 9 === 0) {
        const c = new THREE.Mesh(new THREE.BoxGeometry(2, 40, 2), std(0xd9a21b)); c.position.set(x, h + 20, z); g.add(c);
        const jib = new THREE.Mesh(new THREE.BoxGeometry(50, 1.5, 1.5), c.material); jib.position.set(x + 15, h + 38, z); g.add(jib);
      }
    }
  }

  applyTod(windows: number, lamps: number) {
    this.towerMat.emissiveIntensity = windows * 1.4;
    this.tunnelLights.color.setScalar(0.6 + lamps * 0.4);
  }
  setEnvMap(env: THREE.Texture | null) { for (const m of this.mats) { m.envMap = env; m.needsUpdate = true; } }
  setTier(_t: Tier) { /* 試験用: 切り替えなし */ }
  update(_cam: THREE.Vector3) { /* 試験用: 切り替えなし */ }
  fogDensityMin() { return 0; }
  shade(cam: THREE.Vector3) {
    // トンネルの中 (坑口から 30 m で暗くなる)
    if (Math.abs(cam.z) > T.hw || cam.y > T.tunnelH) return 0;
    return Math.max(0, Math.min(1, (cam.x - T.tx0) / 30));
  }
}

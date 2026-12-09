/**
 * 車内 (初代の小さなオープン 2 シーター。マツダ ロードスター NA の雰囲気。右ハンドル・ロゴ類なし)
 *
 * 寸法の基準
 * - 屋根がない: 天井・ピラー・後席はなし。フロントガラスと その枠・ワイパーは 外装 (carbody-roadster.ts) のものが そのまま見える。
 *   ドアの上端 (ベルトライン) が 低く (約 0.79m)、肩が その少し上に出る。上を見ると空
 * - ドライバー: 身長 175cm。H点 (y0.37, z0.29) は 床 (y0.2) から 17cm と低い。背もたれ 約 21°、肩 (y0.82, z0.47)、目 (y1.05, z0.42)
 * - ハンドル: 直径 366mm の 3 本スポーク (革巻き)、傾き 24°、中心は H点の 0.41m 前・0.40m 上。9時15分で握る
 * - メーター: 筒形の 深いフードの中に 白文字の丸型 (左から 水温/燃料・速度・タコ・油圧)。針は 3D の板で回す
 * - 中央: 角型の吹き出し口 2 つ・ハザード・1DIN のオーディオ・ヒーターのダイヤル 3 つ。短いシフトレバー (5 速の H パターン) と
 *   左のサイドブレーキ、窓のスイッチ。左右の端に 丸い吹き出し口
 *
 * 車ローカル座標: x=右, y=上 (地面=0), z=後ろ (前方は -z)。運転席は x=+0.31 (右)
 * 屋根がないので 外 (追従視点) からも この室内が見える: 腕・脚の動きも 外から見える
 */
import * as THREE from 'three';
import { makeCanvas } from './textures';
import { type V2, extrudeZY, rbox, mat4 } from './body-kit';
import { type CockpitLike, type CockpitState, type DialSpec, Batcher, Needle, drawDial, noiseTex, mergeChildren, solveIK, placeSegment, quad, clamp, v3, UP } from './cockpit';
import { EYE_RS } from './carbody-roadster';

const DX = EYE_RS.x;                                 // 運転席の中心 x (右ハンドル)
const MIRROR_W = 0.19, MIRROR_H = 0.05;
const SHOULDER_L = v3(DX - 0.2, 0.82, 0.47), SHOULDER_R = v3(DX + 0.2, 0.82, 0.47);
const HIP_L = v3(DX - 0.09, 0.37, 0.29), HIP_R = v3(DX + 0.09, 0.37, 0.29);
const UPPER_ARM = 0.32, FOREARM = 0.27, THIGH = 0.44, SHIN = 0.43;
const WRIST_D = 0.085;
const WHEEL_POS = v3(DX, 0.77, -0.12);
const WHEEL_TILT = (24 * Math.PI) / 180;
const WHEEL_R = 0.183;
const PEDAL_Z = -0.69;
const SHIFT_PIVOT = v3(0.0, 0.445, 0.08);
const SHIFT_LEN = 0.125;
const FLOOR = 0.2;

interface Limb { upper: THREE.Mesh; lower: THREE.Mesh; j0: THREE.Mesh; j1: THREE.Mesh; j2: THREE.Mesh }
interface Pose { p: THREE.Vector3; q: THREE.Quaternion }
const newPose = (): Pose => ({ p: new THREE.Vector3(), q: new THREE.Quaternion() });

export class RoadsterCockpit implements CockpitLike {
  readonly group = new THREE.Group();
  readonly head = new THREE.Group();
  readonly eye = EYE_RS;
  readonly mirror: THREE.Mesh;
  readonly mirrorAssembly = new THREE.Group();
  readonly mirrorCenter = new THREE.Vector3();
  readonly mirrorRight = new THREE.Vector3();
  readonly mirrorUp = new THREE.Vector3();
  readonly mirrorNormal = new THREE.Vector3();
  readonly mirrorW = MIRROR_W;
  readonly mirrorH = MIRROR_H;

  private mats: THREE.MeshStandardMaterial[] = [];
  private envMats: THREE.MeshStandardMaterial[] = [];
  private wheelSpin = new THREE.Group();
  private wheelTilt = new THREE.Group();
  private needles: Record<string, Needle> = {};
  private lcd = makeCanvas(256, 64);
  private lcdTex: THREE.CanvasTexture;
  private lastInfo = '';
  private pedals = { gas: new THREE.Group(), brake: new THREE.Group(), clutch: new THREE.Group() };
  private shifter = new THREE.Group();
  private arm: Record<'L' | 'R', Limb>;
  private leg: Record<'L' | 'R', Limb>;
  private hand = { L: new THREE.Group(), R: new THREE.Group() };
  private shoe = { L: new THREE.Group(), R: new THREE.Group() };

  private shiftAnim = 1;
  private shiftFrom = 1;
  private shiftTo = 1;
  private footOnBrake = 0;
  private water = 0.42;
  private oil = 0.3;

  constructor(mirrorTex: THREE.Texture) {
    const B = new Batcher();

    // ---------------- 材質 (黒の内装: シボのある樹脂・布のシート・カーペット) ----------------
    const grain = noiseTex(41, 128, 26);
    const ribTex = noiseTex(43, 118, 40, 256, (ctx, s) => {           // シート中央の 縦の畝
      for (let x = 0; x < s; x += 16) { ctx.fillStyle = 'rgba(0,0,0,0.32)'; ctx.fillRect(x, 0, 3, s); ctx.fillStyle = 'rgba(255,255,255,0.07)'; ctx.fillRect(x + 4, 0, 2, s); }
    });
    const clothTex = noiseTex(45, 120, 46, 256, (ctx, s) => { for (let y = 0; y < s; y += 4) { ctx.fillStyle = 'rgba(0,0,0,0.1)'; ctx.fillRect(0, y, s, 1); } });
    const carpetTex = noiseTex(47, 110, 70);
    const leatherTex = noiseTex(49, 120, 30, 128);
    grain.repeat.set(6, 6); ribTex.repeat.set(2, 2); clothTex.repeat.set(3, 3); carpetTex.repeat.set(4, 4);
    const M = (p: THREE.MeshStandardMaterialParameters, fill = true) => {
      const m = new THREE.MeshStandardMaterial(p);
      if (fill) this.mats.push(m);
      return m;
    };
    const dash = M({ color: 0x1d1e20, roughness: 0.85, map: grain });
    const trim = M({ color: 0x232427, roughness: 0.75, map: grain });
    const trimDark = M({ color: 0x121314, roughness: 0.6 });
    const carpet = M({ color: 0x1c1c1e, roughness: 1, map: carpetTex });
    const rib = M({ color: 0x2c2d31, roughness: 0.95, map: ribTex });
    const cloth = M({ color: 0x1f2023, roughness: 0.95, map: clothTex });
    const leather = M({ color: 0x1a1a1c, roughness: 0.55, map: leatherTex });
    const metal = M({ color: 0xa4aab0, roughness: 0.25, metalness: 0.9 });
    const rubber = M({ color: 0x161616, roughness: 0.85 });
    const black = M({ color: 0x0a0a0b, roughness: 0.5 });
    const jacket = M({ color: 0x4f5766, roughness: 0.85, map: clothTex });
    const jeans = M({ color: 0x2d3a55, roughness: 0.9, map: carpetTex });
    const glove = M({ color: 0x3a2619, roughness: 0.5, map: leatherTex });
    const skin = M({ color: 0xc89a7c, roughness: 0.7 });
    const belt = M({ color: 0x26262a, roughness: 0.8, map: clothTex });
    const shoeM = M({ color: 0x202020, roughness: 0.6 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x8fa6b8, roughness: 0.05, transparent: true, opacity: 0.07, depthWrite: false, side: THREE.DoubleSide });
    this.envMats.push(metal, glass);

    // ---------------- 床・トーボード・キックパネル (前の足元。後ろの床と 内壁は 外装側) ----------------
    B.add(new THREE.BoxGeometry(1.24, 0.02, 0.47), carpet, mat4([0, FLOOR, -0.635]));
    B.add(extrudeZY([[-0.87, FLOOR], [-0.74, FLOOR], [-0.87, 0.52]], -0.62, 0.62), carpet);
    B.add(new THREE.BoxGeometry(1.24, 0.3, 0.02), trimDark, mat4([0, 0.64, -0.87]));                       // 隔壁 (ダッシュの奥)
    for (const s of [-1, 1]) B.add(extrudeZY([[-0.87, FLOOR], [-0.4, FLOOR], [-0.4, 0.75], [-0.6, 0.77], [-0.87, 0.72]], s > 0 ? 0.6 : -0.635, s > 0 ? 0.635 : -0.6), trim);
    // センタートンネル (カーペット) と コンソール
    B.add(extrudeZY([[-0.87, FLOOR], [-0.87, 0.38], [-0.3, 0.41], [0.72, 0.43], [0.72, FLOOR]], -0.12, 0.12, 0.008), carpet);
    B.add(extrudeZY([[-0.2, 0.41], [-0.17, 0.452], [0.42, 0.462], [0.44, 0.43]], -0.105, 0.105, 0.006), dash);
    B.add(new THREE.TorusGeometry(0.05, 0.005, 8, 24), metal, mat4([SHIFT_PIVOT.x, 0.465, SHIFT_PIVOT.z], [Math.PI / 2, 0, 0]));
    B.add(new THREE.CylinderGeometry(0.05, 0.05, 0.004, 24), black, mat4([SHIFT_PIVOT.x, 0.463, SHIFT_PIVOT.z]));
    for (const x of [-0.04, 0.04]) B.add(rbox(0.03, 0.012, 0.045, 0.004), trimDark, mat4([x, 0.46, -0.1]));        // 窓のスイッチ
    B.add(rbox(0.13, 0.006, 0.09, 0.004), black, mat4([0, 0.463, 0.25]));                                     // 小物入れ
    B.add(rbox(0.2, 0.07, 0.2, 0.02), leather, mat4([0, 0.49, 0.55]));                                         // 肘掛け (蓋つきの箱)
    // サイドブレーキ (コンソールの左)
    B.add(rbox(0.032, 0.028, 0.24, 0.012), leather, mat4([-0.135, 0.48, 0.3], [-0.22, 0, 0]));
    B.add(new THREE.CylinderGeometry(0.006, 0.006, 0.018, 8), metal, mat4([-0.135, 0.508, 0.185], [-0.22, 0, 0]));
    B.add(rbox(0.05, 0.03, 0.3, 0.01), trimDark, mat4([-0.135, 0.43, 0.35]));

    // ---------------- ダッシュボード (低く 水平。運転席の前に 筒形のメーターフード) ----------------
    const lower: V2[] = [[-0.19, 0.64], [-0.27, 0.56], [-0.5, 0.5], [-0.86, 0.48], [-0.86, 0.7], [-0.56, 0.768]];
    const plain: V2[] = [[-0.402, 0.784], [-0.3, 0.822], ...quad([-0.3, 0.822], [-0.2, 0.85], [-0.165, 0.82]), [-0.175, 0.76], ...lower];
    const HX0 = DX - 0.215, HX1 = DX + 0.215;                    // メーターフードの幅
    B.add(extrudeZY(plain, -0.632, HX0, 0.004), dash);
    B.add(extrudeZY(plain, HX1, 0.632, 0.004), dash);
    B.add(extrudeZY([
      [-0.402, 0.784], [-0.34, 0.845], ...quad([-0.34, 0.845], [-0.27, 0.9], [-0.165, 0.893]), [-0.16, 0.878], [-0.24, 0.872], [-0.29, 0.86],
      [-0.296, 0.722], [-0.205, 0.7], [-0.19, 0.64], ...lower,
    ], HX0, HX1, 0.004), dash);
    // フードの両脇の ほお (くぼみの横をふさぐ)
    for (const x of [HX0 + 0.012, HX1 - 0.012]) B.add(extrudeZY([[-0.296, 0.72], [-0.29, 0.87], [-0.165, 0.89], [-0.2, 0.7]], x - 0.012, x + 0.012, 0.004), dash);
    // デフロスターの吹き出し (ガラスの根元)
    for (let i = 0; i < 14; i++) B.add(new THREE.BoxGeometry(0.06, 0.003, 0.01), black, mat4([-0.58 + i * 0.09, 0.812, -0.34], [-0.36, 0, 0]));
    // 丸い吹き出し口 (左右の端)
    const roundVent = (x: number, y: number, z: number) => {
      B.add(new THREE.CylinderGeometry(0.04, 0.04, 0.03, 24).rotateX(Math.PI / 2), trimDark, mat4([x, y, z]));
      B.add(new THREE.TorusGeometry(0.041, 0.005, 8, 24), trim, mat4([x, y, z + 0.016]));
      for (let i = 0; i < 3; i++) B.add(new THREE.BoxGeometry(0.07, 0.004, 0.012), dash, mat4([x, y - 0.02 + i * 0.02, z + 0.01], [0.25, 0, 0]));
    };
    roundVent(-0.56, 0.735, -0.165); roundVent(0.585, 0.735, -0.165);
    // 助手席の前: グローブボックスの目地と 取っ手
    B.add(new THREE.BoxGeometry(0.34, 0.003, 0.003), black, mat4([-0.34, 0.68, -0.213], [0.9, 0, 0]));
    B.add(new THREE.BoxGeometry(0.003, 0.09, 0.003), black, mat4([-0.17, 0.64, -0.24], [0.9, 0, 0]));
    B.add(new THREE.BoxGeometry(0.003, 0.09, 0.003), black, mat4([-0.51, 0.64, -0.24], [0.9, 0, 0]));
    B.add(rbox(0.06, 0.012, 0.012, 0.004), trimDark, mat4([-0.34, 0.668, -0.222]));

    // ---------------- センタースタック ----------------
    B.add(extrudeZY([[-0.3, 0.835], [-0.18, 0.822], [-0.168, 0.45], [-0.26, 0.41], [-0.42, 0.5]], -0.12, 0.12, 0.004), dash);
    const stackZ = (y: number) => -0.18 + ((0.822 - y) / 0.372) * 0.012 + 0.006;
    for (const x of [-0.058, 0.058]) {                                                                        // 角型の吹き出し口
      B.add(rbox(0.1, 0.05, 0.03, 0.008), trimDark, mat4([x, 0.77, stackZ(0.77) - 0.01]));
      for (let i = 0; i < 4; i++) B.add(new THREE.BoxGeometry(0.004, 0.042, 0.02), trim, mat4([x - 0.033 + i * 0.022, 0.77, stackZ(0.77) + 0.003]));
    }
    B.add(rbox(0.028, 0.018, 0.012, 0.004), M({ color: 0xa01a14, roughness: 0.5 }), mat4([0, 0.725, stackZ(0.725) + 0.004]));   // ハザード
    const faceTex = (w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) => {
      const { c, ctx } = makeCanvas(w, h); draw(ctx);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
    };
    const radioTex = faceTex(512, 128, (ctx) => {                                                             // 1DIN のカセットデッキ
      ctx.fillStyle = '#101113'; ctx.fillRect(0, 0, 512, 128);
      ctx.fillStyle = '#1b1d20'; ctx.fillRect(6, 6, 500, 116);
      for (const x of [46, 466]) { ctx.fillStyle = '#2b2d31'; ctx.beginPath(); ctx.arc(x, 64, 30, 0, 7); ctx.fill(); ctx.strokeStyle = '#555'; ctx.lineWidth = 3; ctx.stroke(); }
      ctx.fillStyle = '#060607'; ctx.fillRect(100, 76, 312, 20);                                              // カセットの口
      for (let i = 0; i < 5; i++) { ctx.fillStyle = '#2a2c30'; ctx.fillRect(112 + i * 58, 100, 50, 18); ctx.fillStyle = '#888'; ctx.font = '12px Arial'; ctx.fillText(String(i + 1), 132 + i * 58, 114); }
    });
    const radio = new THREE.Mesh(new THREE.PlaneGeometry(0.18, 0.045), new THREE.MeshStandardMaterial({ map: radioTex, roughness: 0.5 }));
    radio.position.set(0, 0.665, stackZ(0.665) + 0.001); this.group.add(radio);
    B.add(new THREE.BoxGeometry(0.19, 0.052, 0.02), trimDark, mat4([0, 0.665, stackZ(0.665) - 0.011]));
    this.lcdTex = new THREE.CanvasTexture(this.lcd.c); this.lcdTex.colorSpace = THREE.SRGBColorSpace;
    const lcd = new THREE.Mesh(new THREE.PlaneGeometry(0.09, 0.0225), new THREE.MeshBasicMaterial({ map: this.lcdTex, toneMapped: false }));
    lcd.position.set(0.0, 0.676, stackZ(0.676) + 0.002); this.group.add(lcd);
    // ヒーター (3 つのダイヤル + 吹き出し先の表示)
    const heatTex = faceTex(512, 140, (ctx) => {
      ctx.fillStyle = '#141517'; ctx.fillRect(0, 0, 512, 140);
      ctx.strokeStyle = '#6a7078'; ctx.lineWidth = 3;
      for (const x of [90, 256, 422]) { ctx.beginPath(); ctx.arc(x, 66, 48, Math.PI * 0.8, Math.PI * 2.2); ctx.stroke(); }
      ctx.fillStyle = '#3a6fd8'; ctx.fillRect(30, 118, 40, 6); ctx.fillStyle = '#d8442a'; ctx.fillRect(110, 118, 40, 6);
      ctx.fillStyle = '#9aa2aa'; ctx.font = '16px Arial'; ctx.textAlign = 'center';
      ['0', '1', '2', '3'].forEach((t, i) => { const a = Math.PI * (0.85 + i * 0.43); ctx.fillText(t, 256 + Math.cos(a) * 62, 70 + Math.sin(a) * 62); });
    });
    const heat = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.055), new THREE.MeshStandardMaterial({ map: heatTex, roughness: 0.5 }));
    heat.position.set(0, 0.585, stackZ(0.585) + 0.001); this.group.add(heat);
    for (const x of [-0.065, 0, 0.065]) B.add(new THREE.CylinderGeometry(0.018, 0.019, 0.022, 20).rotateX(Math.PI / 2), trimDark, mat4([x, 0.587, stackZ(0.587) + 0.01]));
    B.add(rbox(0.16, 0.05, 0.02, 0.006), black, mat4([0, 0.5, stackZ(0.5)]));                                   // 灰皿・小物入れ

    // ---------------- シフトレバー (短い。黒い革のブーツと 丸いノブ) ----------------
    this.shifter.position.copy(SHIFT_PIVOT);
    {
      const boot = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.045, 0.06, 14, 1, true), leather); boot.position.y = 0.045; this.shifter.add(boot);
      const lever = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.01, SHIFT_LEN, 10), metal); lever.position.y = SHIFT_LEN / 2; this.shifter.add(lever);
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.025, 20, 14), leather); knob.position.y = SHIFT_LEN; knob.scale.set(1, 0.92, 1.05); this.shifter.add(knob);
    }
    this.group.add(this.shifter);

    // ---------------- ステアリング (3 本スポーク・革巻き) ----------------
    this.wheelTilt.position.copy(WHEEL_POS);
    this.wheelTilt.rotation.x = -WHEEL_TILT;
    this.group.add(this.wheelTilt);
    this.wheelTilt.add(this.wheelSpin);
    this.wheelSpin.add(new THREE.Mesh(new THREE.TorusGeometry(WHEEL_R, 0.0175, 14, 64), leather));
    for (const [deg, w, len] of [[90, 0.046, WHEEL_R - 0.06], [270, 0.046, WHEEL_R - 0.06], [180, 0.05, WHEEL_R - 0.065]] as const) {
      const a = (deg * Math.PI) / 180;
      const sp = new THREE.Mesh(rbox(w, len, 0.012, 0.005), trimDark);
      sp.position.set(Math.sin(a) * (WHEEL_R / 2 + 0.03), Math.cos(a) * (WHEEL_R / 2 + 0.03), -0.01);
      sp.rotation.z = -a; this.wheelSpin.add(sp);
    }
    {
      const pad = new THREE.Mesh(rbox(0.15, 0.115, 0.045, 0.032, 4), leather); pad.position.set(0, -0.01, 0.006); this.wheelSpin.add(pad);
      const padTop = new THREE.Mesh(rbox(0.11, 0.075, 0.018, 0.016), trimDark); padTop.position.set(0, -0.01, 0.03); this.wheelSpin.add(padTop);
      this.wheelSpin.traverse((o) => { o.castShadow = true; });
    }
    const col = new THREE.Group(); col.position.copy(WHEEL_POS); col.rotation.x = -WHEEL_TILT; this.group.add(col);
    {
      const shroud = new THREE.Mesh(rbox(0.12, 0.1, 0.22, 0.03), dash); shroud.position.set(0, -0.03, -0.15); col.add(shroud);
      for (const s of [-1, 1]) { const st = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.007, 0.13, 8), trimDark); st.rotation.z = (s * Math.PI) / 2; st.position.set(s * 0.1, -0.01, -0.1); col.add(st); }
      const key = new THREE.Mesh(rbox(0.012, 0.03, 0.008, 0.003), metal); key.position.set(0.07, -0.05, -0.17); key.rotation.z = 0.4; col.add(key);
    }

    // ---------------- メーター (筒形のフードの中: 水温/燃料・速度・タコ・油圧) ----------------
    {
      const CW = 1024, CH = 320, PW = 0.36, PH = (PW * CH) / CW;
      const { c: cc, ctx: cctx } = makeCanvas(CW, CH);
      cctx.fillStyle = '#040405'; cctx.fillRect(0, 0, CW, CH);
      const temp: DialSpec = { cx: 92, cy: 92, r: 68, start: Math.PI * 0.8, sweep: Math.PI * 0.6, max: 1 };
      const fuel: DialSpec = { cx: 92, cy: 232, r: 68, start: Math.PI * 0.8, sweep: Math.PI * 0.6, max: 1 };
      const speedo: DialSpec = { cx: 340, cy: 162, r: 148, start: Math.PI * 0.75, sweep: Math.PI * 1.5, max: 180 };
      const tacho: DialSpec = { cx: 670, cy: 162, r: 148, start: Math.PI * 0.75, sweep: Math.PI * 1.5, max: 8000 };
      const oil: DialSpec = { cx: 930, cy: 162, r: 76, start: Math.PI * 0.8, sweep: Math.PI * 0.6, max: 1 };
      drawDial(cctx, temp, { major: 0.5, minor: 0.25, label: (v) => (v === 0 ? 'C' : v === 1 ? 'H' : ''), title: 'TEMP', font: 22 });
      drawDial(cctx, fuel, { major: 0.5, minor: 0.25, label: (v) => (v === 0 ? 'E' : v === 1 ? 'F' : ''), title: 'FUEL', font: 22 });
      drawDial(cctx, speedo, { major: 20, minor: 10, label: (v) => String(v), title: 'km/h', font: 28 });
      drawDial(cctx, tacho, { major: 1000, minor: 500, label: (v) => String(v / 1000), red: 7000, title: 'x1000r/min', font: 32 });
      drawDial(cctx, oil, { major: 0.5, minor: 0.25, label: (v) => (v === 0 ? 'L' : v === 1 ? 'H' : ''), title: 'OIL', font: 22 });
      ['#3a1410', '#3a2a08', '#0a2a14', '#3a1410'].forEach((c2, i) => { cctx.fillStyle = c2; cctx.fillRect(478 + i * 18, 290, 13, 9); });   // 警告灯 (消灯)
      const ctex = new THREE.CanvasTexture(cc); ctex.colorSpace = THREE.SRGBColorSpace; ctex.anisotropy = 8;
      const cluster = new THREE.Group();
      const CY = 0.795, CZ = -0.272;
      cluster.position.set(DX, CY, CZ);
      cluster.rotation.x = -Math.atan2(EYE_RS.y - CY, EYE_RS.z - CZ);
      this.group.add(cluster);
      cluster.add(new THREE.Mesh(new THREE.PlaneGeometry(PW, PH), new THREE.MeshBasicMaterial({ map: ctex, toneMapped: false })));
      const cover = new THREE.Mesh(new THREE.PlaneGeometry(PW, PH), glass); cover.position.z = 0.01; cluster.add(cover);
      // それぞれの計器の 細い縁 (筒の奥に 埋まった ように)
      for (const d of [temp, fuel, speedo, tacho, oil]) {
        const r = (d.r / CW) * PW * 1.02;
        const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.0028, 6, 40), trimDark);
        ring.position.set((d.cx / CW - 0.5) * PW, (0.5 - d.cy / CH) * PH, 0.004); cluster.add(ring);
      }
      this.needles.speed = new Needle(cluster, speedo, CW, CH, PW, PH, 0xff5a1a);
      this.needles.tach = new Needle(cluster, tacho, CW, CH, PW, PH, 0xff5a1a);
      this.needles.temp = new Needle(cluster, temp, CW, CH, PW, PH, 0xff5a1a);
      this.needles.fuel = new Needle(cluster, fuel, CW, CH, PW, PH, 0xff5a1a);
      this.needles.oil = new Needle(cluster, oil, CW, CH, PW, PH, 0xff5a1a);
      this.needles.fuel.set(0.7); this.needles.temp.set(this.water); this.needles.oil.set(this.oil);
    }

    // ---------------- ペダル (狭い足元: クラッチ・ブレーキ・アクセル) ----------------
    const pedalDefs: ['clutch' | 'brake' | 'gas', number, number][] = [['clutch', 0.17, 0.06], ['brake', 0.32, 0.075], ['gas', 0.45, 0.045]];
    for (const [k, x, w] of pedalDefs) {
      const p = this.pedals[k];
      p.position.set(x, 0.52, PEDAL_Z); this.group.add(p);
      const armP = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.3, 0.014), metal); armP.position.set(0, -0.15, 0.03); armP.rotation.x = -0.2; p.add(armP);
      const padP = new THREE.Mesh(rbox(w, k === 'gas' ? 0.1 : 0.06, 0.014, 0.006), rubber); padP.position.set(0, -0.3, 0.07); padP.rotation.x = -0.35; p.add(padP);
    }

    // ---------------- シート (黒い布。ヘッドレスト一体・中央に縦の畝) ----------------
    const seat = (x: number) => {
      B.add(rbox(0.48, 0.1, 0.48, 0.04), cloth, mat4([x, 0.29, 0.21], [0.1, 0, 0]));
      B.add(rbox(0.28, 0.012, 0.4, 0.005), rib, mat4([x, 0.342, 0.21], [0.1, 0, 0]));
      for (const s of [-1, 1]) B.add(rbox(0.09, 0.12, 0.44, 0.04), cloth, mat4([x + s * 0.21, 0.33, 0.21], [0.1, 0, 0]));
      const back = mat4([x, 0.3, 0.41], [0.36, 0, 0]);
      B.add(rbox(0.44, 0.62, 0.1, 0.04), cloth, back.clone().multiply(mat4([0, 0.33, 0.04])));
      B.add(rbox(0.26, 0.5, 0.012, 0.005), rib, back.clone().multiply(mat4([0, 0.3, -0.012])));
      for (const s of [-1, 1]) B.add(rbox(0.09, 0.56, 0.16, 0.04), cloth, back.clone().multiply(mat4([s * 0.215, 0.3, 0.0], [0, -s * 0.2, 0])));
      B.add(rbox(0.26, 0.17, 0.11, 0.045), cloth, back.clone().multiply(mat4([0, 0.72, 0.045])));             // ヘッドレスト (一体)
      B.add(rbox(0.12, 0.04, 0.012, 0.005), rib, back.clone().multiply(mat4([0, 0.6, -0.002])));
      B.add(new THREE.BoxGeometry(0.4, 0.05, 0.42), trimDark, mat4([x, 0.22, 0.2]));                         // シートレール
    };
    seat(DX); seat(-DX);

    // ---------------- ドアの内張り (低い肩。肘掛け・内側の取っ手・窓のハンドル・スピーカー) ----------------
    for (const s of [-1, 1]) {
      const xa = s * 0.6, xb = s * 0.634, lo = Math.min(xa, xb), hi = Math.max(xa, xb);
      B.add(extrudeZY([[-0.4, FLOOR], [0.62, FLOOR], [0.62, 0.74], [-0.4, 0.75]], lo, hi), trim);
      B.add(rbox(0.05, 0.035, 1.0, 0.014), dash, mat4([s * 0.618, 0.755, 0.11]));                         // 上端の パッド
      B.add(rbox(0.06, 0.04, 0.36, 0.016), leather, mat4([s * 0.585, 0.56, 0.1]));                        // 肘掛け
      B.add(rbox(0.035, 0.05, 0.12, 0.01), trimDark, mat4([s * 0.585, 0.6, -0.04]));                      // ドアプル
      B.add(rbox(0.012, 0.022, 0.07, 0.006), metal, mat4([s * 0.598, 0.68, -0.27]));                      // 内側の取っ手
      B.add(rbox(0.02, 0.04, 0.11, 0.008), trimDark, mat4([s * 0.6, 0.68, -0.27]));
      B.add(new THREE.CylinderGeometry(0.075, 0.075, 0.01, 24), black, mat4([s * 0.598, 0.36, -0.25], [0, 0, Math.PI / 2]));   // スピーカー
      for (let i = -2; i <= 2; i++) B.add(new THREE.BoxGeometry(0.004, 0.003, 0.13), trimDark, mat4([s * 0.592, 0.36 + i * 0.024, -0.25]));
      B.add(rbox(0.045, 0.1, 0.42, 0.01), trimDark, mat4([s * 0.588, 0.3, 0.25]));                        // ドアポケット
      // 窓のハンドル (くるくる回す)
      B.add(new THREE.CylinderGeometry(0.018, 0.018, 0.012, 16), metal, mat4([s * 0.592, 0.5, -0.12], [0, 0, Math.PI / 2]));
      B.add(rbox(0.01, 0.012, 0.09, 0.004), metal, mat4([s * 0.585, 0.5, -0.085]));
      B.add(new THREE.CylinderGeometry(0.01, 0.01, 0.03, 10), trimDark, mat4([s * 0.572, 0.5, -0.045], [0, 0, Math.PI / 2]));
      // シートベルトの 上の付け根 (ドアの後ろ)
      B.add(rbox(0.05, 0.07, 0.04, 0.012), trimDark, mat4([s * 0.6, 0.79, 0.69]));
      B.add(rbox(0.1, 0.12, 1.0, 0.02), carpet, mat4([s * 0.59, 0.24, 0.1]));                             // サイドシル
    }

    // ---------------- サンバイザー (フロントガラスの上枠の下に 畳んである) ----------------
    for (const s of [-1, 1]) {
      const x = s * 0.31, y = 1.125, z = -0.04 - (1.165 - y) * 0.98 + 0.018;
      B.add(rbox(0.28, 0.07, 0.012, 0.005), cloth, mat4([x, y, z], [-0.78, 0, 0]));
      B.add(new THREE.CylinderGeometry(0.006, 0.006, 0.3, 8).rotateZ(Math.PI / 2), trimDark, mat4([x, 1.142, -0.05]));
    }

    // ---------------- ルームミラー (上枠の中央から下がる) ----------------
    {
      const mir = this.mirrorAssembly;
      mir.position.set(0.0, 1.085, -0.025);
      const n = EYE_RS.clone().sub(mir.position).normalize().add(v3(0, -0.02, 1).normalize()).normalize();
      mir.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(mir.position.clone().add(n), mir.position, UP));
      const housing = new THREE.Mesh(rbox(0.21, 0.065, 0.03, 0.018), black); housing.position.z = -0.005; mir.add(housing);
      mirrorTex.wrapS = THREE.RepeatWrapping; mirrorTex.repeat.x = -1; mirrorTex.offset.x = 1;
      this.mirror = new THREE.Mesh(new THREE.PlaneGeometry(MIRROR_W, MIRROR_H), new THREE.MeshBasicMaterial({ map: mirrorTex, color: 0xd0d0d0 }));
      this.mirror.position.z = 0.0135; mir.add(this.mirror);
      this.group.add(mir);
      mir.updateMatrix();
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.07, 8), black); stem.position.set(0, 0.05, -0.02); mir.add(stem);
      this.mirrorCenter.set(0, 0, 0.0135).applyMatrix4(mir.matrix);
      this.mirrorRight.set(1, 0, 0).applyQuaternion(mir.quaternion);
      this.mirrorUp.set(0, 1, 0).applyQuaternion(mir.quaternion);
      this.mirrorNormal.set(0, 0, 1).applyQuaternion(mir.quaternion);
    }

    // ---------------- ドライバー (胴体・ベルト) ----------------
    B.add(rbox(0.38, 0.5, 0.21, 0.08, 3), jacket, mat4([DX, 0.6, 0.39], [0.36, 0, 0]));
    B.add(rbox(0.36, 0.09, 0.17, 0.04, 3), jacket, mat4([DX, 0.84, 0.48], [0.25, 0, 0]));                 // 肩から首の付け根
    B.add(rbox(0.34, 0.14, 0.2, 0.06, 3), jeans, mat4([DX, 0.4, 0.29], [0.1, 0, 0]));
    {
      // 3 点式ベルト: 右肩 (ドア側の付け根) → 胸の前 → 左腰、腰ベルト
      const a = v3(DX + 0.17, 0.83, 0.49), b = v3(DX - 0.15, 0.42, 0.24);
      const mid = a.clone().lerp(b, 0.5).add(v3(0, 0, -0.07));
      const strap = (p: THREE.Vector3, q: THREE.Vector3, w = 0.046) =>
        B.add(new THREE.BoxGeometry(w, p.distanceTo(q), 0.004), belt, new THREE.Matrix4().compose(p.clone().lerp(q, 0.5), new THREE.Quaternion().setFromUnitVectors(UP, q.clone().sub(p).normalize()), v3(1, 1, 1)));
      strap(a, mid); strap(mid, b);
      strap(v3(DX - 0.17, 0.42, 0.22), v3(DX + 0.2, 0.43, 0.26));
      strap(a, v3(0.6, 0.79, 0.67));
      B.add(rbox(0.05, 0.03, 0.012, 0.005), metal, mat4([b.x, b.y, b.z]));
    }

    // 腕・脚 (動的) と手・靴
    const limbMesh = (rRoot: number, rTip: number, m: THREE.Material) => { const g = new THREE.Mesh(new THREE.CylinderGeometry(rTip, rRoot, 1, 14, 1), m); g.castShadow = true; this.group.add(g); return g; };
    const jointMesh = (r: number, m: THREE.Material) => { const j = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 10), m); j.castShadow = true; this.group.add(j); return j; };
    const mkArm = (): Limb => ({ upper: limbMesh(0.05, 0.042, jacket), lower: limbMesh(0.042, 0.033, jacket), j0: jointMesh(0.054, jacket), j1: jointMesh(0.043, jacket), j2: jointMesh(0.031, glove) });
    const mkLeg = (): Limb => ({ upper: limbMesh(0.075, 0.055, jeans), lower: limbMesh(0.052, 0.04, jeans), j0: jointMesh(0.075, jeans), j1: jointMesh(0.056, jeans), j2: jointMesh(0.04, jeans) });
    this.arm = { L: mkArm(), R: mkArm() };
    this.leg = { L: mkLeg(), R: mkLeg() };
    for (const side of ['L', 'R'] as const) {
      const h = this.hand[side], sI = side === 'L' ? 1 : -1;
      const part = (g: THREE.BufferGeometry, x: number, y: number, z: number) => { const m = new THREE.Mesh(g, glove); m.position.set(x, y, z); h.add(m); return m; };
      part(rbox(0.084, 0.03, 0.1, 0.014, 3), 0, 0.032, 0.05);
      [0.031, 0.0105, -0.0095, -0.029].forEach((fx, i) => {
        const f = new THREE.TorusGeometry(0.0275, i === 3 ? 0.0095 : 0.0107, 7, 12, (190 * Math.PI) / 180);
        f.rotateZ((-100 * Math.PI) / 180).rotateY(Math.PI / 2);
        part(f, sI * fx, 0, 0);
        part(new THREE.SphereGeometry(0.0105, 10, 8), sI * fx, 0.03, 0.004);
        part(new THREE.SphereGeometry(i === 3 ? 0.0095 : 0.0107, 8, 6), sI * fx, -0.0271, 0.0048);
      });
      {
        const A = v3(sI * 0.04, 0.014, 0.072), Bp = v3(sI * 0.05, -0.026, 0.012);
        const th = part(new THREE.CapsuleGeometry(0.0105, A.distanceTo(Bp), 4, 8), 0, 0, 0);
        th.position.copy(A).lerp(Bp, 0.5); th.quaternion.setFromUnitVectors(UP, Bp.clone().sub(A).normalize());
      }
      part(new THREE.CylinderGeometry(0.034, 0.036, 0.035, 14).rotateX(Math.PI / 2), 0, 0.022, 0.1);
      h.traverse((o) => { o.castShadow = true; });
      this.group.add(h);
      const sole = new THREE.Mesh(rbox(0.1, 0.07, 0.27, 0.03), shoeM); sole.position.set(0, 0, -0.08); this.shoe[side].add(sole);
      this.group.add(this.shoe[side]);
    }
    {
      // 頭・首 (追従視点でだけ見える。屋根がないので 外から よく見える)
      const hc = EYE_RS.clone().add(v3(0, 0.035, 0.07));
      const ell = (rx: number, ry: number, rz: number, m: THREE.Material, p: THREE.Vector3, cap = 1) => {
        const g = new THREE.SphereGeometry(1, 22, 16, 0, Math.PI * 2, 0, Math.PI * cap).scale(rx, ry, rz);
        const o = new THREE.Mesh(g, m); o.position.copy(p); o.castShadow = true; this.head.add(o); return o;
      };
      ell(0.077, 0.104, 0.097, skin, hc);
      ell(0.082, 0.1, 0.103, M({ color: 0x1b1612, roughness: 0.9 }), hc.clone().add(v3(0, 0.014, 0.008)), 0.56);
      const shades = new THREE.Mesh(rbox(0.15, 0.032, 0.02, 0.008), M({ color: 0x050506, roughness: 0.1, metalness: 0.5 }));
      shades.position.copy(EYE_RS).add(v3(0, 0.004, -0.028)); this.head.add(shades);
      const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.058, 0.16, 14), skin);
      neck.scale.y = 0.7; neck.position.set(DX, 0.92, 0.5); neck.rotation.x = 0.12; neck.castShadow = true; this.head.add(neck);
      this.group.add(this.head);
    }

    B.build(this.group);
    for (const g of [this.hand.L, this.hand.R, this.wheelSpin, this.head, this.shifter]) mergeChildren(g);
    this.drawInfo(['FREE DRIVE', ''], true);
  }

  setLight(k: number) { for (const m of this.mats) { m.emissive.copy(m.color); m.emissiveIntensity = k; } }
  setEnvMap(tex: THREE.Texture | null) {
    for (const m of this.envMats) { m.envMap = tex; m.envMapIntensity = m.transparent ? 1.5 : 0.9; m.needsUpdate = true; }
  }

  // ---------------- 毎フレーム ----------------
  private aimHand(out: Pose, x: THREE.Vector3, shoulder: THREE.Vector3, pole: THREE.Vector3) {
    const z = shoulder.clone().sub(out.p), y = new THREE.Vector3();
    const elbow = new THREE.Vector3(), end = new THREE.Vector3(), wrist = new THREE.Vector3();
    for (let it = 0; it < 3; it++) {
      z.addScaledVector(x, -z.dot(x)).normalize();
      y.crossVectors(z, x);
      wrist.copy(out.p).addScaledVector(z, WRIST_D).addScaledVector(y, 0.022);
      solveIK(shoulder, wrist, UPPER_ARM, FOREARM, pole, elbow, end);
      z.copy(elbow).sub(out.p);
    }
    z.addScaledVector(x, -z.dot(x)).normalize();
    y.crossVectors(z, x);
    out.q.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  }
  private gripWheel(theta: number, shoulder: THREE.Vector3, pole: THREE.Vector3, out: Pose) {
    const q = this.wheelTilt.quaternion, sn = Math.sin(theta), cs = Math.cos(theta);
    out.p.set(sn * WHEEL_R, cs * WHEEL_R, 0).applyQuaternion(q).add(WHEEL_POS);
    this.aimHand(out, v3(cs, -sn, 0).applyQuaternion(q), shoulder, pole);
  }
  private gripKnob(knob: THREE.Vector3, shoulder: THREE.Vector3, pole: THREE.Vector3, out: Pose) {
    out.p.copy(knob);
    const x = UP.clone().cross(shoulder.clone().sub(knob)).normalize();
    this.aimHand(out, x, shoulder, pole);
  }
  private placeHand(side: 'L' | 'R', pose: Pose, shoulder: THREE.Vector3, pole: THREE.Vector3) {
    const h = this.hand[side];
    h.position.copy(pose.p); h.quaternion.copy(pose.q);
    const wrist = v3(0, 0.022, WRIST_D).applyQuaternion(pose.q).add(pose.p);
    const elbow = new THREE.Vector3(), end = new THREE.Vector3();
    solveIK(shoulder, wrist, UPPER_ARM, FOREARM, pole, elbow, end);
    const a = this.arm[side];
    placeSegment(a.upper, shoulder, elbow); placeSegment(a.lower, elbow, end);
    a.j0.position.copy(shoulder); a.j1.position.copy(elbow); a.j2.position.copy(end);
  }
  private placeLeg(side: 'L' | 'R', hip: THREE.Vector3, foot: THREE.Vector3) {
    const ankle = foot.clone().add(v3(0, 0.07, 0.09));
    const knee = new THREE.Vector3(), end = new THREE.Vector3();
    solveIK(hip, ankle, THIGH, SHIN, v3(side === 'R' ? 0.15 : -0.15, 1, -0.6).normalize(), knee, end);
    const l = this.leg[side];
    placeSegment(l.upper, hip, knee); placeSegment(l.lower, knee, end);
    l.j0.position.copy(hip); l.j1.position.copy(knee); l.j2.position.copy(end);
    this.shoe[side].position.copy(end).add(v3(0, -0.05, 0));
    this.shoe[side].rotation.set(-0.55, 0, 0);
  }

  update(s: CockpitState) {
    const dt = s.dt;
    this.wheelSpin.rotation.z = -s.wheelAngle;

    // 計器: 水温は ゆっくり 中央へ、油圧は 回転につれて 上がる
    this.needles.speed.set(s.kmh);
    this.needles.tach.set(s.rpm);
    this.water += (0.46 + 0.06 * (s.rpm / 7000) - this.water) * Math.min(1, dt * 0.05);
    this.needles.temp.set(this.water);
    this.oil += (0.22 + 0.62 * clamp(s.rpm / 5000, 0, 1) - this.oil) * Math.min(1, dt * 4);
    this.needles.oil.set(this.oil);

    // シフト: ギアが変わったら 左手で シフト (0.5 秒)
    if (s.gear !== this.shiftTo) { this.shiftFrom = this.shiftTo; this.shiftTo = s.gear; this.shiftAnim = 0; }
    if (this.shiftAnim < 1) this.shiftAnim = Math.min(1, this.shiftAnim + dt / 0.5);
    const clutch = this.shiftAnim < 1 ? Math.sin(Math.PI * clamp((this.shiftAnim - 0.05) / 0.8, 0, 1)) : 0;
    this.pedals.gas.rotation.x = s.throttle * 0.28;
    this.pedals.brake.rotation.x = s.brake * 0.2;
    this.pedals.clutch.rotation.x = clutch * 0.32;
    // 5 速の H パターン: [列, 行] 列 -1=1/2 速, 0=3/4 速 (N), 1=5/R  行 -1=前, 1=後ろ
    const gate = (g: number): [number, number] => ({ '1': [-1, -1], '2': [-1, 1], '3': [0, -1], '4': [0, 1], '5': [1, -1], '-1': [1, 1], '0': [0, 0] } as Record<string, [number, number]>)[String(g)] ?? [0, 0];
    const [c0, r0] = gate(this.shiftFrom), [c1, r1] = gate(this.shiftTo);
    const k = clamp((this.shiftAnim - 0.3) / 0.3, 0, 1);
    const row = k < 0.5 ? r0 * (1 - k * 2) : r1 * ((k - 0.5) * 2);       // 一度 ニュートラルを通る
    const colv = k < 0.5 ? c0 : c1;
    this.shifter.rotation.set(row * 0.2, 0, -colv * 0.18);               // 短いストローク
    this.shifter.updateMatrix();

    // ---- 腕: 9時15分で握る。シフトのときだけ 左手がノブへ ----
    const shift = s.headX * 0.6;
    const SL = SHOULDER_L.clone().setX(SHOULDER_L.x + shift), SR = SHOULDER_R.clone().setX(SHOULDER_R.x + shift);
    const poleR = v3(0.5, -1, 0.1).normalize(), poleL = v3(-0.5, -1, 0.1).normalize();
    const deg = (s.wheelAngle * 180) / Math.PI;
    const poseR = newPose(), poseL = newPose();
    this.gripWheel((clamp(78 + deg, -15, 150) * Math.PI) / 180, SR, poleR, poseR);
    this.gripWheel((clamp(-78 + deg, -150, 15) * Math.PI) / 180, SL, poleL, poseL);
    const reach = this.shiftAnim < 1 ? Math.sin(Math.PI * clamp(this.shiftAnim / 0.95, 0, 1)) : 0;
    if (reach > 0) {
      const knob = newPose();
      this.gripKnob(v3(0, SHIFT_LEN, 0).applyMatrix4(this.shifter.matrix), SL, poleL, knob);
      const e = reach * reach * (3 - 2 * reach);
      poseL.p.lerp(knob.p, e); poseL.q.slerp(knob.q, e);
      poseL.p.y += Math.sin(Math.PI * e) * 0.035;
    }
    this.placeHand('R', poseR, SR, poleR);
    this.placeHand('L', poseL, SL, poleL);

    // ---- 脚: 右足は アクセル/ブレーキ、左足は クラッチ (休むときは その左の床) ----
    const wantBrake = s.brake > 0.05 && s.brake >= s.throttle ? 1 : 0;
    this.footOnBrake += clamp(wantBrake - this.footOnBrake, -dt * 6, dt * 6);
    const padPos = (p: THREE.Group) => {
      const a = p.rotation.x;
      return v3(p.position.x, p.position.y - 0.3 * Math.cos(a) - 0.07 * Math.sin(a) + 0.05, p.position.z + 0.07 * Math.cos(a) - 0.3 * Math.sin(a) + 0.03);
    };
    const fb = this.footOnBrake;
    const rFoot = padPos(this.pedals.gas).lerp(padPos(this.pedals.brake), fb);
    rFoot.y += Math.sin(Math.PI * fb) * 0.05;
    const lFoot = clutch > 0.01 ? padPos(this.pedals.clutch) : v3(0.2, 0.29, PEDAL_Z + 0.14);
    this.placeLeg('R', HIP_R, rFoot);
    this.placeLeg('L', HIP_L, lFoot);
  }

  /** オーディオの LCD (アンバーのドット表示風) */
  drawInfo(lines: string[], force = false) {
    const key = lines.join('|');
    if (!force && key === this.lastInfo) return;
    this.lastInfo = key;
    const { ctx } = this.lcd;
    ctx.fillStyle = '#100804'; ctx.fillRect(0, 0, 256, 64);
    ctx.fillStyle = '#ffae3c'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 15px monospace'; ctx.textAlign = 'left'; ctx.fillText(lines[0] ?? '', 8, 16);
    let fs = 26; ctx.font = `bold ${fs}px monospace`;
    const body = lines.slice(1).join(' ');
    while (fs > 14 && ctx.measureText(body).width > 240) { fs -= 2; ctx.font = `bold ${fs}px monospace`; }
    ctx.textAlign = 'right'; ctx.fillText(body, 248, 44);
    this.lcdTex.needsUpdate = true;
  }
}

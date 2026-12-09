/**
 * 平地の 手ざわりが 4 輪サスペンション (body3d) を 入れても 変わらないことの 確認。 npm run check:flat
 * 同じ 操作を「上下なし (これまで)」と「上下あり」で 走らせて、主な 数字の 差を 見る (全 6 台)。
 * 平地では 支える力 = 重さ なので ほぼ 同じに なるはず。許容: 時間・距離 ±2%、横 G ±0.02、最高速 ±1 km/h
 */
import { Car, type CarInput } from '../src/car';
import { CARS } from '../src/cars';
import { Body3D } from '../src/body3d';
import { newGround, type Stage } from '../src/stage/stage';

const DT = 1 / 240;
const flat = { ground: (_x: number, _z: number, out: ReturnType<typeof newGround>) => { out.y = 0; out.gx = 0; out.gz = 0; out.mu = 1.1; out.rolling = 0; out.onRoad = true; return out; } } as unknown as Stage;
const surf = { mu: 1.1, rolling: 0 };

function run(spec: typeof CARS[number], withBody: boolean, secs: number, ctl: (c: Car, t: number) => Partial<CarInput>, stop?: (c: Car, t: number) => boolean) {
  const car = new Car(spec); car.reset(0, 0, 0);
  const b = new Body3D(car); if (withBody) b.snap(flat);
  let t = 0, maxLat = 0, latSum = 0, latN = 0;
  for (; t < secs; t += DT) {
    car.update(DT, { throttle: 0, brake: 0, steer: 0, handbrake: 0, ...ctl(car, t) }, surf);
    if (withBody) b.step(DT, flat);
    if (t > secs - 2) { latSum += Math.abs(car.latAcc); latN++; }
    maxLat = Math.max(maxLat, Math.abs(car.latAcc));
    if (stop?.(car, t)) break;
  }
  return { t, car, lat: latN ? latSum / latN / 9.81 : 0, maxLat: maxLat / 9.81, b };
}
let bad = 0;
const cmp = (name: string, a: number, b: number, tol: number, rel: boolean) => {
  const d = rel ? Math.abs(b - a) / Math.max(1e-6, Math.abs(a)) : Math.abs(b - a);
  const ok = d <= tol; if (!ok) bad++;
  console.log(`${ok ? 'OK  ' : 'NG  '} ${name.padEnd(28)} これまで ${a.toFixed(3).padStart(8)}  上下あり ${b.toFixed(3).padStart(8)}`);
};
for (const spec of CARS) {
  // 0-100
  const acc = (w: boolean) => run(spec, w, 30, () => ({ throttle: 1 }), (c) => c.vf >= 100 / 3.6).t;
  cmp(`${spec.id} 0-100 km/h [s]`, acc(false), acc(true), 0.02, true);
  // 100-0 制動距離
  const brk = (w: boolean) => { const c0 = new Car(spec); void c0; let x0 = 0; const r = run(spec, w, 10, (c, t) => { if (t === 0) { c.launch(100 / 3.6); x0 = c.z; } return { brake: 1 }; }, (c) => c.vf < 0.3); return Math.abs(r.car.z - x0); };
  cmp(`${spec.id} 100-0 制動 [m]`, brk(false), brk(true), 0.02, true);
  // 定常円 (70 km/h で 舵 0.5)
  const sk = (w: boolean) => run(spec, w, 8, (c, t) => { if (t === 0) c.launch(70 / 3.6); return { steer: 0.5, throttle: c.vf < 70 / 3.6 ? 0.6 : 0.1 }; }).lat;
  cmp(`${spec.id} 定常円 横 G`, sk(false), sk(true), 0.02, false);
  // 最高速 (60 s 全開)
  const vmax = (w: boolean) => run(spec, w, 60, () => ({ throttle: 1 })).car.vf * 3.6;
  cmp(`${spec.id} 最高速 [km/h]`, vmax(false), vmax(true), 1, false);
  // スラローム (1 Hz で 舵 ±0.6、80 km/h): 横 G の 最大
  const sl = (w: boolean) => run(spec, w, 6, (c, t) => { if (t === 0) c.launch(80 / 3.6); return { steer: 0.6 * Math.sin(2 * Math.PI * t), throttle: 0.3 }; }).maxLat;
  cmp(`${spec.id} スラローム 最大横 G`, sl(false), sl(true), 0.02, false);
}
console.log(bad ? `\n${bad} 件 ずれ` : '\nすべてOK (平地の 手ざわりは 変わらない)');
process.exit(bad ? 1 : 0);

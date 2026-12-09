/**
 * 車の外装を 決まった視点から撮る (造形の確認用)。使い方: node tools/carshot.cjs <出力先> [車 id] [url]
 * 先に `npm run build && npx vite preview --port 4173`。視点は 車の向きに対する (右, 上, 後ろ) の位置。
 */
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const OUT = process.argv[2] || 'carshots', CAR = process.argv[3] || 'r33', URL = process.argv[4] || process.env.SHOT_URL || 'http://localhost:4173/';
const VIEWS = {
  rsEye: [0.31, 1.05, 0.42, 0.31, 0.9, -3.0], rsDash: [-0.3, 1.02, 0.55, 0.25, 0.72, -0.3], rsDown: [0.2, 1.1, 0.5, 0.1, 0.35, -0.35], rsDoor: [-0.1, 1.0, 0.3, 0.62, 0.5, -0.1], rsIn: [1.7, 1.55, 0.5, 0.15, 0.6, 0.1], rsBack: [0.3, 1.5, -1.2, 0.1, 0.7, 0.4],
  nbDash: [-0.25, 1.28, 0.5, 0.25, 0.95, -0.6], nbDown: [-0.1, 1.55, 0.55, 0.2, 0.6, -0.45], nbBack: [0.0, 1.35, -0.3, 0, 0.9, 1.5], nbDoor: [-0.3, 1.25, 0.3, 0.66, 0.75, -0.2], nbWheel: [0.3, 1.27, 0.2, 0.3, 0.9, -0.6],
  pods: [1.3, 1.25, -3.0, 0.3, 0.65, -1.5], podsF: [0.0, 0.85, -3.6, 0, 0.6, -1.6], cockpitTop: [0.9, 2.2, 0.9, 0.1, 0.6, 0.1],
  front34: [3.4, 1.35, -4.4, 0, 0.5, 0], hi34: [3.0, 2.2, -2.6, 0, 0.8, 0], roof: [1.6, 1.9, 0.3, 0, 1.0, 0], side: [5.8, 0.75, 0, 0, 0.55, 0], rear34: [3.4, 1.35, 4.2, 0, 0.55, 0], top: [0.01, 6.4, 0.5, 0, 0, 0],
  front: [0, 0.6, -5.2, 0, 0.55, 0], rear: [0, 0.8, 5.2, 0, 0.6, 0], low: [2.6, 0.35, -3.0, 0, 0.45, -1.0], cabin: [-0.35, 1.0, -0.2, -0.35, 0.8, -2.5], archR: [2.0, 0.7, 1.9, 0.9, 0.45, 1.16], archF: [2.0, 0.7, -0.9, 0.9, 0.45, -1.54], intake: [2.2, 0.8, 0.5, 0.9, 0.5, 0.5], drive: null, eyeB: [-0.36, 1.12, 0.34, -0.36, 1.0, -3.0], eyeUp: [-0.36, 1.6, 0.34, -0.36, 0.9, -3.0], eyeFw: [-0.36, 1.12, -0.3, -0.36, 1.0, -3.0], eyeLow: [-0.36, 1.12, 0.34, -0.36, 0.7, -2.0], exh: [0.4, 0.55, 3.4, 0, 0.42, 2.3], chase: [0, 1.0, 5.6, 0, 0.5, 0], rear45: [2.2, 0.8, 4.2, 0, 0.5, 2.2], head: [1.6, 1.0, 0.8, -0.36, 0.95, 0.3], headS: [1.6, 1.0, 0.8, 0.36, 0.95, 0.3], headR: [-1.6, 1.0, 0.8, 0.36, 0.95, 0.3], seatR: [0.02, 0.95, -0.35, -0.36, 0.5, 0.3], dashR: [0.4, 0.95, 0.3, 0.2, 0.7, -0.8], seatP: [-0.02, 0.95, -0.35, 0.36, 0.5, 0.3], pass: [0.45, 0.95, 0.4, -0.36, 0.72, -0.35], dashw: [0.0, 0.95, 0.3, 0.0, 0.7, -0.8], nose: [0, 0.45, -3.9, 0, 0.35, -2.5], nose34: [1.4, 0.6, -3.5, 0.2, 0.4, -2.3], nose34L: [-1.4, 0.6, -3.5, -0.2, 0.4, -2.3], nose34R: [1.4, 0.6, -3.5, 0.2, 0.4, -2.3],
};
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
  p.on('pageerror', (e) => console.log('PE ' + e.message));
  await p.goto(URL);
  await p.evaluate(([car, tod]) => { sessionStorage.clear(); localStorage.setItem('cockpit-drive-settings-v1', JSON.stringify({ stage: 'circuit', quality: 'high', tod: tod, car })); }, [CAR, process.env.TOD || 'day']);
  await p.goto(URL);
  await p.waitForFunction(() => document.getElementById('loading')?.style.display === 'none', null, { timeout: 180000 });
  await p.click('#start'); await p.waitForTimeout(2500);
  if (process.env.EYES) await p.evaluate((o) => window.__game.body.popup?.set(o === '1', true), process.env.EYES);   // 目 (リトラクタブル) を 開いて / 閉じて 撮る
  for (const [name, v] of Object.entries(VIEWS)) {
    if (process.argv[5] && !process.argv[5].split(',').includes(name)) continue;
    await p.evaluate(([v, interior]) => {
      if (!v) { window.__game.setDebugCam(null); window.__game.cockpit.group.visible = true; return; }
      const g = window.__game, c = g.car, h = c.heading, fx = -Math.sin(h), fz = -Math.cos(h), rx = Math.cos(h), rz = -Math.sin(h);
      const w = (r, u, bk) => [c.x + rx * r - fx * bk, u, c.z + rz * r - fz * bk];
      const y0 = g.stage.terrain ? 0 : 0;
      const a = w(v[0], v[1], v[2]), t = w(v[3], v[4], v[5]);
      g.setDebugCam([a[0], a[1] + y0, a[2], t[0], t[1] + y0, t[2]]);
      g.cockpit.group.visible = interior;   // 外観の確認では 室内を隠す (実際の追従視点と同じ)
      g.body.setCockpitView(interior);      // 室内の視点では 外装も 運転席視点と同じ見え方に (ガラスを薄く・外から見える室内を隠す)
      if (g.body.popup) { g.cockpit.group.visible = true; g.cockpit.head.visible = !v[0] || Math.hypot(v[0] - g.cockpit.eye.x, v[1] - g.cockpit.eye.y, v[2] - g.cockpit.eye.z) > 0.3; }   // 屋根のない車は 外からも室内が見える
    }, [v, ['cabin', 'head', 'headR', 'headS', 'seatP', 'seatR', 'pass', 'dashw', 'dashR', 'drive'].includes(name) || name.startsWith('nb')]);
    await p.waitForTimeout(1800);
    await p.screenshot({ path: path.join(OUT, name + '.png') });
    console.log(name);
  }
  await b.close();
})();

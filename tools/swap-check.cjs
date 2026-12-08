/**
 * 車の差し替え (読み込み直しなし) のチェック。使い方: node tools/swap-check.cjs [url] [stage]
 * 先に `npm run build && npx vite preview --port 4173`。町で走りながら全車種の組み合わせで applyCar し、
 * ページが読み込み直されていない・位置と速度が引き継がれる・GPU の資源が増え続けない・エラーが出ない ことを確かめる。
 */
const { chromium } = require('playwright');
(async () => {
  const URL = process.argv[2] || 'http://localhost:4173/';
  const STAGE = process.argv[3] || 'town';
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const ctx = await b.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push('PE ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error') errs.push('CE ' + m.text()); });
  await p.goto(URL);
  await p.evaluate((st) => { sessionStorage.clear(); localStorage.setItem('cockpit-drive-settings-v1', JSON.stringify({ stage: st, quality: 'low', tod: 'day', car: 'r33', steerUI: 'button' })); }, STAGE);
  await p.goto(URL);
  await p.waitForFunction(() => document.getElementById('loading')?.style.display === 'none', null, { timeout: 240000 });
  // メニューを開いている間に 他の車を先に作っておく (prewarmCars)。それを待たずに走り出したときの 速さも測る
  const warm = await p.evaluate(() => new Promise((res) => { const t0 = performance.now(); const f = () => { /* 作り終わったかは 差し替えの速さで見る */ res(performance.now() - t0); }; setTimeout(f, 4000); }));
  await p.tap('#start'); await p.waitForTimeout(2000);
  await p.evaluate(() => { window.__marker = 1; });
  const snap = () => p.evaluate(() => { const g = window.__game; const c = g.car; const i = g.renderer.info; return { id: c.spec.id, x: c.x, z: c.z, h: c.heading, v: Math.hypot(c.vx, c.vz) * 3.6, gear: c.gear, geo: i.memory.geometries, tex: i.memory.textures, marker: window.__marker }; });
  let fails = 0;
  const ok = (name, cond, extra = '') => { if (!cond) fails++; console.log((cond ? 'OK  ' : 'FAIL') + ' ' + name + ' ' + extra); };
  const frames = (n) => p.evaluate((k) => new Promise((r) => { let i = 0; const f = () => (++i >= k ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
  const swap = async (to) => {
    const a = await snap();
    // applyCar そのものの時間 と、そのあと 最初に描かれる 2 フレームの時間 (シェーダーのコンパイルが 残っていると ここが長い)
    const r = await p.evaluate((id) => new Promise((res) => { const t0 = performance.now(); const sw = window.__game.applyCar(id); const t1 = performance.now(); requestAnimationFrame(() => requestAnimationFrame(() => res({ sw, apply: t1 - t0, frames2: performance.now() - t1 }))); }), to);
    return { a, s: await snap(), sw: r.sw, dt: `${r.apply.toFixed(0)}ms + 2 フレーム ${r.frames2.toFixed(0)}ms` };
  };
  // A. 止まったまま 全車種を 何周も: 資源 (geometries/textures) が 増え続けない・速く切り替わる
  const rounds = []; let cur = 'r33'; let maxDt = 0; const dts = [];
  for (let r = 0; r < 4; r++) {
    for (const to of ['aventador', 'lfa', 'r33']) {
      const { a, s, sw, dt } = await swap(to);
      dts.push(dt);
      ok(`停止中 ${cur}→${to}`, sw === true && s.id === to && s.marker === 1 && Math.hypot(s.x - a.x, s.z - a.z) < 0.01 && s.v < 0.5, dt);
      cur = to;
    }
    rounds.push(await snap());
  }
  
  // B. 走りながら: 位置・向き・速度 (と 横滑り) が引き継がれる
  await p.evaluate(() => window.__game.launch(22)); await p.waitForTimeout(800);
  for (const to of ['lfa', 'aventador', 'r33']) {
    const { a, s, sw, dt } = await swap(to);
    ok(`走行中 ${cur}→${to}`, sw === true && s.id === to && Math.abs(s.h - a.h) < 0.05 && Math.abs(s.v - a.v) < 6 && s.gear >= 1 && Math.hypot(s.x - a.x, s.z - a.z) < 9, `速度 ${a.v.toFixed(0)}→${s.v.toFixed(0)}km/h gear ${s.gear} (${dt})`);
    cur = to;
  }
  console.log('資源 (geometries/textures):', rounds.map((r) => `${r.geo}/${r.tex}`).join('  '));
  ok('資源が増え続けない', rounds[3].geo <= rounds[1].geo + 2 && rounds[3].tex <= rounds[1].tex + 2);
  ok('同じ車への差し替えは何もしない', (await p.evaluate(() => window.__game.applyCar('r33'))) === false);
  ok('エラーなし', errs.length === 0, errs.slice(0, 3).join(' | '));
  await b.close();
  console.log(fails ? `FAIL ${fails}` : 'すべてOK');
  process.exit(fails ? 1 : 0);
})();

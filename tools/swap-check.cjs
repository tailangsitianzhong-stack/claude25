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
  // 車の一覧はメニューのボタンから (車種を足してもここを書き換えなくてよい)。最初の 1 台が 起動時の車
  const IDS = await p.evaluate(() => Array.from(document.querySelectorAll('.seg[data-key="car"] button')).map((b) => b.dataset.v));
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
    for (const to of [...IDS.slice(1), IDS[0]]) {
      const { a, s, sw, dt } = await swap(to);
      dts.push(dt);
      ok(`停止中 ${cur}→${to}`, sw === true && s.id === to && s.marker === 1 && Math.hypot(s.x - a.x, s.z - a.z) < 0.01 && s.v < 0.5, dt);
      cur = to;
    }
    rounds.push(await snap());
  }
  
  // A2. 外装の寸法が 諸元 (全長・全幅・全高の目安) と合う・室内の視点が 車内 (ルーフの下・ボンネットの上) にある
  const BODY_PENDING = new Set([]);   // 外装 (ステージ C) が できるまでは 寸法の検査を 飛ばす。できたら ここから外す
  const COCKPIT_PENDING = new Set(['roadster']);   // 内装 (ステージ D) が できるまでは 目の高さの検査を 飛ばす
  for (const id of IDS) {
    await swap(id);
    if (BODY_PENDING.has(id)) { console.log(`SKIP 外装の寸法 ${id} (外装は まだ R33 のまま)`); continue; }
    const d = await p.evaluate(() => {
      const g = window.__game; g.body.group.updateMatrixWorld(true);
      let min = [1e9, 1e9, 1e9], max = [-1e9, -1e9, -1e9];
      g.body.group.traverse((o) => { if (!o.isMesh || !o.geometry) return; o.geometry.computeBoundingBox(); const b = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld); const q = g.body.group.matrixWorld.clone().invert(); b.applyMatrix4(q); ['x', 'y', 'z'].forEach((k, i) => { min[i] = Math.min(min[i], b.min[k]); max[i] = Math.max(max[i], b.max[k]); }); });
      return { w: max[0] - min[0], h: max[1], len: max[2] - min[2], half: g.car.spec.HALF_LENGTH, hw: g.car.spec.HALF_WIDTH, eye: g.cockpit.eye.toArray() };
    });
    ok(`外装の寸法 ${id}`, d.len > d.half * 2 * 0.9 && d.len < d.half * 2 * 1.12 && d.w > d.hw * 2 * 0.95 && d.w < d.hw * 2 * 1.2 && d.h > 1.05 && d.h < 1.95 && (COCKPIT_PENDING.has(id) || (d.eye[1] < d.h - 0.1 && d.eye[1] > 0.8)), `全長 ${d.len.toFixed(2)} (諸元 ${(d.half * 2).toFixed(2)}) 全幅 ${d.w.toFixed(2)} 全高 ${d.h.toFixed(2)} 目の高さ ${d.eye[1].toFixed(2)}`);
  }
  // A3. 室内の視点から ボンネットが 見える (カウルのすぐ前から 面が裏向きになると ボンネットが消えて 路面が透けて見える)。
  //     目の位置の縦の線上で、カウル (ボンネット後端 = フロントガラス下端) から 前へ 面が表向きのままつづく長さ (m) を測る
  const MIN_HOOD = { nbox: 0.15 };   // ボンネットが短い車は 下限を緩める (既定 0.3 m)
  for (const id of IDS) {
    await swap(id);
    const L = await p.evaluate(() => {
      const g = window.__game, eye = g.cockpit.eye, cowl = g.body.cowlZ; let firstBack = -1e9, n = 0;
      const m = g.body.group.children[0], geo = m.geometry, pos = geo.getAttribute('position'), idx = geo.getIndex();
      for (let t = 0; t < idx.count / 3; t++) {
        const i = [0, 1, 2].map((k) => idx.getX(t * 3 + k)), P = i.map((q) => [pos.getX(q), pos.getY(q), pos.getZ(q)]);
        const u = P[1].map((v, k) => v - P[0][k]), w = P[2].map((v, k) => v - P[0][k]);
        const nn = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]; const l = Math.hypot(...nn); if (l < 1e-9) continue;
        const c = [0, 1, 2].map((k) => (P[0][k] + P[1][k] + P[2][k]) / 3);
        if (c[1] < 0.6 || nn[1] / l < 0.5 || c[2] > cowl - 0.005 || Math.abs(c[0] - eye.x) > 0.06) continue;
        n++;
        if (nn[0] * (eye.x - c[0]) + nn[1] * (eye.y - c[1]) + nn[2] * (eye.z - c[2]) < 0 && c[2] > firstBack) firstBack = c[2];
      }
      return { n, len: cowl - firstBack };
    });
    ok(`ボンネットが室内から見える ${id}`, L.n > 50 && L.len >= (MIN_HOOD[id] ?? 0.3), `カウルから ${L.len.toFixed(2)}m 先まで表向き (面 ${L.n})`);
  }
  await swap(IDS[0]); cur = IDS[0];   // 直前の検査が どの車で終わっても B は 最初の車から
  // B. 走りながら: 位置・向き・速度 (と 横滑り) が引き継がれる
  await p.evaluate(() => window.__game.launch(22)); await p.waitForTimeout(800);
  for (const to of [...IDS.slice(1).reverse(), IDS[0]]) {
    const { a, s, sw, dt } = await swap(to);
    ok(`走行中 ${cur}→${to}`, sw === true && s.id === to && Math.abs(s.h - a.h) < 0.05 && Math.abs(s.v - a.v) < 6 && s.gear >= 1 && Math.hypot(s.x - a.x, s.z - a.z) < 9, `速度 ${a.v.toFixed(0)}→${s.v.toFixed(0)}km/h gear ${s.gear} (${dt})`);
    cur = to;
  }
  // C. 実際の操作: メニューを開いて 車のボタンを押す (読み込み直しなし・エンジン音も その車のものに替わる・音の準備が間に合う)
  const au = () => p.evaluate(() => { const a = window.__game.audio; return { ctx: !!a.ctx, ready: a.ready, n: a.sources.length, anchors: a.snd.anchors.length, red: a.redline, id: window.__game.car.spec.id, setCar: window.__game.settings.car, st: window.__game.state }; });
  const menuPick = async (id) => {
    await p.keyboard.press('Escape'); await p.waitForTimeout(400);
    if (!(await p.locator('#menu').isVisible())) { await p.waitForTimeout(800); await p.keyboard.press('Escape'); await p.waitForTimeout(400); }   // 直前のスタートの 暗転中は 受けつけないことがある
    const st = (await au()).st;
    const btn = p.locator(`.seg[data-key="car"] button[data-v="${id}"]`); await btn.scrollIntoViewIfNeeded(); await btn.tap();
    await p.waitForTimeout(300);
    const t0 = Date.now(); let a = await au();
    while (!a.ready && Date.now() - t0 < 6000) { await p.waitForTimeout(100); a = await au(); }
    return { st, a, wait: Date.now() - t0 };
  };
  for (const to of [...IDS.slice(1).reverse(), IDS[0], IDS[1]]) {
    const { st, a, wait } = await menuPick(to);
    ok(`メニューで ${to}`, st === 'menu' && a.ctx && a.id === to && a.setCar === to && a.ready && a.n === a.anchors * 2 && (await snap()).marker === 1,
      `音 ready=${a.ready} ループ ${a.n} 本 レッド ${a.red} (準備待ち ${wait}ms)`);
    const sb = p.locator('#start'); await sb.scrollIntoViewIfNeeded(); await sb.tap(); await p.waitForTimeout(500);
  }
  console.log('資源 (geometries/textures):', rounds.map((r) => `${r.geo}/${r.tex}`).join('  '));
  ok('資源が増え続けない', rounds[3].geo <= rounds[1].geo + 2 && rounds[3].tex <= rounds[1].tex + 2);
  ok('同じ車への差し替えは何もしない', (await p.evaluate(() => window.__game.applyCar(window.__game.car.spec.id))) === false);
  ok('エラーなし', errs.length === 0, errs.slice(0, 3).join(' | '));
  await b.close();
  console.log(fails ? `FAIL ${fails}` : 'すべてOK');
  process.exit(fails ? 1 : 0);
})();

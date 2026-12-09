/**
 * タッチ入力の「離しの取りこぼし」チェック (スマホ相当の画面)。使い方: node tools/touch-check.cjs [url]
 * 先に `npm run build && npx vite preview --port 4173`。押したまま 指が外へ出る・システムに中断される・ボタンが消える・画面が隠れる 等のあと
 * 舵・アクセルが残らないことを確かめる。
 */
const { chromium } = require('playwright');
(async () => {
  const URL = process.argv[2] || 'http://localhost:4173/';
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const ctx = await b.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.log('PE ' + e.message));
  await p.goto(URL);
  await p.evaluate(() => { sessionStorage.clear(); localStorage.setItem('cockpit-drive-settings-v1', JSON.stringify({ stage: 'circuit', quality: 'low', tod: 'day', car: 'r33', steerUI: 'button' })); });
  await p.goto(URL);
  await p.waitForFunction(() => document.getElementById('loading')?.style.display === 'none', null, { timeout: 180000 });
  await p.tap('#start'); await p.waitForTimeout(1500);
  const cdp = await ctx.newCDPSession(p);
  const pos = (id) => p.evaluate((i) => { const e = document.getElementById(i).getBoundingClientRect(); return [e.x + e.width / 2, e.y + e.height / 2]; }, id);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y, id]) => ({ x, y, id: id ?? 0 })) });
  const st = () => p.evaluate(() => ({ steer: +window.__game.input.steer.toFixed(2), throttle: +window.__game.input.throttle.toFixed(2) }));
  const wait = (ms) => p.waitForTimeout(ms);
  const [rx, ry] = await pos('steerR'), [gx, gy] = await pos('gas');
  let fails = 0;
  const expect = async (name, cond) => { const s = await st(); const ok = cond(s); if (!ok) fails++; console.log((ok ? 'OK  ' : 'FAIL') + ' ' + name + ' ' + JSON.stringify(s)); };
  await touch('touchStart', [[rx, ry]]); await p.waitForFunction(() => window.__game.input.steer > 0.8, null, { timeout: 2000 }).catch(() => {});   // 舵は コマごとに 増える (遅い描画でも 待つ)
  await expect('押している間は切れる', (s) => s.steer > 0.8);
  await touch('touchEnd', []); await wait(700); await expect('離すと直進に戻る', (s) => Math.abs(s.steer) < 0.02);
  await touch('touchStart', [[rx, ry]]); await wait(200); await touch('touchMove', [[rx - 300, ry - 100]]); await wait(200); await touch('touchEnd', []); await wait(700);
  await expect('ボタンの外で離しても戻る', (s) => Math.abs(s.steer) < 0.02);
  await touch('touchStart', [[rx, ry]]); await wait(300); await touch('touchCancel', []); await wait(700);
  await expect('システムに中断されても戻る', (s) => Math.abs(s.steer) < 0.02);
  await touch('touchStart', [[rx, ry]]); await wait(300);
  await p.evaluate(() => { document.getElementById('steerR').style.display = 'none'; }); await wait(400);
  await expect('押したままボタンが消えても戻る', (s) => Math.abs(s.steer) < 0.02);
  await touch('touchEnd', []); await p.evaluate(() => { document.getElementById('steerR').style.display = ''; }); await wait(300);
  await touch('touchStart', [[rx, ry]]); await wait(300);
  await p.evaluate(() => { window.dispatchEvent(new Event('blur')); }); await wait(500);
  await expect('押したまま画面のフォーカスを失っても戻る', (s) => Math.abs(s.steer) < 0.02);
  await touch('touchEnd', []); await wait(300);
  await touch('touchStart', [[gx, gy]]); await wait(500); await expect('アクセルを押すと開く', (s) => s.throttle > 0.5);
  await touch('touchEnd', []); await wait(800); await expect('アクセルを離すと閉じる', (s) => s.throttle < 0.05);
  // 見張り: 離しのイベントを一切送らずに 指の台帳だけ消えた場合 (イベントの取りこぼし) でも 押下が残らない
  await touch('touchStart', [[rx, ry]]); await wait(300);
  await p.evaluate(() => { window.__game.input.down.clear(); }); await wait(400);
  await expect('離しのイベントが届かなくても (台帳から消えたら) 戻る', (s) => Math.abs(s.steer) < 0.02);
  await touch('touchEnd', []);
  console.log(fails ? `${fails} 件失敗` : 'すべてOK');
  await b.close();
  process.exit(fails ? 1 : 0);
})();

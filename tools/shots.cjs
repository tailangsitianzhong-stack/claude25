/**
 * 目で見る点検 (E4): 入口・地図の端・川と線路の交点・立体交差を 決まった視点で撮り、一覧のページ (index.html) に並べる。
 *   npm run build && npx vite preview --port 4173 &      (別の端末で)
 *   npm run shots [-- 出力先 (既定 shots/) 地図 (town|city|all)]
 * 前の版と見比べるときは 出力先を分けて 2 回撮り、同じ名前の画像を並べる。
 */
const { execSync } = require('child_process');
const fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const OUT = path.resolve(process.argv[2] || 'shots'), ONLY = process.argv[3] || 'all', URL = process.env.SHOT_URL || 'http://localhost:4173/';
fs.mkdirSync(OUT, { recursive: true });
execSync('npx esbuild tools/shot-points.ts --bundle --platform=node --log-level=error --outfile=node_modules/.cache/shot-points.cjs');
const pts = JSON.parse(execSync('node node_modules/.cache/shot-points.cjs', { maxBuffer: 1 << 26 }).toString());
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const rows = [];
  for (const map of ['town', 'city']) {
    if (ONLY !== 'all' && ONLY !== map) continue;
    const p = await b.newPage({ viewport: { width: 960, height: 540 } });
    p.on('pageerror', (e) => console.log('PE ' + e.message));
    await p.goto(URL);
    await p.evaluate((m) => { sessionStorage.clear(); localStorage.setItem('cockpit-drive-settings-v1', JSON.stringify({ stage: m, quality: 'medium', tod: 'day' })); }, map);
    await p.goto(URL);
    await p.waitForFunction(() => document.getElementById('loading')?.style.display === 'none', null, { timeout: 180000 });
    await p.click('#start'); await p.waitForTimeout(1500);
    let n = 0;
    for (const q of pts.filter((q) => q.map === map)) {
      const c = q.cam, file = `${map}-${String(++n).padStart(2, '0')}.png`;
      await p.evaluate((c) => {
        const g = window.__game, hf = g.stage.terrain.hf;
        g.stage.traffic.maxAgents = 0; g.stage.traffic.agents.length = 0;
        g.place(c[3], c[4], 0, hf.sample(c[3], c[4]) + 1);
        g.setDebugCam([c[0], hf.sample(c[0], c[1]) + c[2], c[1], c[3], hf.sample(c[3], c[4]) + c[5], c[4]]);
      }, c);
      await p.waitForTimeout(3500);
      await p.screenshot({ path: path.join(OUT, file) });
      rows.push({ map, group: q.group, name: q.name, file });
      console.log(file, q.group, q.name);
    }
    await p.close();
  }
  await b.close();
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  let html = '<!doctype html><meta charset=utf-8><title>写真の点検</title><style>body{font:14px sans-serif;margin:16px}h2{margin:24px 0 4px}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:8px}figure{margin:0}img{width:100%}figcaption{font-size:12px;color:#555}</style><h1>写真の点検</h1>';
  for (const map of ['town', 'city']) for (const grp of [...new Set(rows.filter((r) => r.map === map).map((r) => r.group))]) {
    html += `<h2>${map === 'town' ? '潮見' : '瑞都'} / ${grp}</h2><div class=g>` + rows.filter((r) => r.map === map && r.group === grp).map((r) => `<figure><img src="${r.file}" loading=lazy><figcaption>${esc(r.name)}</figcaption></figure>`).join('') + '</div>';
  }
  fs.writeFileSync(path.join(OUT, 'index.html'), html);
  console.log('→', path.join(OUT, 'index.html'));
})();

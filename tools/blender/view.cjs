/**
 * glTF の車を ゲームと 同じ 空・光で 撮る (tools/blender/viewer.html)。
 * 使い方: 先に `npx vite --port 5174` (開発サーバー)。
 *   node tools/blender/view.cjs <model.glb> <出力の頭> <views.json> [which=glb|old] [tod=day|night] [zebra]
 *   zebra: 全部を 鏡にして 横縞を 映す (面の うねりを 見る)
 * views.json: { 名前: [位置 x,y,z, 注視点 x,y,z, 焦点距離 px (幅 549 の 写真の カメラ) , 回転] } (fit.py の cams.json と 同じ形)
 *   または { 名前: { pos, tgt, hfov(度), roll, hide: [名前の頭…] } }。座標は Blender (X 右・Y 前・Z 上)。
 * 出力: <出力の頭>_<名前>.png (1098×728)
 */
const fs = require('fs');
const { chromium } = require('playwright');
(async () => {
  const [glbPath, outHead, viewsPath, which = 'glb', tod = 'day', mode = ''] = process.argv.slice(2);
  const views = JSON.parse(fs.readFileSync(viewsPath, 'utf8'));
  const W = 1098, H = 728;
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: W, height: H } });
  const errs = [];
  p.on('pageerror', (e) => errs.push('PE ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error') errs.push('CE ' + m.text()); });
  await p.route('**/__model.glb', (r) => r.fulfill({ body: fs.readFileSync(glbPath), contentType: 'model/gltf-binary' }));
  await p.goto('http://localhost:5174/tools/blender/viewer.html');
  await p.waitForFunction(() => window.__ready, null, { timeout: 120000 });
  for (const [k, c] of Object.entries(views)) {
    const v = Array.isArray(c)
      ? { pos: c.slice(0, 3), tgt: c.slice(3, 6), hfov: (2 * Math.atan(549 / 2 / c[6]) * 180) / Math.PI, roll: c[7] || 0 }
      : c;
    const tris = await p.evaluate((a) => window.__view(a), { ...v, which, tod, w: W, h: H, zebra: mode === 'zebra' });
    await p.locator('#c').screenshot({ path: `${outHead}_${k}.png` });
    console.log(k, 'tris', tris);
  }
  if (errs.length) console.log(errs.join('\n'));
  await b.close();
})();

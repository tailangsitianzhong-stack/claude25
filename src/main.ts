/**
 * 起動: 「読み込み中」を先に描いてから本体を読み込む
 * (街のステージは地形の生成に1〜2秒かかるので、その間 真っ黒にしない)
 */
import { MAP_INFO, peekArrival } from './travel';

// マップ移動の途中なら 行き先の名前を出す
const arr = peekArrival();
if (arr) {
  const ld = document.getElementById('loading')!;
  ld.classList.add('travel');
  document.getElementById('ldName')!.textContent = MAP_INFO[arr.map].name;
  document.getElementById('ldSub')!.textContent = `${MAP_INFO[arr.map].sub} ― ${arr.from} から`;
}
requestAnimationFrame(() => requestAnimationFrame(() => {
  import('./game').catch((e) => {
    const el = document.getElementById('loading');
    if (el) el.textContent = '読み込みに失敗しました: ' + (e as Error).message;
  });
}));

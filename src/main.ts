/**
 * 起動: 「読み込み中」を先に描いてから本体を読み込む
 * (街のステージは地形の生成に1〜2秒かかるので、その間 真っ黒にしない)
 */
requestAnimationFrame(() => requestAnimationFrame(() => {
  import('./game').catch((e) => {
    const el = document.getElementById('loading');
    if (el) el.textContent = '読み込みに失敗しました: ' + (e as Error).message;
  });
}));

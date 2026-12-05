# Cockpit Drive

ブラウザで遊べる一人称(車内視点)3Dドライブゲーム。three.js + Vite + TypeScript。PC / スマホ対応。

## 遊び方
- **PC**: W/↑ アクセル、S/↓ ブレーキ(止まるとバック)、A D/←→ ハンドル、Space サイドブレーキ、ドラッグで見回し、R コースに戻る、Esc メニュー
- **スマホ(横向き)**: 左のハンドルを回す、右のGAS/BRAKE、HAND=サイドブレーキ、画面ドラッグで見回し、⟲=コースに戻る
- モード: フリードライブ / タイムアタック(ベストラップはブラウザに保存)
- 画質: 自動(FPSに応じて解像度を調整) / 低 / 中 / 高、時間帯: 昼 / 夕方 / 夜

## 開発
```
npm install --include=dev
npm run dev      # 開発サーバー (同一Wi-Fiのスマホから http://<PCのIP>:5173 で確認可)
npm run build    # dist/ に静的ファイルを出力
```

## 公開
`dist/` は静的ファイルなので、GitHub Pages / Cloudflare Pages などにそのまま置けます。
`.github/workflows/deploy.yml` は main への push で GitHub Pages へ自動デプロイします
(リポジトリ設定の Pages で Source を「GitHub Actions」にしてください)。

## 構成
- `src/car.ts` 車両の簡易物理(AT、グリップ、ドリフト)
- `src/track.ts` コース(スプライン)・路面・ガードレール
- `src/world.ts` 空・光・木・建物・街灯、時間帯、画質
- `src/cockpit.ts` 車内モデル、メーター、ルームミラー
- `src/input.ts` キーボード / タッチ操作、`src/audio.ts` エンジン音など

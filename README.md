# Cockpit Drive

ブラウザで遊べる一人称(車内視点)3Dドライブゲーム。three.js + Vite + TypeScript。PC / スマホ対応。

## 遊び方
- **PC**: W/↑ アクセル、S/↓ ブレーキ(止まるとバック)、A D/←→ ハンドル、Space サイドブレーキ、ドラッグで見回し、R コースに戻る、Esc メニュー
- **スマホ(横向き)**: 左のハンドルを回す、右のGAS/BRAKE、HAND=サイドブレーキ、画面ドラッグで見回し、⟲=コースに戻る
- モード: フリードライブ / タイムアタック(ベストラップはブラウザに保存)
- 走行アシスト: 強(横滑り・空転をほぼ防ぐ) / 弱(軽いドリフトまで許す) / なし(FRらしいパワーオーバー。上級者向け)
- 画質: 自動 / 低 / 中 / 高、時間帯: 昼 / 夕方 / 夜
  - 自動は起動時に画面のリフレッシュレート(30/60/120Hzなど)を測り、FPSを見ながら画質ティアを上下させる。上げた直後に重くなったら、そのティアはしばらく試さない

## 開発
```
npm install --include=dev
npm run dev      # 開発サーバー (同一Wi-Fiのスマホから http://<PCのIP>:5173 で確認可)
npm run build    # dist/ に静的ファイルを出力
npm run check:physics   # 車両物理の回帰チェック(加速・制動・旋回・スピン・壁・自動操縦2周)
```

## 公開
`dist/` は静的ファイルなので、GitHub Pages / Cloudflare Pages などにそのまま置けます。
`.github/workflows/deploy.yml` は main への push で GitHub Pages へ自動デプロイします
(リポジトリ設定の Pages で Source を「GitHub Actions」にしてください)。

## 構成
- `src/car.ts` 車両物理: 2輪ダイナミクスモデル(前後軸のスリップ角とタイヤ横力、荷重移動、摩擦円、TCS/スタビリティアシスト、AT、ガードレールとの回転込みの衝突)。1/240秒の固定ステップで積分
- `src/quality.ts` 画質ティアと自動調整
- `src/track.ts` コース(スプライン)・路面・ガードレール
- `src/world.ts` 空・光・木・建物・街灯、時間帯、画質
- `src/cockpit.ts` 車内モデル、メーター、ルームミラー(目の位置を鏡面で反転した仮想カメラで描画)
- `tools/physics-check.ts` 物理の回帰チェック
- `src/input.ts` キーボード / タッチ操作、`src/audio.ts` エンジン音など

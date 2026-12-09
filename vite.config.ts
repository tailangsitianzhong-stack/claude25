import { defineConfig } from 'vite';
// es2022: 大都会のステージを 必要な時だけ読み込む (game.ts の top-level await)
// .glb は 資産として 扱う (carbody-gltf.ts が ?inline で data URL にして 別の JS に 入れる。公開先が .glb を 配れないため)
export default defineConfig({ base: './', assetsInclude: ['**/*.glb'], build: { target: 'es2022' } });

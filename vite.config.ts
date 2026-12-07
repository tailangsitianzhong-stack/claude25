import { defineConfig } from 'vite';
// es2022: 大都会のステージを 必要な時だけ読み込む (game.ts の top-level await)
export default defineConfig({ base: './', build: { target: 'es2022' } });

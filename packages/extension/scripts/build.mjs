import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

const rootDir = resolve(import.meta.dirname, '..');
const distDir = resolve(rootDir, 'dist');

async function buildExtension() {
  // Pass 1: UI pages (popup, dashboard) + MV3 module service worker + public/icons
  await build({
    configFile: false,
    root: rootDir,
    plugins: [react()],
    publicDir: 'public',
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      rollupOptions: {
        input: {
          popup: resolve(rootDir, 'popup.html'),
          dashboard: resolve(rootDir, 'dashboard.html'),
          serviceWorker: resolve(rootDir, 'src/background/serviceWorker.ts'),
        },
        output: {
          entryFileNames: (chunkInfo) =>
            chunkInfo.name === 'serviceWorker' ? 'serviceWorker.js' : 'assets/[name]-[hash].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash].[ext]',
        },
      },
    },
  });

  // Pass 2: MAIN-world API tap as a self-contained IIFE (no top-level imports)
  await build({
    configFile: false,
    root: rootDir,
    publicDir: false,
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      lib: {
        entry: resolve(rootDir, 'src/content/mainWorldTap.ts'),
        name: 'KickTrackerMainWorldTap',
        formats: ['iife'],
        fileName: () => 'mainWorldTap.js',
      },
    },
  });

  // Pass 3: ISOLATED-world content script as a self-contained IIFE (no top-level imports)
  await build({
    configFile: false,
    root: rootDir,
    plugins: [react()],
    publicDir: false,
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      lib: {
        entry: resolve(rootDir, 'src/content/contentMain.ts'),
        name: 'KickTrackerContentMain',
        formats: ['iife'],
        fileName: () => 'contentMain.js',
      },
    },
  });

  // Pass 4: twitch.tv content script (desktop sign-in handoff only), self-contained IIFE
  await build({
    configFile: false,
    root: rootDir,
    publicDir: false,
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      lib: {
        entry: resolve(rootDir, 'src/content/twitchHandoff.ts'),
        name: 'KickTrackerTwitchHandoff',
        formats: ['iife'],
        fileName: () => 'twitchHandoff.js',
      },
    },
  });

  mkdirSync(distDir, { recursive: true });
  copyFileSync(resolve(rootDir, 'manifest.json'), resolve(distDir, 'manifest.json'));

  const requiredFiles = [
    'manifest.json',
    'mainWorldTap.js',
    'contentMain.js',
    'twitchHandoff.js',
    'serviceWorker.js',
    'popup.html',
    'dashboard.html',
    'icons/icon16.png',
    'icons/icon48.png',
    'icons/icon128.png',
  ];

  for (const rel of requiredFiles) {
    if (!existsSync(resolve(distDir, rel))) {
      throw new Error(`Expected build artifact missing: dist/${rel}`);
    }
  }

  for (const iifeFile of ['mainWorldTap.js', 'contentMain.js', 'twitchHandoff.js']) {
    const content = readFileSync(resolve(distDir, iifeFile), 'utf8');
    if (/^\s*import\s+/m.test(content)) {
      throw new Error(`MV3 IIFE violation: top-level import found in dist/${iifeFile}`);
    }
  }
}

buildExtension().catch((err) => {
  console.error(err);
  process.exit(1);
});

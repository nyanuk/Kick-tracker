import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

const rootDir = resolve(import.meta.dirname, '..');
const appVersion = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8')).version;
const distDir = resolve(rootDir, 'dist');

const NODE_EXTERNALS = [
  'electron',
  ...builtinModules,
  ...builtinModules.map((mod) => `node:${mod}`),
];

async function buildCjsTarget(options) {
  await build({
    configFile: false,
    root: rootDir,
    publicDir: false,
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    ssr: {
      noExternal: ['@kick-tracker/core'],
      external: NODE_EXTERNALS,
    },
    build: {
      outDir: options.outDir,
      emptyOutDir: false,
      minify: false,
      sourcemap: false,
      lib: {
        entry: resolve(rootDir, options.entry),
        formats: ['cjs'],
        fileName: () => options.fileName,
      },
      rollupOptions: {
        external: NODE_EXTERNALS,
        output: {
          exports: 'auto',
          entryFileNames: options.fileName,
        },
      },
    },
  });
}

async function buildDesktop() {
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });

  // 1. Electron Main process (CJS, electron external, @kick-tracker/core bundled inline)
  await buildCjsTarget({
    entry: 'src/main/index.ts',
    outDir: 'dist/main',
    fileName: 'index.cjs',
  });

  // 2. Kick Worker Preload (CJS, electron external, @kick-tracker/core bundled inline)
  await buildCjsTarget({
    entry: 'src/preload/kickPreload.ts',
    outDir: 'dist/preload',
    fileName: 'kickPreload.cjs',
  });

  // 3. Dashboard Preload (CJS, sandbox-safe: electron external only)
  await buildCjsTarget({
    entry: 'src/preload/dashboardPreload.ts',
    outDir: 'dist/preload',
    fileName: 'dashboardPreload.cjs',
  });

  // 4. Twitch Worker Preload (CJS, electron external, @kick-tracker/core bundled inline)
  await buildCjsTarget({
    entry: 'src/preload/twitchPreload.ts',
    outDir: 'dist/preload',
    fileName: 'twitchPreload.cjs',
  });

  // 5. Vite React Renderer (relative asset paths for file:// loading in Electron)
  await build({
    configFile: false,
    root: rootDir,
    base: './',
    plugins: [react()],
    publicDir: false,
    define: {
      __APP_VERSION__: JSON.stringify(appVersion),
    },
    build: {
      outDir: 'dist/renderer',
      emptyOutDir: true,
    },
  });

  const requiredArtifacts = [
    'dist/main/index.cjs',
    'dist/preload/kickPreload.cjs',
    'dist/preload/dashboardPreload.cjs',
    'dist/preload/twitchPreload.cjs',
    'dist/renderer/index.html',
  ];

  for (const rel of requiredArtifacts) {
    if (!existsSync(resolve(rootDir, rel))) {
      throw new Error(`Expected desktop build artifact missing: ${rel}`);
    }
  }

  for (const cjsRel of [
    'dist/main/index.cjs',
    'dist/preload/kickPreload.cjs',
    'dist/preload/dashboardPreload.cjs',
    'dist/preload/twitchPreload.cjs',
  ]) {
    const content = readFileSync(resolve(rootDir, cjsRel), 'utf8');
    if (content.includes('@kick-tracker/core')) {
      throw new Error(
        `Bundle verification failed: ${cjsRel} still references @kick-tracker/core externally`,
      );
    }
  }
}

buildDesktop().catch((err) => {
  console.error(err);
  process.exit(1);
});

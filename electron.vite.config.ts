import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { voiceSdkChunkIntruders } from './src/shared/voiceSdkChunk';
import { resolve, dirname } from 'node:path';
import { readFileSync, copyFileSync, mkdirSync, statSync } from 'node:fs';
import { resolveBuildInfo } from './src/shared/buildInfo';
import { checkoutShortSha } from './scripts/checkoutSha';

// Single source of truth for the displayed app version: package.json.
const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf-8'));
// t-603: which build exactly. The short git sha and the build date are fixed here, at build time, next
// to the version; Settings shows them (src/shared/buildInfo.ts). BUILD_SHA / BUILD_DATE override, for a
// build made from a source export with no .git — release builds do exactly that (hive/release/go600.sh exports
// BUILD_SHA=<the archived commit>). git is trusted only if it resolves THIS directory, never a parent repo.
const build = resolveBuildInfo({
  env: process.env,
  gitShortSha: () => checkoutShortSha(__dirname),
  now: () => new Date()
});
const define = {
  __APP_VERSION__: JSON.stringify(pkg.version),
  __BUILD_SHA__: JSON.stringify(build.sha),
  __BUILD_DATE__: JSON.stringify(build.date)
};

// Anonymous product analytics (src/main/analytics.ts, contract in TELEMETRY.md).
// The PostHog project key is a PUBLIC write-only token, but it is still injected
// at BUILD time from the environment (release CI sets it from a repo secret)
// rather than committed: local dev builds and forks compile with '' and the
// whole analytics module no-ops for them. Main-process only.
const defineMain = {
  ...define,
  __POSTHOG_KEY__: JSON.stringify(process.env.POSTHOG_KEY ?? ''),
  __POSTHOG_HOST__: JSON.stringify(process.env.POSTHOG_HOST ?? 'https://us.i.posthog.com')
};

// Copy raw .cjs main-process sidecars into out/main after the main bundle is
// written. electron-vite/rollup neither bundles nor copies require()'d .cjs
// sidecars, so without this the boot-time `require('./slack-trigger.cjs')` is
// missing from out/main — which crashed the packaged app (#66) AND `npm run
// dev` (#67). A writeBundle hook runs after the main build in BOTH dev and
// build, so the sidecar is emitted from a single place for every path.
function copyMainSidecars() {
  const ASSETS: Array<[string, string]> = [
    ['src/main/slack-trigger.cjs', 'out/main/slack-trigger.cjs'],
    // Knowledge Graph core: required by knowledge.ts at runtime (pure-JS, no
    // native deps), so it must be emitted next to the main bundle like the
    // Slack sidecar above.
    ['src/main/kg-core.cjs', 'out/main/kg-core.cjs']
  ];
  return {
    name: 'copy-main-cjs-sidecars',
    writeBundle() {
      for (const [fromRel, toRel] of ASSETS) {
        const from = resolve(__dirname, fromRel);
        const to = resolve(__dirname, toRel);
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(from, to);
        const copied = statSync(to);
        if (!copied.isFile() || copied.size === 0) {
          throw new Error(`Failed to copy main-process sidecar: ${fromRel} -> ${toRel}`);
        }
      }
    }
  };
}

// t-556d follow-up (Jim): fail the renderer build when app source lands in a voice-sdk-*
// chunk, because rendererConsole.ts drops every console line from those chunks (SDK_SOURCE).
function voiceSdkChunkGuard(): Plugin {
  return {
    name: 'voice-sdk-chunk-guard',
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).flatMap((c) => (c.type === 'chunk' ? [{ fileName: c.fileName, moduleIds: c.moduleIds }] : []));
      const bad = voiceSdkChunkIntruders(chunks);
      if (bad.length) throw new Error(`[t-556d] app source in a voice SDK chunk; its console lines would be dropped from the run log: ${bad.join(', ')}`);
    }
  };
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), copyMainSidecars()],
    define: defineMain,
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    define,
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts'), stapler: resolve(__dirname, 'src/preload/stapler.ts') }
      }
    }
  },
  renderer: {
    define,
    root: resolve(__dirname, 'src/renderer'),
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html'), puck: resolve(__dirname, 'src/renderer/puck.html') },
        // t-556d: every chunk holding a voice SDK module (@openai/agents-*) is NAMED voice-sdk-*,
        // so main tells its console lines apart by ORIGIN (rendererConsole.ts) and keeps dictated
        // text out of the run log without matching the SDK's text. Naming only: rollup's split is
        // unchanged, so the SDK stays lazy (t-385). Not manualChunks: it pulled vite's preload
        // helper into the SDK chunk, and index then imported (and preloaded) it at boot.
        // Assumption (Jim): voice-sdk-* must hold ONLY @openai/agents-* code (and its deps), or app lines
        // there would be dropped from the run log too; voiceSdkChunkGuard below fails the build if not.
        output: {
          chunkFileNames: (chunk: { moduleIds: string[] }) => (chunk.moduleIds.some((id) => /[\\/]node_modules[\\/]@openai[\\/]agents-/.test(id)) ? 'assets/voice-sdk-[hash].js' : 'assets/[name]-[hash].js')
        }
      }
    },
    plugins: [react(), voiceSdkChunkGuard()],
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src/renderer/src'),
        '@brand': resolve(__dirname, 'docs'),
        '@shared': resolve(__dirname, 'src/shared')
      }
    }
  }
});

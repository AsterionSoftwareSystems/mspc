/**
 * t-556d follow-up (Jim's review): rendererConsole.ts drops every console line whose ORIGIN
 * is a voice-sdk-* chunk (SDK_SOURCE), whatever it says. That is right only while those
 * chunks hold nothing but the SDK (@openai/agents-*) and its node_modules dependencies. If
 * app code ever imports the SDK and rollup puts it in the same chunk, the app's own lines
 * would be dropped too. The renderer build runs this over its chunks and fails when it
 * finds any (electron.vite.config.ts, voiceSdkChunkGuard).
 */

/** The modules electron.vite.config.ts's chunkFileNames names voice-sdk-*. */
export const VOICE_SDK_MODULE = /[\\/]node_modules[\\/]@openai[\\/]agents-/;

const NODE_MODULES = /[\\/]node_modules[\\/]/;

/** "<chunk>: <module id>" for every app module inside a voice-sdk-* chunk. Rollup's
 *  virtual helpers (ids starting with \0) and any node_modules code are not app code. */
export function voiceSdkChunkIntruders(chunks: Array<{ fileName: string; moduleIds: string[] }>): string[] {
  return chunks
    .filter((c) => /(^|[\\/])voice-sdk-[^\\/]*\.js$/.test(c.fileName))
    .flatMap((c) => c.moduleIds
      .filter((id) => !id.startsWith('\0') && !NODE_MODULES.test(id))
      .map((id) => `${c.fileName}: ${id}`));
}

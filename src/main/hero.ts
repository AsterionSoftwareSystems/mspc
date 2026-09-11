/**
 * Fetch + cache the Settings hero payload.
 *
 * Same shape as the skills catalog: served from cache when fresh, refreshed in
 * the background otherwise, and NEVER fatal — a failed fetch falls back to the
 * cached copy, then to the defaults compiled into the app. The card must render
 * instantly and offline, because it sits at the top of a dialog people open to
 * change a folder.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { getText } from './fetchText';
import { parseHeroPayload, DEFAULT_HERO, type HeroPayload } from '../shared/heroPayload';

const HERO_URL =
  'https://raw.githubusercontent.com/chaitanyagiri/munder-difflin/main/docs/hero.json';
/** Plan copy and sponsors change on a human timescale. */
const TTL_MS = 6 * 60 * 60 * 1000;

/**
 * The fork does not fetch this card from upstream.
 *
 * HERO_URL is upstream's repository, and this payload exists precisely so that
 * it "can change without a release" — which, in a fork, means upstream deciding
 * what the fork's Settings dialog says: its plan copy, a sponsor, a notice. The
 * fetch fires whenever the card mounts and the cache is older than TTL_MS, so it
 * is not a one-off: it recurs every six hours for as long as Settings is opened.
 * The first launch of this fork fetched it at 10:09.
 *
 * The card is NOT removed. It renders DEFAULT_HERO, the copy compiled into the
 * app — which is what it already fell back to whenever the network failed. The
 * cache is ignored on purpose too: a hero.json already on disk came from
 * upstream, so serving it would still be upstream's words in the fork's dialog.
 * `stale: false` because this is the fork's final answer, not a degraded one.
 *
 * Same criterion as UPDATES_DISABLED in updater.ts: the build decision wins.
 */
const HERO_REMOTE_DISABLED = true;

export async function loadHero(
  cachePath: string,
  opts: { force?: boolean } = {}
): Promise<{ hero: HeroPayload; fetchedAt: number; stale: boolean }> {
  if (HERO_REMOTE_DISABLED) return { hero: DEFAULT_HERO, fetchedAt: 0, stale: false };
  let cached: { hero: HeroPayload; fetchedAt: number } | null = null;
  try {
    if (existsSync(cachePath)) cached = JSON.parse(readFileSync(cachePath, 'utf8'));
  } catch { cached = null; }

  if (cached && !opts.force && Date.now() - cached.fetchedAt < TTL_MS) {
    return { hero: cached.hero, fetchedAt: cached.fetchedAt, stale: false };
  }

  try {
    const body = await getText(HERO_URL, { timeoutMs: 8000 });
    // Parse the JSON and the SHAPE separately: valid JSON that is not a hero
    // payload must still degrade to defaults rather than render as undefined.
    const hero = parseHeroPayload(JSON.parse(body));
    const payload = { hero, fetchedAt: Date.now() };
    try {
      mkdirSync(dirname(cachePath), { recursive: true });
      writeFileSync(cachePath, JSON.stringify(payload));
    } catch { /* cache is an optimisation */ }
    return { ...payload, stale: false };
  } catch {
    if (cached) return { hero: cached.hero, fetchedAt: cached.fetchedAt, stale: true };
    return { hero: DEFAULT_HERO, fetchedAt: 0, stale: true };
  }
}

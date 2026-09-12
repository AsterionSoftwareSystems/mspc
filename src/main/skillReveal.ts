import { resolve, sep } from 'node:path';
import { isInside, realpathLoose } from './fs';

/**
 * t-536: the path `skills:reveal` may show in the file manager, or null.
 *
 * The old check was LEXICAL only (`target.startsWith(root + sep)`), so a symlink
 * inside a skills root that points elsewhere (a hand-made link, or one an agent
 * planted in a registered repo) passed it and revealed whatever it pointed at.
 * Now, following t-525 F4 (fs.ts safeJoin), containment is ALSO checked after
 * resolving symlinks on both sides, with the same helpers. The lexical check is
 * kept, against the same root, so nothing the old check refused is accepted now:
 * a path outside every root that links INTO one stays refused, and a root itself
 * is still not revealable. A root that is itself a symlink (a dotfiles setup)
 * keeps working, since the root is resolved too. The returned path is the caller's
 * resolved path, unchanged.
 */
export function skillRevealTarget(path: unknown, roots: readonly string[]): string | null {
  if (typeof path !== 'string' || !path.trim()) return null;
  const target = resolve(path);
  const real = realpathLoose(target);
  const ok = roots.some((r) => {
    if (typeof r !== 'string' || !r.trim()) return false;
    const lexRoot = resolve(r);
    if (!target.startsWith(lexRoot + sep)) return false;
    const realRoot = realpathLoose(lexRoot);
    return real !== realRoot && isInside(realRoot, real);
  });
  return ok ? target : null;
}

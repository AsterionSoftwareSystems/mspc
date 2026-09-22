/** C7: remote bundles remain data until local review authorizes an isolated first run. */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const OID = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const REVIEW_TOKEN = Symbol('local-human-review');

export interface QuarantineIdentity {
  team_id: string; correlation_id: string; project_id: string; transfer_digest: string; base_oid: string; candidate_oid: string;
}
export interface ExecutionSurface { argv: readonly string[]; timeout_ms: number }
export interface ReviewBinding extends QuarantineIdentity {
  execution_surface: ExecutionSurface; reviewer: string; review_artifact: string;
}
interface StoredReview extends ReviewBinding { binding_digest: string; reviewed_at: number }
interface StoredImport extends QuarantineIdentity { imported_at: number }
interface ReviewState { version: 1; imports: Record<string, StoredImport>; reviews: Record<string, StoredReview>; events: Array<{ kind: 'read' | 'run'; correlation_id: string; at: number }> }

export type ImportResult = { ok: true; ref: string } | { ok: false; reason: string };
export type RunResult = { ok: true; stdout: string; stderr: string } | { ok: false; reason: string };

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value);
}
const digest = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
const validIdentity = (v: QuarantineIdentity) => UUID.test(v.team_id) && UUID.test(v.correlation_id)
  && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(v.project_id) && DIGEST.test(v.transfer_digest) && OID.test(v.base_oid) && OID.test(v.candidate_oid);

export class TeamQuarantine {
  private readonly root: string;
  private readonly repo: string;
  private readonly hooks: string;
  private readonly stateFile: string;
  private state: ReviewState = { version: 1, imports: {}, reviews: {}, events: [] };

  constructor(hiveRoot: string, private readonly now: () => number = Date.now) {
    this.root = join(hiveRoot, 'team', 'quarantine');
    this.repo = join(this.root, 'objects.git');
    this.hooks = join(this.root, 'empty-hooks');
    this.stateFile = join(this.root, 'reviews.json');
    mkdirSync(this.hooks, { recursive: true });
    if (!existsSync(this.repo)) {
      mkdirSync(this.root, { recursive: true });
      this.git(['init', '--bare', this.repo], undefined);
    }
    if (existsSync(this.stateFile)) {
      try {
        const parsed = JSON.parse(readFileSync(this.stateFile, 'utf8')) as ReviewState;
        if (parsed.version !== 1 || !parsed.reviews || !Array.isArray(parsed.events)) throw new Error('shape');
        parsed.imports ??= {}; this.state = parsed;
      } catch {
        renameSync(this.stateFile, `${this.stateFile}.corrupt-${this.now()}-${randomBytes(3).toString('hex')}`);
      }
    }
  }

  calculatedRef(identity: Pick<QuarantineIdentity, 'team_id' | 'correlation_id'>): string {
    if (!UUID.test(identity.team_id) || !UUID.test(identity.correlation_id)) throw new Error('invalid quarantine identity');
    return `refs/heads/teams/${identity.team_id}/${identity.correlation_id}`;
  }

  hasImported(identity: QuarantineIdentity): boolean {
    if (!validIdentity(identity)) return false;
    const imported = this.state.imports[identity.correlation_id];
    if (!imported || canonical({ ...imported, imported_at: 0 }) !== canonical({ ...identity, imported_at: 0 })) return false;
    try { return this.git(['rev-parse', '--verify', this.calculatedRef(identity)]).stdout.trim() === identity.candidate_oid; }
    catch { return false; }
  }

  /** Imports objects only; bundle header refs are never used as destinations. */
  importBundle(bundleFile: string, identity: QuarantineIdentity): ImportResult {
    if (!validIdentity(identity)) return { ok: false, reason: 'invalid-identity' };
    const ref = this.calculatedRef(identity);
    try {
      if (createHash('sha256').update(readFileSync(bundleFile)).digest('hex') !== identity.transfer_digest) return { ok: false, reason: 'transfer-digest-mismatch' };
      this.git(['bundle', 'verify', bundleFile]);
      this.git(['bundle', 'unbundle', bundleFile]);
      this.git(['cat-file', '-e', `${identity.base_oid}^{commit}`]);
      this.git(['cat-file', '-e', `${identity.candidate_oid}^{commit}`]);
      this.candidateEntries(identity.candidate_oid); // Reject links, gitlinks and unsafe paths before review/ref readiness.
      const old = this.git(['rev-parse', '--verify', '-q', ref], true).stdout.trim();
      if (old && old !== identity.candidate_oid) return { ok: false, reason: 'correlation-conflict' };
      if (!old) this.git(['update-ref', ref, identity.candidate_oid, '0'.repeat(40)]);
      const prior = this.state.imports[identity.correlation_id];
      if (prior && canonical({ ...prior, imported_at: 0 }) !== canonical({ ...identity, imported_at: 0 })) return { ok: false, reason: 'correlation-conflict' };
      const before = structuredClone(this.state);
      try { this.state.imports[identity.correlation_id] = { ...structuredClone(identity), imported_at: this.now() }; this.save(); }
      catch { this.state = before; return { ok: false, reason: 'bundle-invalid' }; }
      return { ok: true, ref };
    } catch {
      // Corruption is correlation-scoped: no ready ref/review is created and unrelated refs survive.
      return { ok: false, reason: 'bundle-invalid' };
    }
  }

  readForReview(identity: QuarantineIdentity, teamLabel: string): string {
    if (!validIdentity(identity)) throw new Error('invalid quarantine identity');
    const ref = this.calculatedRef(identity);
    if (this.git(['rev-parse', '--verify', ref]).stdout.trim() !== identity.candidate_oid) throw new Error('candidate changed');
    const diff = this.git(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', identity.base_oid, identity.candidate_oid, '--']).stdout;
    this.state.events.push({ kind: 'read', correlation_id: identity.correlation_id, at: this.now() }); this.save();
    return `UNTRUSTED REMOTE CONTENT from ${teamLabel}\n${diff}`;
  }

  createLocalReviewer(humanGate: (binding: ReviewBinding) => boolean): { approve(binding: ReviewBinding): boolean } {
    return { approve: (binding) => humanGate(binding) && this.writeReview(REVIEW_TOKEN, binding) };
  }

  private writeReview(token: symbol, binding: ReviewBinding): boolean {
    if (token !== REVIEW_TOKEN || !validIdentity(binding) || !binding.reviewer || !binding.review_artifact || !validSurface(binding.execution_surface)) return false;
    const ref = this.calculatedRef(binding);
    if (this.git(['rev-parse', '--verify', ref]).stdout.trim() !== binding.candidate_oid) return false;
    this.state.reviews[binding.correlation_id] = { ...structuredClone(binding), binding_digest: digest(binding), reviewed_at: this.now() };
    this.save(); return true;
  }

  run(binding: ReviewBinding, backend: SandboxBackend = new BubblewrapBackend()): RunResult {
    const review = this.state.reviews[binding.correlation_id];
    if (!review || review.binding_digest !== digest(binding)) return { ok: false, reason: 'review-required-or-stale' };
    if (this.git(['rev-parse', '--verify', this.calculatedRef(binding)]).stdout.trim() !== binding.candidate_oid) return { ok: false, reason: 'review-required-or-stale' };
    if (!backend.available()) return { ok: false, reason: 'sandbox-unavailable' };
    const workspace = mkdtempSync(join(this.root, 'run-'));
    try {
      this.materialize(binding.candidate_oid, workspace);
      let result: RunResult;
      try { result = backend.run(workspace, binding.execution_surface); }
      catch { return { ok: false, reason: 'sandbox-failed' }; }
      this.state.events.push({ kind: 'run', correlation_id: binding.correlation_id, at: this.now() }); this.save();
      return result;
    } catch { return { ok: false, reason: 'candidate-invalid' }; }
    finally { rmSync(workspace, { recursive: true, force: true }); }
  }

  private candidateEntries(oid: string): Array<{ mode: number; object: string; relative: string }> {
    const raw = this.git(['ls-tree', '-rz', '--full-tree', oid]).stdout;
    return raw.split('\0').filter(Boolean).map((item) => {
      const match = /^(100644|100755) blob ([0-9a-f]{40})\t([^\0]+)$/.exec(item);
      if (!match) throw new Error('unsupported candidate entry');
      const relative = match[3];
      if (relative.startsWith('/') || relative.split('/').some((part) => !part || part === '.' || part === '..')) throw new Error('unsafe candidate path');
      return { mode: match[1] === '100755' ? 0o700 : 0o600, object: match[2], relative };
    });
  }

  private materialize(oid: string, workspace: string): void {
    for (const entry of this.candidateEntries(oid)) {
      const output = join(workspace, entry.relative); mkdirSync(join(output, '..'), { recursive: true });
      writeFileSync(output, this.gitBuffer(['cat-file', 'blob', entry.object]), { mode: entry.mode });
    }
  }

  private git(args: string[], allowFailure = false): { stdout: string } {
    const result = spawnSync('git', ['--git-dir', this.repo, '-c', `core.hooksPath=${this.hooks}`, '-c', 'protocol.allow=never', ...args],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: this.root, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' } });
    if (!allowFailure && result.status !== 0) throw new Error(result.stderr || 'git failed');
    return { stdout: result.stdout ?? '' };
  }
  private gitBuffer(args: string[]): Buffer {
    const result = spawnSync('git', ['--git-dir', this.repo, '-c', `core.hooksPath=${this.hooks}`, ...args], { maxBuffer: 16 * 1024 * 1024 });
    if (result.status !== 0) throw new Error('git object read failed'); return result.stdout;
  }
  private save(): void { const temp = `${this.stateFile}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`; writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600 }); renameSync(temp, this.stateFile); }
}

const validSurface = (surface: ExecutionSurface) => Array.isArray(surface.argv) && surface.argv.length > 0 && surface.argv.length <= 32
  && surface.argv.every((arg) => typeof arg === 'string' && arg.length > 0 && arg.length <= 1024)
  && Number.isInteger(surface.timeout_ms) && surface.timeout_ms > 0 && surface.timeout_ms <= 5 * 60_000;

export interface SandboxBackend { available(): boolean; run(workspace: string, surface: ExecutionSurface): RunResult }

export class BubblewrapBackend implements SandboxBackend {
  available(): boolean { return spawnSync('bwrap', ['--version'], { stdio: 'ignore' }).status === 0; }
  run(workspace: string, surface: ExecutionSurface): RunResult {
    if (!validSurface(surface)) return { ok: false, reason: 'invalid-execution-surface' };
    const args = ['--die-with-parent', '--new-session', '--unshare-all', '--clearenv', '--setenv', 'HOME', '/home/runner', '--setenv', 'PATH', '/usr/bin:/bin',
      '--ro-bind', '/usr', '/usr', '--ro-bind-try', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64', '--ro-bind-try', '/bin', '/bin',
      '--bind', workspace, '/work', '--tmpfs', '/tmp', '--dir', '/home/runner', '--proc', '/proc', '--dev', '/dev', '--chdir', '/work',
      '--rlimit-nofile', '64', '--rlimit-nproc', '32', '--', ...surface.argv];
    const result = spawnSync('bwrap', args, { encoding: 'utf8', timeout: surface.timeout_ms, maxBuffer: 4 * 1024 * 1024, env: {} });
    return result.status === 0 ? { ok: true, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
      : { ok: false, reason: result.error?.message ?? `sandbox-exit-${result.status ?? 'signal'}` };
  }
}

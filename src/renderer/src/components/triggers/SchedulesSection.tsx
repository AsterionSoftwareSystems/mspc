import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { PixelButton } from '../PixelButton';
import { useStore } from '@/store/store';
import {
  Callout, Chip, Field, Hint, MiniButton, Muted, Select, SchedulePicker, SubCard, SubHeader,
  Toggle, fmtInterval, inputStyle, textareaStyle, weeklyDraft, weeklyIsUsable,
  type SaveStatus, type WeeklyDraft
} from './ui';
import { formatWeekly, nextWeeklyFireMs } from '@shared/weeklySchedule';
import { useRtl } from '@/i18n/useDirection';

/**
 * SCHEDULES — recurring auto-dispatched missions. The oldest trigger type, and
 * until now the whole of this tab.
 *
 * Two gaps closed on the way over: a mission's PROMPT (`body`) is now visible on
 * the row and editable when the row is expanded — the seeded missions used to
 * dispatch text nobody could read — and the frequency is editable on every
 * mission, not just the retired compact one.
 */

/** Mirrors `ScheduledMission` in src/main/config.ts (and preload). Declared here
 *  so this component owns no cross-package import. */
export interface ScheduledMission {
  id: string;
  label: string;
  intervalMs: number;
  to: string;
  body: string;
  enabled: boolean;
  autoCompact?: boolean;
  lastFiredAt?: number;
  kind?: 'dispatch' | 'heartbeat' | 'compact';
  quietThresholdMs?: number;
  /** Day-of-week + time. Present ⇒ this replaces intervalMs (main/config.ts). */
  weekly?: { days: number[]; minute: number };
}

const DEFAULT_INTERVAL_MS = 3_600_000;

/** Relative-time label. Needs the translator because the qualifiers ("ago",
 *  "in", "just now") are UI copy, not data. */
export function relTime(ms: number, t: TFunction): string {
  const past = ms >= 0;
  const a = Math.abs(ms);
  if (a < 45_000) return t('schedulesSection.justNow');
  const mins = Math.round(a / 60_000);
  const unit = mins < 60 ? `${mins}m` : mins < 1440 ? `${Math.round(mins / 60)}h` : `${Math.round(mins / 1440)}d`;
  return past ? t('schedulesSection.ago', { unit }) : t('schedulesSection.in', { unit });
}

/** The schedule list's data: loaded once, refreshed when the scheduler stamps a
 *  fire, written through optimistically. Moved out of SchedulesSection as it was
 *  (t-546) so the Pro Automations screen reuses it; the two never mount together
 *  (TriggersTab renders one or the other by skin), so there is one owner at a time. */
export function useMissions() {
  const [missions, setMissions] = useState<ScheduledMission[]>([]);
  // 'ok' while the stored schedule and the one on screen are the same thing; 'unknown'
  // when we could not even find out which is which (Ryan M2).
  const [save, setSave] = useState<SaveStatus>({ status: 'ok', reason: '' });
  /** The last list main CONFIRMED. The fallback when a transport failure means the reply
   *  carries nothing and the authoritative read cannot be reached either. */
  const confirmed = useRef<ScheduledMission[] | null>(null);
  /** Ryan M2: an older failure must never overwrite a newer edit. Each write takes a
   *  ticket; a reply whose ticket is stale is dropped rather than applied late. */
  const seq = useRef(0);

  useEffect(() => {
    const load = () => {
      window.cth.listMissions().then((m) => { confirmed.current = m; setMissions(m); }).catch(() => { /* noop */ });
    };
    load();
    // Refresh "last fired" when the scheduler stamps a beat/dispatch.
    return window.cth.onMissionsUpdated(load);
  }, []);

  // t-774 (3): this was optimistic AND fire-and-forget — "the list is the truth on
  // screen" with `.catch(noop)` under it. A `missions:save` that could not write rejected
  // the invoke, the rejection was swallowed, and the timers were never re-armed: a
  // mission the user had just switched OFF kept firing behind a switch that read off, on
  // the user's own token budget. Main now answers with the STORED list either way, so the
  // screen can go back to what is really running instead of showing what was asked for.
  //
  // Still optimistic on the way in — the click has to feel instant — but no longer
  // optimistic about the ANSWER.
  const persist = (next: ScheduledMission[]) => {
    const ticket = (seq.current += 1);
    const current = () => ticket === seq.current;
    setMissions(next);
    setSave({ status: 'ok', reason: '' });
    window.cth.saveMissions(next).then(
      (reply) => {
        if (!current()) return;
        if (reply?.ok) { confirmed.current = reply.missions ?? next; return; }
        // A refusal that came back as a VALUE carries the stored list with it, so the
        // switch goes back to the state that is actually armed. Uncomfortable to look
        // at, and honest: the alternative is OFF over a mission that fires.
        if (Array.isArray(reply?.missions)) { confirmed.current = reply.missions; setMissions(reply.missions); }
        setSave({ status: 'failed', reason: reply?.error ?? '' });
      },
      () => {
        // Ryan M2: the bridge itself is gone, so there is no reply to take the stored
        // list from — and leaving the optimistic OFF on screen is the very fail-open
        // this card exists to close. Go and ASK what is stored.
        window.cth.listMissions().then(
          (truth) => {
            if (!current()) return;
            confirmed.current = truth;
            setMissions(truth);
            setSave({ status: 'failed', reason: '' });
          },
          () => {
            if (!current()) return;
            // Cannot write and cannot read. Fall back to the last thing main confirmed,
            // and say plainly that this is no longer known rather than dressing the
            // request up as the answer.
            if (confirmed.current) setMissions(confirmed.current);
            setSave({ status: 'unknown', reason: '' });
          }
        );
      }
    );
  };
  const patch = (id: string, fields: Partial<ScheduledMission>) =>
    persist(missions.map((m) => (m.id === id ? { ...m, ...fields } : m)));
  // The backend merge in missions:save keeps only what the renderer sends back,
  // so deleting is "save the list without it".
  const remove = (id: string) => persist(missions.filter((m) => m.id !== id));

  return { missions, persist, patch, remove, save };
}

/** A mission's target as a name ("→ who"). */
export function useTargetName() {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  return (to: string) =>
    to === 'broadcast' ? t('schedulesSection.everyone')
      : to === 'god' ? (agents.find((a) => a.isGod)?.name ?? t('common.orchestrator'))
        : agents.find((a) => a.id === to)?.name ?? to;
}

export function SchedulesSection({ onSummary }: { onSummary?: (s: string) => void }) {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  const { missions, persist, patch, remove, save } = useMissions();
  const targetName = useTargetName();

  useEffect(() => {
    const on = missions.filter((m) => m.enabled).length;
    onSummary?.(missions.length === 0 ? t('schedulesSection.summaryNone') : t('schedulesSection.summary', { on, total: missions.length }));
  }, [missions, onSummary, t]);

  return (
    <>
      {/* t-774 (3): a schedule that could not be saved is still RUNNING the old one, and
          the rows above have just snapped back to it. Returned and rendered nowhere is
          how a warning gets lost (t-771 M3), so both surfaces draw this one. */}
      {save.status !== 'ok' && (
        <div data-missions-save-note>
          <Callout tone="warn">
            {save.status === 'unknown' ? t('schedulesSection.saveUnknown') : t('schedulesSection.saveFailed')}
            {save.reason ? ' ' + save.reason : ''}
          </Callout>
        </div>
      )}
      {missions.length === 0 && <Muted>{t('schedulesSection.nothingScheduled')}</Muted>}
      {missions.map((m) => (
        <MissionRow
          key={m.id}
          mission={m}
          targetName={targetName}
          agents={agents}
          onPatch={(fields) => patch(m.id, fields)}
          onDelete={() => remove(m.id)}
        />
      ))}

      <AddScheduleForm missions={missions} persist={persist} />
    </>
  );
}

/** "add a schedule" and its form, moved out of SchedulesSection as they were
 *  (t-546) for the Pro Automations screen to reuse. */
export function AddScheduleForm({ missions, persist, startAdding = false, onDone }: {
  missions: ScheduledMission[];
  persist: (next: ScheduledMission[]) => void;
  /** t-546 stage 4: the Pro "New automation → Scheduled" opens the form straight
   *  away, and hears when it was added or cancelled. Office never passes either. */
  startAdding?: boolean;
  onDone?: () => void;
}) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const agents = useStore((s) => s.agents);
  const [adding, setAdding] = useState(startAdding);
  const [mLabel, setMLabel] = useState('');
  const [mInterval, setMInterval] = useState<number>(DEFAULT_INTERVAL_MS);
  // null ⇒ the interval above is what runs. Non-null ⇒ days and a time do.
  const [mWeekly, setMWeekly] = useState<WeeklyDraft | null>(null);
  const [mTo, setMTo] = useState<string>('god');
  const [mBody, setMBody] = useState('');

  const add = () => {
    if (!mLabel.trim() || !mBody.trim() || !whenIsUsable) return;
    persist([...missions, {
      id: `m_${Date.now().toString(36)}`,
      label: mLabel.trim(),
      // The interval rides along even in weekly mode, so flipping back to
      // "every…" later restores the cadence rather than a default.
      intervalMs: mInterval,
      ...(mWeekly ? { weekly: mWeekly } : {}),
      to: mTo,
      body: mBody.trim(),
      enabled: true
    }]);
    setMLabel(''); setMBody(''); setMWeekly(null); setAdding(false);
    onDone?.();
  };
  /** A weekly draft with no days picked would never fire, so it cannot be saved. */
  const whenIsUsable = !mWeekly || weeklyIsUsable(mWeekly);

  return (
    <>
      {!adding && (
        <div style={{ marginTop: 8 }}>
          <PixelButton variant="secondary" size="sm" onClick={() => setAdding(true)}>{t('schedulesSection.addSchedule')}</PixelButton>
        </div>
      )}
      {adding && (
        <SubCard>
          <div style={{ fontFamily: 'var(--cth-font-display)', fontSize: 8, color: 'var(--cth-ink-500)' }}>{t('schedulesSection.newSchedule')}</div>
          <Field label={t('schedulesSection.label')}>
            <input
              value={mLabel}
              onChange={(e) => setMLabel(e.target.value)}
              placeholder={t('schedulesSection.labelPlaceholder')}
              style={inputStyle}
            />
          </Field>
          <Field label={t('schedulesSection.goesTo')}>
            <Select value={mTo} onChange={setMTo} style={{ width: '100%' }}>
              <option value="broadcast">{t('schedulesSection.everyone')}</option>
              <option value="god">{agents.find((a) => a.isGod)?.name ?? t('common.orchestrator')}</option>
              {agents.filter((a) => !a.isGod).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
          <Field label={t('schedulesSection.when')}>
            <SchedulePicker
              intervalMs={mInterval}
              weekly={mWeekly}
              onInterval={setMInterval}
              onWeekly={setMWeekly}
            />
          </Field>
          <Field label={t('schedulesSection.prompt')}>
            <textarea
              dir={rtl ? 'auto' : undefined}
              value={mBody}
              onChange={(e) => setMBody(e.target.value)}
              rows={3}
              placeholder={t('schedulesSection.promptPlaceholder')}
              style={textareaStyle}
            />
          </Field>
          <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
            <PixelButton variant="primary" size="sm" onClick={add} disabled={!mLabel.trim() || !mBody.trim() || !whenIsUsable}>
              {t('common.add')}
            </PixelButton>
            <PixelButton variant="ghost" size="sm" onClick={() => { setAdding(false); setMLabel(''); setMBody(''); setMWeekly(null); onDone?.(); }}>
              {t('common.cancel')}
            </PixelButton>
          </div>
        </SubCard>
      )}
    </>
  );
}

/* ─────────────────────────────── one mission ─────────────────────────────── */

interface RosterAgent { id: string; name: string; isGod?: boolean }

export function MissionRow({ mission, targetName, agents, onPatch, onDelete }: {
  mission: ScheduledMission;
  targetName: (to: string) => string;
  agents: RosterAgent[];
  onPatch: (fields: Partial<ScheduledMission>) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <SubCard>
      <MissionRowHeader mission={mission} targetName={targetName} open={open} onToggleOpen={() => setOpen((o) => !o)} onPatch={onPatch} />

      {/* The prompt is the mission. Closed, you get the first line of it; open,
          you get the whole thing in an editor. It used to be invisible. */}
      {!open && (
        <div style={{
          marginTop: 6, padding: '4px 6px',
          background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
          fontFamily: 'var(--cth-font-mono)', fontSize: 11, lineHeight: '15px',
          color: 'var(--cth-ink-700)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
        }}>{mission.body.trim() || t('schedulesSection.noPrompt')}</div>
      )}

      {open && <MissionEditor mission={mission} agents={agents} onPatch={onPatch} onDelete={onDelete} />}
    </SubCard>
  );
}

/** A mission's header line: its cadence chip and label, "→ who · fired … · next …",
 *  and its on/off. t-546: shared with the Pro Automations list. */
export function MissionRowHeader({ mission, targetName, open, onToggleOpen, onPatch }: {
  mission: ScheduledMission;
  targetName: (to: string) => string;
  open: boolean;
  onToggleOpen: () => void;
  onPatch: (fields: Partial<ScheduledMission>) => void;
}) {
  const { t } = useTranslation();
  const heartbeat = mission.kind === 'heartbeat';
  const storedWeekly = weeklyDraft(mission.weekly);

  const fired = mission.lastFiredAt
    ? t('schedulesSection.fired', { time: relTime(Date.now() - mission.lastFiredAt, t) })
    : t('schedulesSection.notFired');
  // A weekly mission's next run comes from the calendar, not from lastFiredAt +
  // interval — and unlike the interval case it is knowable before the first run,
  // so a schedule that has never fired can still say when it will.
  const nextAt = storedWeekly
    ? nextWeeklyFireMs(storedWeekly, Date.now())
    : mission.lastFiredAt ? mission.lastFiredAt + mission.intervalMs : null;
  const next = mission.enabled && nextAt !== null
    ? ` · ${t('schedulesSection.next', { time: relTime(Date.now() - nextAt, t) })}`
    : '';

  return (
    <SubHeader
      open={open}
      onToggle={onToggleOpen}
      title={
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <Chip tone={mission.enabled ? 'on' : 'off'}>
            {heartbeat ? t('schedulesSection.beat') : storedWeekly ? formatWeekly(storedWeekly, (k, v) => t(k, v)) : fmtInterval(mission.intervalMs)}
          </Chip>
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {mission.id === 'heartbeat' && mission.label === 'Floor heartbeat' ? t('schedulesSection.heartbeatLabel')
              : mission.id === 'ops-standup' && mission.label === 'Hourly ops standup' ? t('schedulesSection.opsStandupLabel') : mission.label}
          </span>
        </span>
      }
      sub={<>{`→ ${targetName(mission.to)}`} · {fired}{next}</>}
      right={<Toggle on={mission.enabled} onClick={() => onPatch({ enabled: !mission.enabled })} />}
    />
  );
}

/** A mission's editor: label, target, when, prompt, save, delete. Its draft is seeded
 *  from the mission when it mounts (the row mounts it on open; the Pro detail panel
 *  keys it by id), never on every render, or the scheduler stamping `lastFiredAt`
 *  mid-edit would wipe what you are typing. t-546: moved out of MissionRow as it was;
 *  the Pro detail panel adds the `autoCompact` checkbox (showAutoCompact). */
export function MissionEditor({ mission, agents, onPatch, onDelete, showAutoCompact = false }: {
  mission: ScheduledMission;
  agents: RosterAgent[];
  onPatch: (fields: Partial<ScheduledMission>) => void;
  onDelete: () => void;
  showAutoCompact?: boolean;
}) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const [label, setLabel] = useState(mission.label);
  const [to, setTo] = useState(mission.to);
  const [intervalMs, setIntervalMs] = useState(mission.intervalMs);
  const [weekly, setWeekly] = useState<WeeklyDraft | null>(weeklyDraft(mission.weekly));
  const [body, setBody] = useState(mission.body);
  const [saved, setSaved] = useState(false);

  const heartbeat = mission.kind === 'heartbeat';
  const storedWeekly = weeklyDraft(mission.weekly);
  // Compare the CANONICAL form, not the raw object: [1,3] and [3,1] mean the
  // same schedule, and a row that reads as dirty after a no-op click is noise.
  const weeklyKey = (w: WeeklyDraft | null) => (w ? `${[...w.days].sort((a, b) => a - b).join(',')}@${w.minute}` : '');
  const dirty = label !== mission.label || to !== mission.to
    || intervalMs !== mission.intervalMs || body !== mission.body
    || weeklyKey(weekly) !== weeklyKey(storedWeekly);
  const whenIsUsable = !weekly || weeklyIsUsable(weekly);

  const save = () => {
    const trimmed = label.trim();
    if (!trimmed) return;
    // Fold the trim back into the draft too, or the row would read as still
    // dirty against a label that was only ever going to be stored trimmed.
    setLabel(trimmed);
    // `weekly: undefined` is the switch back to interval mode. It has to be sent
    // explicitly — the backend merges by id and spreads, so simply omitting the
    // key would leave the old schedule in place and the row would snap back.
    onPatch({ label: trimmed, to, intervalMs, body, weekly: weekly ?? undefined });
    setSaved(true);
    setTimeout(() => setSaved(false), 1300);
  };

  return (
    <div style={{ marginTop: 4 }}>
      <Field label={t('schedulesSection.label')}>
        <input value={label} onChange={(e) => setLabel(e.target.value)} style={inputStyle} />
      </Field>
      <Field label={t('schedulesSection.goesTo')}>
        <Select value={to} onChange={setTo} style={{ width: '100%' }}>
          <option value="broadcast">{t('schedulesSection.everyone')}</option>
          <option value="god">{agents.find((a) => a.isGod)?.name ?? t('common.orchestrator')}</option>
          {agents.filter((a) => !a.isGod).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </Select>
      </Field>
      <Field label={t('schedulesSection.when')}>
        {/* The heartbeat has no calendar: it is a cadence that adapts to how
            busy the floor is, so pinning it to Tuesdays would be a lie. */}
        {heartbeat
          ? <SchedulePicker intervalMs={intervalMs} weekly={null} onInterval={setIntervalMs} onWeekly={() => { /* interval only */ }} />
          : <SchedulePicker intervalMs={intervalMs} weekly={weekly} onInterval={setIntervalMs} onWeekly={setWeekly} />}
        {heartbeat && <Hint>{t('schedulesSection.beatCeiling')}</Hint>}
      </Field>
      <Field label={t('schedulesSection.prompt')}>
        <textarea
          dir={rtl ? 'auto' : undefined}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={4}
          placeholder={t('schedulesSection.promptPlaceholder')}
          style={textareaStyle}
        />
      </Field>
      {/* t-546 stage 2 (the 0.5.2 frame's "Compact full terminals when this fires"):
          the mission's EXISTING autoCompact field, which no UI exposed. Pro's detail
          panel only; it writes on the spot, like the on/off. */}
      {showAutoCompact && (
        <label data-autocompact style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, fontSize: 12, color: 'var(--cth-ink-700)', cursor: 'pointer' }}>
          <input type="checkbox" checked={!!mission.autoCompact} onChange={(e) => onPatch({ autoCompact: e.target.checked })} />
          {t('schedulesSection.autoCompact')}
        </label>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
        <PixelButton variant="primary" size="sm" onClick={save} disabled={!dirty || !label.trim() || !whenIsUsable}>
          {saved && !dirty ? t('schedulesSection.saved') : t('common.save')}
        </PixelButton>
        <span style={{ flex: 1 }} />
        <MiniButton tone="danger" onClick={onDelete}>{t('common.delete')}</MiniButton>
      </div>
    </div>
  );
}

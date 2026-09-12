import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from './PixelButton';
import { whenVisible } from '@/hooks/whenVisible';
import type { Agent } from '@/store/store';

/** t-524 banner: shown in an agent's header ONLY while the agent looks stuck by a
 *  measurable sign (main's stuckSignals: halted and silent, its folder gone, an old
 *  closing-time order still pending). It names the reasons and opens the Recover
 *  modal. Otherwise it renders nothing. */
export const STUCK_POLL_MS = 5000;

export function StuckBanner({ agent, onRecover }: { agent: Agent; onRecover: () => void }) {
  const { t } = useTranslation();
  const [signals, setSignals] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    const load = async (): Promise<void> => {
      // Only the id: main reads the agent's REGISTERED folder (no renderer path is probed).
      const s = await window.cth.agentStuckSignals(agent.id).catch(() => [] as string[]);
      if (live) setSignals(s);
    };
    void load();
    const timer = setInterval(whenVisible(load), STUCK_POLL_MS);
    return () => { live = false; clearInterval(timer); };
  }, [agent.id, agent.cwd]);
  if (!signals.length) return null;
  const reasons = signals.map((s) => t(`stuckBanner.${s}`));
  return (
    <PixelButton
      variant="destructive"
      size="sm"
      onClick={onRecover}
      title={`${t('stuckBanner.tip', { name: agent.name })}\n• ${reasons.join('\n• ')}`}
    >
      {t('stuckBanner.label', { reason: reasons[0] })}
      {reasons.length > 1 ? ` ${t('stuckBanner.more', { count: reasons.length - 1 })}` : ''}
    </PixelButton>
  );
}

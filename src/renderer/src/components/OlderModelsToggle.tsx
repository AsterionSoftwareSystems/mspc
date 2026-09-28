import { useTranslation } from 'react-i18next';

/**
 * t-937: the "Show older" chip at the end of a model picker. The human's rule was "don't remove the
 * old ones — put them under a see-older button", so this only folds: the catalog still offers every
 * model, and `visibleModels` keeps a selected older model visible while folded.
 *
 * Renders nothing when there is nothing to fold (a picker with no older models gets no button).
 */
export function OlderModelsToggle({ open, hidden, hasOlder, onToggle }: {
  open: boolean;
  /** How many older models the fold is keeping back right now. */
  hidden: number;
  /** Whether this list has any older model at all. */
  hasOlder: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  if (!hasOlder || (!open && hidden === 0)) return null;
  return (
    <button
      type="button"
      data-older-models-toggle={open ? 'open' : 'closed'}
      aria-expanded={open}
      onClick={onToggle}
      className="cth-hoverable"
      style={{
        padding: '3px 8px 1px', border: 'none', cursor: 'pointer', background: 'transparent',
        boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
        fontFamily: 'var(--cth-font-ui)', fontSize: 12, color: 'var(--cth-ink-500)'
      }}
    >
      {open ? t('addAgent.showFewerModels') : t('addAgent.showOlderModels', { count: hidden })}
    </button>
  );
}

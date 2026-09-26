import { useTranslation } from 'react-i18next';
import { Icon } from './Icon';
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  getTerminalFontSize,
  setTerminalFontSize,
  useTerminalFontSize
} from './terminalFontSize';

const ZOOM_BTN_STYLE: React.CSSProperties = {
  width: 18, height: 18, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  fontFamily: 'var(--cth-font-ui)', fontSize: 12, lineHeight: '16px', border: 'none',
  background: 'transparent', color: 'var(--cth-ink-900)', cursor: 'pointer'
};

/** t-876/W1: extracted out of CommandCenterPanel (t-644/t-697) so the worker
 *  fullscreen Header can mount the exact same zoom -/12px/+ control instead of
 *  duplicating it — one source of truth for the terminal font size, wherever
 *  it's shown. `onExitFullscreen` is optional: CommandCenterPanel's own docked
 *  render never exits fullscreen from here, so the 4th button only appears when
 *  a caller actually passes one. */
export function TerminalZoomControl({ onExitFullscreen }: { onExitFullscreen?: () => void }) {
  const { t } = useTranslation();
  const fontSize = useTerminalFontSize();
  const step = (delta: number): void => { setTerminalFontSize(getTerminalFontSize() + delta); };
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
      <button
        onClick={() => step(-1)}
        disabled={fontSize <= MIN_TERMINAL_FONT_SIZE}
        title={t('terminal.zoomOut')}
        className="cth-hoverable"
        style={ZOOM_BTN_STYLE}
      >−</button>
      <button
        onClick={() => setTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE)}
        title={t('terminal.zoomReset')}
        className="cth-hoverable"
        style={{ ...ZOOM_BTN_STYLE, width: 'auto', padding: '0 4px', minWidth: 28 }}
      >{fontSize}px</button>
      <button
        onClick={() => step(1)}
        disabled={fontSize >= MAX_TERMINAL_FONT_SIZE}
        title={t('terminal.zoomIn')}
        className="cth-hoverable"
        style={ZOOM_BTN_STYLE}
      >+</button>
      {onExitFullscreen && (
        <button
          onClick={onExitFullscreen}
          title={t('fullscreenTerminal.exitFullscreen')}
          aria-label={t('fullscreenTerminal.exitFullscreen')}
          className="cth-hoverable"
          style={{ ...ZOOM_BTN_STYLE, width: 22, height: 22, marginLeft: 4 }}
        >
          <Icon name="minimize" />
        </button>
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CSSProperties } from 'react';
import '@xterm/xterm/css/xterm.css';
import { Icon } from './Icon';
import { acquireTerminal, attachTerminal, detachTerminal, reflowTerminal } from './terminalPool';
import { schedulePtyRedraw, cancelPtyRedraw } from './terminalRecovery';
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  getTerminalFontSize,
  setTerminalFontSize,
  useTerminalFontSize
} from './terminalFontSize';
import { useAppTheme } from '@/design/theme';
import { useAppSkin } from '@/design/skin';

// Zoom lives in ./terminalFontSize so anything outside the terminal (the message
// composer) can scale with it too; these aliases keep the call sites below short.
const DEFAULT_FONT_SIZE = DEFAULT_TERMINAL_FONT_SIZE;
const MIN_FONT_SIZE = MIN_TERMINAL_FONT_SIZE;
const MAX_FONT_SIZE = MAX_TERMINAL_FONT_SIZE;

// v0.3.4: the terminal follows the APP-WIDE theme (design/theme.ts, toggled in
// the title bar) instead of keeping its own light/dark switch — one theme for
// chrome, terminal, and (via config.terminalTheme) each agent's TUI palette.
type PtyTheme = 'light' | 'dark';

const zoomBtnStyle: CSSProperties = {
  width: 18,
  height: 18,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontFamily: 'var(--cth-font-ui)',
  fontSize: 12,
  lineHeight: 1,
  color: 'var(--cth-ink-700)',
  background: 'var(--cth-paper-100)',
  border: '1px solid var(--cth-ink-300)',
  cursor: 'pointer',
  padding: 0
};

// Light theme — cream paper. The ANSI "white" / "yellow" / bright slots are
// remapped to readable dark inks: programs that print white or pale-yellow text
// (expecting a dark terminal) were previously invisible on the cream background.
// A single ANSI slot has to serve both roles — coloured *foreground* on cream and
// a coloured *background* under the dark default ink — which no fixed luminance
// can satisfy at once. The terminal's `minimumContrastRatio` (see terminalPool.ts)
// dynamically adjusts the per-cell foreground to keep both roles legible; these
// values are tuned so the colours stay recognisable and read well natively. The
// green/yellow are kept deep enough to read as text on cream (the brighter
// variants are the lighter shades, per terminal convention).
const lightTheme = {
  background: '#FCFAF0',
  foreground: '#1A1320',
  cursor: '#D96A62',
  cursorAccent: '#FCFAF0',
  selectionBackground: '#FFEC99',
  selectionForeground: '#1A1320',
  black:        '#1A1320',
  red:          '#D1453B',
  green:        '#20904B',    // deep green → readable as text on cream
  yellow:       '#9C6B00',    // deep amber → readable as text on cream
  blue:         '#2B6CB0',
  magenta:      '#8A5CF0',
  cyan:         '#1F9C94',
  white:        '#3A2F44',   // default "white" text → dark, so it's visible
  brightBlack:  '#6B5878',
  brightRed:    '#E0584E',
  brightGreen:  '#2E9E54',
  brightYellow: '#B8860B',
  brightBlue:   '#3B7DC4',
  brightMagenta:'#9B72F2',
  brightCyan:   '#2BA89F',
  brightWhite:  '#1A1320'
};

// Dark theme — mirrors the app's dark surface ramp (tokens.css
// data-cth-theme='dark'). xterm takes literal colours and cannot read CSS
// custom properties, so these values are RE-STATED rather than referenced, and
// drift the moment the tokens move: this set was still on the pre-readability
// ramp (background #1D1C21, the old paper-100) after tokens.css dropped to
// a softer ground, which would have left every terminal sitting a visible step
// apart from the panel holding it. Muted-professional ANSI: recognizable hues, no
// fluorescing on the dark ground; brights are one legible step up, not pastels.
const darkTheme = {
  background: '#1A1A1F',        // = --cth-paper-100
  foreground: '#DEDBD6',        // = --cth-ink-900
  cursor: '#E08C82',
  cursorAccent: '#1A1A1F',
  selectionBackground: '#37363F',
  selectionForeground: '#DEDBD6',
  black:        '#222229',
  red:          '#E08C82',
  green:        '#74C096',
  yellow:       '#CFAA57',
  blue:         '#6FB3C4',
  magenta:      '#A896E3',
  cyan:         '#6FB3C4',
  white:        '#DEDBD6',
  brightBlack:  '#96919F',
  brightRed:    '#EBA39C',
  brightGreen:  '#96CDA9',
  brightYellow: '#E5C87E',
  brightBlue:   '#8FC5D1',
  brightMagenta:'#C0B3EB',
  brightCyan:   '#8FC5D1',
  brightWhite:  '#EFEDE9'
};

const THEMES: Record<PtyTheme, typeof lightTheme> = { light: lightTheme, dark: darkTheme };

export interface PtyTerminalViewProps {
  ptyId: string;
  /** Forwarded to the renderer-side onData hook so the parent can also tap
   *  the stream for regex parsing (avatar state inference). */
  onStreamData?: (chunk: string) => void;
  /** Fires with the trimmed text whenever the user submits a line (Enter). */
  onUserPrompt?: (text: string) => void;
  /** When provided, render an expand/minimize button in the header. */
  onToggleFullscreen?: () => void;
  fullscreen?: boolean;
  /** Edge-to-edge mode for the sidebar tab: no outer chrome/border. */
  embedded?: boolean;
  /** t-541 (Pro, Nicolás's markup #2, G3): draw the live·pty toolbar at the
   *  terminal's FOOT, just above the composer, instead of at its head. */
  toolbarAtFoot?: boolean;
  /** t-697 (Nicolás): the caller draws this terminal's − {px} + AND its exit-fullscreen on a header
   *  row of its own, so this toolbar must not render at all. Rendering both would put two live zoom
   *  controls for one pty on one screen — the exact failure angela's t-644 R1 caught. Only
   *  CommandCenterPanel passes it, and only as the Pro fullscreen overlay. */
  hideToolbar?: boolean;
  /** t-876/G2 (worker fullscreen only — Jim's t875 "Zona 3"): a NON-embedded root normally
   *  pads 8 on every side. `embedded` doesn't distinguish this call from CommandCenterPanel's
   *  own (god-only) fullscreen mount, which already got its side gutter trimmed a different way
   *  (its OWN wrapper, not this root) and whose alignment with its composer this prop must not
   *  disturb — so this is a SEPARATE flag, not a repurposing of `embedded`. Only the worker's
   *  own FullscreenTerminal call passes it. */
  compactPadding?: boolean;
}

export function PtyTerminalView({ ptyId, onStreamData, onUserPrompt, onToggleFullscreen, fullscreen, embedded, toolbarAtFoot, hideToolbar, compactPadding }: PtyTerminalViewProps) {
  const { t } = useTranslation();
  // t-557 S2 (Pro): drop the live·pty label from the foot toolbar (its live/dead
  // state moves onto AgentDetailPanel's header pill). The zoom control stays, so
  // the Pro strip becomes a thin zoom-only bar. Office/Chill are unchanged.
  const pro = useAppSkin() === 'professional';
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onStreamDataRef = useRef(onStreamData);
  onStreamDataRef.current = onStreamData;
  const onUserPromptRef = useRef(onUserPrompt);
  onUserPromptRef.current = onUserPrompt;
  const fontSize = useTerminalFontSize();
  const fontSizeRef = useRef(fontSize);
  const ptyTheme: PtyTheme = useAppTheme();
  const ptyThemeRef = useRef(ptyTheme);
  ptyThemeRef.current = ptyTheme;

  // Attach this view to the pty's persistent terminal. The terminal and its
  // buffer live in the pool across mounts, so re-parenting its host element
  // here shows the already-rendered content immediately — no blank pane while
  // switching agents or toggling fullscreen.
  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;
    const entry = acquireTerminal(ptyId, THEMES[ptyThemeRef.current], fontSizeRef.current);
    entry.term.options.theme = THEMES[ptyThemeRef.current];
    entry.term.options.fontSize = fontSizeRef.current;
    attachTerminal(entry, container);
    entry.onData = (chunk) => onStreamDataRef.current?.(chunk);
    entry.onPrompt = (text) => onUserPromptRef.current?.(text);

    // Snap to bottom immediately on re-attach before fit settles
    try { entry.term.scrollToBottom(); } catch { /* not yet open */ }

    // `scrollToEnd` is true only for the initial attach (switching agents /
    // toggling fullscreen) so we land on the most recent output. Re-parenting
    // the pooled terminal resets its viewport to the top otherwise. Later
    // resize-driven fits pass false so they don't yank a user who has scrolled
    // up to read history back down to the bottom.
    // Tracks the first fit that actually ran against a real (non-zero) host, so
    // the ResizeObserver below can snap to the bottom on the FIRST effective fit
    // even when the initial rAF/timeout fits no-op (terminal mounted under an
    // inactive tab whose host has no size yet).
    let initialFitDone = false;
    const tryFit = (scrollToEnd = false) => {
      // Never fit while the host has no real size. Fitting a 0×0 host makes
      // xterm propose a tiny grid and resize the pty to it, so the boot banner
      // renders oversized/clipped and only "fixes" on a later manual resize.
      // Wait for real dimensions — the ResizeObserver drives the first fit.
      if (!container.clientWidth || !container.clientHeight) return;
      try {
        const before = { cols: entry.term.cols, rows: entry.term.rows };
        entry.fit.fit();
        // Only poke the pty when the grid ACTUALLY changed: every resize makes
        // the Claude TUI repaint its whole screen, and each repaint pushes the
        // previous frame into scrollback — the attach-time refit cascade (rAF,
        // 60ms, 240ms, font-load) used to stack the boot banner three times
        // before the user ever typed anything.
        if (entry.term.cols !== before.cols || entry.term.rows !== before.rows) {
          window.cth.resizePty(ptyId, entry.term.cols, entry.term.rows);
          // t-876/O1: the TUI repaints for the new grid only once it processes
          // that resize's SIGWINCH — nudge it again shortly after in case it was
          // still busy with the old frame (see schedulePtyRedraw's own doc).
          schedulePtyRedraw(entry.recovery, () => window.cth.redrawPty(ptyId));
        }
        entry.term.refresh(0, Math.max(0, entry.term.rows - 1));
        initialFitDone = true;
      } catch { /* host may not be sized yet */ }
      if (scrollToEnd) {
        try {
          // Re-parenting the pooled terminal resets the DOM viewport's
          // scrollTop to 0 while xterm's internal scroll state stays at the
          // bottom — the screen still LOOKS right, but the user's first wheel
          // reads the stale scrollTop≈0 and yanks the view to the top of
          // history. A bare scrollToBottom() can't repair this (the buffer is
          // already at the bottom internally → no state change → no viewport
          // re-sync). Writing the DOM scrollTop from out here is no good
          // either: it races with xterm's ignore-next-scroll-event flag
          // (scroll events coalesce), which can leave the scrollbar pinned at
          // max while the buffer sits ABOVE the bottom — then wheeling down is
          // dead (scrollTop can't exceed max → no event → no re-sync).
          // Instead force a REAL position change through xterm's own state
          // machine: one line up, then back to the bottom. Its Viewport then
          // re-syncs the DOM scrollTop itself, atomically with its flag.
          entry.term.scrollLines(-1);
          entry.term.scrollToBottom();
        } catch { /* noop */ }
      }
    };
    // Fit once layout has settled and again once the web font has loaded —
    // these are the initial-attach fits, so snap to the bottom. They no-op
    // until the host has a real size, so a terminal mounted under an inactive
    // tab simply waits for the ResizeObserver below to fire the first fit.
    requestAnimationFrame(() => requestAnimationFrame(() => tryFit(true)));
    const retries = [setTimeout(() => tryFit(true), 60), setTimeout(() => tryFit(true), 240)];
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready
        .then(() => {
          // xterm measures the character cell ONCE at open(); if VT323 hadn't
          // loaded yet, that cached cell is the fallback font's size, so every
          // fit() proposes the wrong column count and the WebGL glyph atlas is
          // rastered at the wrong metrics — the banner renders oversized until a
          // manual resize. Re-applying the font + clearing the texture atlas
          // forces a re-measure / re-raster with the real font, then we refit.
          try {
            const fam = entry.term.options.fontFamily;
            entry.term.options.fontFamily = fam;
            entry.term.options.fontSize = fontSizeRef.current;
            entry.term.clearTextureAtlas?.();
          } catch { /* noop */ }
          tryFit(true);
        })
        .catch(() => { /* noop */ });
    }

    // The ResizeObserver is the authoritative trigger: it fires when the host
    // first gets a real size (e.g. its tab becomes visible) and on every later
    // resize. Snap to the bottom on the first effective fit, then never again
    // (so a user who scrolled up to read history isn't yanked back down).
    const ro = new ResizeObserver(() => tryFit(!initialFitDone));
    ro.observe(container);
    const onWinResize = () => tryFit(false);
    window.addEventListener('resize', onWinResize);

    // Self-heal after a display wake. Closing the laptop lid sleeps the GPU,
    // which loses the WebGL context and leaves xterm's cached cell-height (and
    // the viewport scroll-area derived from it) stale — the full buffer is still
    // there but only part is scrollable until a re-measure (the user otherwise
    // has to zoom to force a fit). The ResizeObserver/resize listeners DON'T fire
    // on lid-open because the window's pixel size is unchanged, so we re-fit
    // explicitly when the page becomes visible / regains focus. reflowTerminal
    // re-measures + refits WITHOUT scrolling, so a user reading history isn't
    // yanked to the bottom. rAF lets the waking layout settle first; if the host
    // is still unsized the reflow no-ops and the next focus/visibility catches it.
    const onWake = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      requestAnimationFrame(() => reflowTerminal(ptyId));
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);

    return () => {
      retries.forEach(clearTimeout);
      ro.disconnect();
      window.removeEventListener('resize', onWinResize);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
      // Detach (but DON'T dispose) the terminal — it keeps running in the pool.
      // detachTerminal also releases the WebGL lease, so a terminal nobody is
      // looking at stops holding a GPU context that an on-screen one needs.
      entry.onData = undefined;
      entry.onPrompt = undefined;
      cancelPtyRedraw(entry.recovery); // t-876/O1: never fire a poke for a detached view
      detachTerminal(entry, container);
    };
  }, [ptyId]);

  // Apply app-theme changes to the pooled terminal (persistence lives in
  // design/theme.ts — the title-bar toggle owns it).
  useEffect(() => {
    acquireTerminal(ptyId, THEMES[ptyTheme], fontSizeRef.current).term.options.theme = THEMES[ptyTheme];
  }, [ptyTheme, ptyId]);

  // Apply font-size (zoom) changes to the pooled terminal and re-fit cols/rows.
  useEffect(() => {
    fontSizeRef.current = fontSize;
    const entry = acquireTerminal(ptyId, THEMES[ptyThemeRef.current], fontSize);
    entry.term.options.fontSize = fontSize;
    try {
      entry.fit.fit();
      window.cth.resizePty(ptyId, entry.term.cols, entry.term.rows);
    } catch { /* host may not be sized yet */ }
  }, [fontSize, ptyId]);

  // Drag-and-drop a file (image, etc.) onto the terminal → inject its absolute
  // path into the pty, exactly like a native terminal's drag-drop. Claude Code
  // detects an image path in the prompt and attaches it. Without this, Electron
  // would treat the drop as navigation and load the file:// URL over the app.
  const onDragOver = (e: React.DragEvent) => {
    // Must preventDefault on dragover too — otherwise `drop` never fires and the
    // window navigates to the dropped file. Only claim it when files are present
    // so text/selection drags fall through to xterm's own handling.
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };
  const onDrop = (e: React.DragEvent) => {
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return; // not a file drop — let xterm handle it
    e.preventDefault();
    const paths = files
      .map((f) => window.cth.pathForFile(f))
      .filter(Boolean)
      // SECURITY: a dropped filename is attacker-controllable; inject it as an
      // INERT single shell token in the NATIVE backslash-escaped style (what macOS
      // Terminal/iTerm emit on drag-drop, and the format Claude Code recognizes to
      // attach a dropped file). (1) Strip ALL control chars first - newline/CR
      // would be delivered as Enter by writePty and AUTO-SUBMIT the line; ESC would
      // inject raw terminal escape sequences. (2) Backslash-escape the backslash
      // itself and every shell metacharacter that could act on Enter (space $ ` " '
      // ; | & < > ( ) { } [ ] * ? ! ~ #) so the path stays one literal token.
      // (String.fromCharCode keeps backslashes/control chars out of this source.)
      .map((p) => {
        const BS = String.fromCharCode(92);
        const CTRL = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(31) + String.fromCharCode(127) + ']', 'g');
        // Backslash is FIRST in the set so escaping each ORIGINAL char exactly once
        // turns a literal backslash into a pair (never forming a new escape).
        const SPECIAL = new Set(
          (BS + ' $' + String.fromCharCode(96) + String.fromCharCode(34) + String.fromCharCode(39) + ';|&<>(){}[]*?!~#')
            .split('').map((c) => c.charCodeAt(0))
        );
        return p.replace(CTRL, '').split('')
          .map((ch) => (SPECIAL.has(ch.charCodeAt(0)) ? BS + ch : ch)).join('');
      });
    if (paths.length === 0) return;
    // Trailing space separates consecutive drops and lets the user keep typing.
    void window.cth.writePty(ptyId, paths.join(' ') + ' ');
  };

  const zoom = (delta: number) => setTerminalFontSize(getTerminalFontSize() + delta);
  const resetZoom = () => setTerminalFontSize(DEFAULT_FONT_SIZE);

  // Keyboard zoom: Cmd/Ctrl + '=' / '-' / '0'
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === '=' || e.key === '+') { e.preventDefault(); zoom(1); }
      else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoom(-1); }
      else if (e.key === '0') { e.preventDefault(); resetZoom(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // t-541: one toolbar, drawn at the head (Office, and every caller that doesn't ask) or at the foot (Pro).
  // t-557 S1/S2: the docked WORKER terminal (AgentDetailPanel — embedded, Pro,
  // not fullscreen, and NOT asking for a foot toolbar) hides its toolbar entirely.
  // The live·pty strip is gone (S2) and the zoom control moves into the composer's
  // control row (MessageQueueComposer, `zoomInline`), so the terminal runs FLUSH
  // into the composer with nothing between them.
  // t-644: the `!toolbarAtFoot` guard that used to sit here is GONE, so EVERY docked Pro terminal
  // hides this toolbar now, the god command-center included - its − {px} + moved onto that page's
  // own header row, and under Pro this bar had nothing else left to show (the live·pty strip is
  // Office/Chill only), so the page lost the row rather than keeping an empty one. Pro FULLSCREEN
  // (not embedded) and Office (not pro) still render this toolbar and keep the zoom here - so zoom
  // stays reachable in every context and no duplicate ever renders.
  // t-697 (Nicolás): the god's Pro FULLSCREEN command center now does what t-644 did for the docked one —
  // its − {px} + and its exit-fullscreen ride that page's header row, so it asks for `hideToolbar` and this
  // bar is gone there too. A WORKER in Pro fullscreen does not ask, and Office never does: both keep
  // this toolbar exactly as before.
  const toolbar = (hideToolbar || (embedded && pro && !fullscreen)) ? null : (
        <div style={toolbarAtFoot ? {
          display: 'flex', alignItems: 'center', gap: 6,
          fontFamily: 'var(--cth-font-ui)',
          fontSize: 12,
          color: 'var(--cth-ink-500)',
          borderTop: '1px dashed var(--cth-ink-300)',
          paddingTop: 4,
          marginTop: 4,
          paddingLeft: embedded ? 8 : 0,
          paddingRight: embedded ? 8 : 0,
          paddingBottom: embedded ? 6 : 0
        } : {
          display: 'flex', alignItems: 'center', gap: 6,
          fontFamily: 'var(--cth-font-ui)',
          fontSize: 12,
          color: 'var(--cth-ink-500)',
          borderBottom: '1px dashed var(--cth-ink-300)',
          paddingBottom: 4,
          marginBottom: 4,
          paddingLeft: embedded ? 8 : 0,
          paddingRight: embedded ? 8 : 0,
          paddingTop: embedded ? 6 : 0
        }}>
          {/* t-557 S2 (Pro): the live·pty label is gone — live/dead now reads on
              AgentDetailPanel's header status pill (which carries the pty id in
              its tooltip). Office/Chill keep the label, byte-identical. */}
          {!pro && (
            <>
              <span style={{
                width: 8, height: 8, background: 'var(--cth-mint)',
                boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
                animation: 'cth-pulse 1200ms steps(2, end) infinite'
              }} />
              {t('terminal.livePty', { id: ptyId })}
            </>
          )}
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 2 }}>
            {/* v0.3.4: the theme + enter-fullscreen buttons moved to the TITLE BAR
                (top right) — more accessible, and the theme now darkens the whole
                app. Only the EXIT affordance stays here, in fullscreen. */}
            <button
              onClick={() => zoom(-1)}
              disabled={fontSize <= MIN_FONT_SIZE}
              title={t('terminal.zoomOut')}
              className="cth-hoverable"
              style={zoomBtnStyle}
            >−</button>
            <button
              onClick={resetZoom}
              title={t('terminal.zoomReset')}
              className="cth-hoverable"
              style={{ ...zoomBtnStyle, width: 'auto', padding: '0 4px', minWidth: 28 }}
            >{fontSize}px</button>
            <button
              onClick={() => zoom(1)}
              disabled={fontSize >= MAX_FONT_SIZE}
              title={t('terminal.zoomIn')}
              className="cth-hoverable"
              style={zoomBtnStyle}
            >+</button>
            {fullscreen && onToggleFullscreen && (
              <button
                onClick={onToggleFullscreen}
                title={t('fullscreenTerminal.exitFullscreen')}
                className="cth-hoverable"
                style={{ ...zoomBtnStyle, width: 22, height: 22, marginLeft: 4 }}
              >
                <Icon name="minimize" />
              </button>
            )}
          </div>
        </div>
  );

  return (
    <div style={{
      background: 'var(--cth-paper-100)',
      boxShadow: embedded ? 'none' : 'var(--cth-panel-border-terminal)',
      // t-876/G2: the worker's own fullscreen root asks for the tighter 4 (Zona 3's
      // "host del terminal" layer in Jim's gutter breakdown); every other non-embedded
      // caller (CommandCenterPanel's god-only fullscreen mount) keeps 8, unchanged.
      padding: embedded ? 0 : (compactPadding ? 4 : 8),
      height: '100%',
      width: '100%',
      minHeight: 0,
      display: 'flex',
      flexDirection: 'column'
    }}>
      {!toolbarAtFoot && toolbar}
      <div ref={hostRef} onDragOver={onDragOver} onDrop={onDrop} style={{
        flex: 1, minHeight: 0,
        // t-557 S1: the 8px BELOW the xterm host was an empty band between the
        // terminal content and the composer — dropped so the terminal runs flush
        // to the composer and the prompt sits at the bottom. Sides keep their 8px
        // here (t-641/t-697 level this EMBEDDED case with the composer's own inset —
        // shrinking it without also moving the composer would un-level them, which
        // is exactly the "recolocar el composer" this card's boundary forbids; t-876's
        // own G2 gutter cut for the fullscreen WORKER lives on the root below instead,
        // a path this embedded case never takes).
        padding: embedded ? '0 8px' : 0,
        // t-876/O2: `.xterm` has no intrinsic height (it measures rows × cellHeight)
        // and `.xterm-viewport` is absolutely positioned WITHIN it, not the host — so
        // any leftover `hostHeight mod cellHeight` used to sit as dead space BELOW the
        // last row. flex-end pushes that remainder above the terminal instead, so its
        // bottom edge (and the TUI's own footer line) stays flush with the composer.
        display: 'flex', flexDirection: 'column', justifyContent: 'flex-end'
      }} />
      {toolbarAtFoot && toolbar}
    </div>
  );
}

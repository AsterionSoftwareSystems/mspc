import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary, AppErrorFallback } from './components/ErrorBoundary';
import brandLogo from '@brand/logo.png?url';
import { FORK_NAME } from '@shared/fork';
import './design/global.css';
import './i18n';

const favicon = document.createElement('link');
favicon.rel = 'icon';
favicon.type = 'image/png';
favicon.href = brandLogo;
document.head.appendChild(favicon);

const splashMark = document.querySelector('#cth-splash .mk');
if (splashMark) {
  const img = document.createElement('img');
  img.src = brandLogo;
  img.alt = FORK_NAME;
  img.style.cssText = 'height:56px;width:auto;display:block';
  splashMark.replaceWith(img);
}

const root = document.getElementById('root');
if (!root) throw new Error('No root element');

createRoot(root).render(
  <StrictMode>
    {/* t-887 (P0): no boundary here means one render-phase throw ANYWHERE below blanks the
        window with nothing — measured cause of the 0.4.656 "disable Teams -> black screen"
        bug. This is the top of the tree on purpose: whatever throws next, however deep, this
        is the last stop before it. `fallback` is a render prop (not a fixed element) so the
        caught error's message + component stack reach the screen, not just devtools — the
        human can reproduce this at will, so the fallback IS the diagnostic surface now. */}
    <ErrorBoundary fallback={(caught) => <AppErrorFallback {...caught} />}>
      <App />
    </ErrorBoundary>
  </StrictMode>
);

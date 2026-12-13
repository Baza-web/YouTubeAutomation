'use client';

import { useEffect, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { STUDIO_CSS } from './studio-css';
// @ts-ignore -- adapted plain-JS component (see the header in ProductStudio.jsx)
import ProductStudio from './ProductStudio.jsx';

/**
 * Renders the product studio inside a shadow root, so its stylesheet and the
 * site's stylesheet never touch each other. Everything runs in the browser.
 */
export default function ShadowStudio() {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    shadow.replaceChildren();
    const style = document.createElement('style');
    style.textContent = STUDIO_CSS;
    const mount = document.createElement('div');
    mount.className = 'pis-root';
    shadow.append(style, mount);
    const root: Root = createRoot(mount);
    root.render(<ProductStudio />);
    return () => {
      // Unmount after the current render pass so React doesn't warn about
      // unmounting a root while rendering.
      setTimeout(() => root.unmount(), 0);
    };
  }, []);

  return <div ref={hostRef} className="pe-studio-host" />;
}

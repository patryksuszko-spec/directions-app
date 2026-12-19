// Runs first. Refuses to work inside someone else's page, and blocks text from ever becoming code.
if (window.top !== window.self) { document.documentElement.hidden = true; throw new Error('Framing is not allowed'); }
if (window.trustedTypes) {
  const ok = new Set(['<svg/>', '<v:shape adj="1"/>']);   // the map library's own browser checks, nothing else
  trustedTypes.createPolicy('default', { createHTML: s => ok.has(s) ? s : '' });
}

// Inline line icons (24 px grid, stroke = currentColor).
const s = (d: string, extra = '') => `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"${extra}>${d}</svg>`;

export const icons = {
  library: s('<rect x="3" y="4" width="7" height="16"/><rect x="14" y="4" width="7" height="16"/>'),
  tv: s('<rect x="3" y="5" width="18" height="12"/><path d="M8 21h8"/>'),
  night: s('<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M12 13v5M8 20h8"/>'),
  accounts: s('<circle cx="12" cy="9" r="4"/><path d="M4 20c1.5-4 14.5-4 16 0"/>'),
  back: s('<path d="M15 5 8 12l7 7"/>'),
  close: s('<path d="M6 6l12 12M18 6 6 18"/>'),
  search: s('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>'),
  sort: s('<path d="M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4"/>'),
  phone: s('<rect x="6" y="2" width="12" height="20"/><path d="M11 18h2"/>'),
  play: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4v16l13-8z"/></svg>',
  pause: '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14"/><rect x="14" y="5" width="4" height="14"/></svg>',
  bigPlay: '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4v16l13-8z"/></svg>',
  tick: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>',
  full: s('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  ext: s('<path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"/>'),
  caret: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
};

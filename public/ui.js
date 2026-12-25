'use strict';
// Shared UI building blocks. Every screen uses these, so markup and styling stay the same everywhere.
// Arguments are HTML: escape user text before passing it in.
const UI = (() => {
  const PATHS = {
    chevron: '<path d="m9 6 6 6-6 6"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    system: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    dark: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>',
    first: '<path d="M6 6v12M18 6l-6 6 6 6"/>',
    last: '<path d="M18 6v12M6 6l6 6-6 6"/>',
  };
  const icon = (name) => `<svg class="icon-svg" viewBox="0 0 24 24" aria-hidden="true">${PATHS[name]}</svg>`;
  // Everyone keeps the same sticker colour on every screen
  const tone = (name) => 'tone-' + 'rogby'[[...name.toLowerCase()].reduce((h, c) => (h * 31 + c.codePointAt(0)) >>> 0, 7) % 5];
  const avatar = (name) => `<span class="avatar ${tone(name)}">${name[0].toUpperCase()}</span>`;
  const setAvatar = (el, name) => { el.className = `avatar ${tone(name)}`; el.textContent = name[0].toUpperCase(); };
  const badge = (text, tone = '') => `<span class="badge ${tone}">${text}</span>`;
  const empty = (text) => `<li class="empty">${text}</li>`;
  // items: [label, value, tooltip]
  const metrics = (items) => `<dl class="metrics">${items.map(([label, value, tip]) =>
    `<div${tip ? ` title="${tip}"` : ''}><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
  // List row. With attrs it is one big button with a chevron, otherwise plain content.
  function row({ lead = '', title, sub = '', end = '', attrs = '' }) {
    const tag = attrs ? 'button' : 'div';
    return `<${tag} class="row"${attrs ? ` type="button" ${attrs}` : ''}>${lead === '' ? '' : `<span class="row-lead">${lead}</span>`}
      <span class="row-main"><span class="row-title">${title}</span>${sub ? `<span class="row-sub">${sub}</span>` : ''}</span>
      ${end ? `<span class="row-end">${end}</span>` : ''}${attrs ? icon('chevron') : ''}</${tag}>`;
  }
  return { icon, avatar, setAvatar, badge, empty, metrics, row };
})();

/**
 * Pure DOM SVG icon builder (zero external icon fonts, zero innerHTML).
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

const ICON_SHAPES = {
  key: [
    ['circle', { cx: '8', cy: '15', r: '4' }],
    ['path', { d: 'M10.85 12.15L19 4M16 7l3 3M18 5l2 2' }],
  ],
  refresh: [
    ['path', { d: 'M20 6v5h-5M4 18v-5h5' }],
    ['path', { d: 'M6.5 6.5A8 8 0 0 1 20 11M4 13a8 8 0 0 0 13.5 4.5' }],
  ],
  search: [
    ['circle', { cx: '10.5', cy: '10.5', r: '6.5' }],
    ['path', { d: 'M15.5 15.5L20 20' }],
  ],
  back: [
    ['path', { d: 'M11 5L4 12l7 7M4 12h16' }],
  ],
  external: [
    ['path', { d: 'M14 4h6v6M20 4l-9 9' }],
    ['path', { d: 'M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5' }],
  ],
  expand: [
    ['rect', { x: '3', y: '4', width: '18', height: '16', rx: '2' }],
    ['path', { d: 'M9 4v16M14 9h4M14 13h4' }],
  ],
  paperclip: [
    ['path', { d: 'M21.44 11.05l-8.49 8.49a5.5 5.5 0 0 1-7.78-7.78l8.49-8.49a3.5 3.5 0 0 1 4.95 4.95l-8.5 8.49a1.5 1.5 0 0 1-2.12-2.12l7.78-7.78' }],
  ],
  download: [
    ['path', { d: 'M12 4v11M7.5 10.5L12 15l4.5-4.5' }],
    ['path', { d: 'M4 18v1a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1' }],
  ],
  save: [
    ['path', { d: 'M5 4h11l3 3v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z' }],
    ['path', { d: 'M8 4v5h7V4M8 20v-6h8v6' }],
  ],
  spark: [
    ['path', { d: 'M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2L12 3z' }],
  ],
  bot: [
    ['rect', { x: '4', y: '8', width: '16', height: '12', rx: '3' }],
    ['path', { d: 'M12 4v4M9 3h6M9 13v2M15 13v2M2 13h2M20 13h2' }],
  ],
  comment: [
    ['path', { d: 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4V5z' }],
  ],
  copy: [
    ['rect', { x: '9', y: '9', width: '11', height: '11', rx: '2' }],
    ['path', { d: 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1' }],
  ],
  close: [
    ['path', { d: 'M6 6l12 12M18 6L6 18' }],
  ],
  check: [
    ['path', { d: 'M5 12.5l4.5 4.5L19 7.5' }],
  ],
  alert: [
    ['path', { d: 'M12 3L2 20h20L12 3z' }],
    ['path', { d: 'M12 9v5M12 17h.01' }],
  ],
  shield: [
    ['path', { d: 'M12 3l7 3v6c0 4.8-3 7.9-7 9-4-1.1-7-4.2-7-9V6l7-3z' }],
  ],
  trash: [
    ['path', { d: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6' }],
  ],
  chevronLeft: [
    ['path', { d: 'M15 6l-6 6 6 6' }],
  ],
  chevronRight: [
    ['path', { d: 'M9 6l6 6-6 6' }],
  ],
  send: [
    ['path', { d: 'M21 3L10 14M21 3l-7 18-4-7-7-4 18-7z' }],
  ],
};

/**
 * Builds an `<svg>` element strictly via `createElementNS`.
 */
export function createIcon(name, doc = globalThis.document) {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `ui-icon ui-icon-${name}`);

  const shapes = ICON_SHAPES[name] || ICON_SHAPES.spark;
  for (const [tag, attrs] of shapes) {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v);
    }
    svg.appendChild(node);
  }
  return svg;
}

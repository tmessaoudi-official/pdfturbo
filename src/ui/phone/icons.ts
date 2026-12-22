/**
 * Line icons for the phone shell, drawn as inline SVG: the emoji the desktop toolbar uses render differently on every
 * phone (and some, such as the bucket, as an empty box). 24 × 24, stroked with the text colour. Built with DOM calls,
 * never `innerHTML`.
 */
const PATHS = {
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'M6 6l12 12M18 6L6 18',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  save: 'M12 3v12M7 10l5 5 5-5M5 21h14',
  select: 'M5 3l6 17 2.5-7L20 10.500z',
  text: 'M5 6V4h14v2M12 4v16M9 20h6',
  sign: 'M3 18c3-1 5-11 8-11s-2 9 1 9 3-4 5-4 1 3 4 3M3 21h18',
  draw: 'M4 20l1-5L16 4l4 4L9 19zM13 7l4 4',
  highlight: 'M9 14l-3 6h7l1-2M9 14l7-10 5 4-7 10zM9 14l5 4',
  more: 'M5 5h5v5H5zM14 5h5v5h-5zM5 14h5v5H5zM14 14h5v5h-5z',
  pages: 'M8 3h12v14H8zM4 7v14h12',
  prev: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  fit: 'M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4',
  check: 'M5 12l5 5L20 6',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  paste: 'M9 4h6v3H9zM9 5H6v16h12V5h-3',
  open: 'M3 6h6l2 2h10v11H3z',
  filePlus: 'M13 3H6v18h12V8zM13 3v5h5M12 12v5M9.500 14.500h5',
  file: 'M13 3H6v18h12V8zM13 3v5h5',
  word: 'M13 3H6v18h12V8zM13 3v5h5M9 12l1.500 5 1.500-4 1.500 4 1.500-5',
  sheet: 'M4 4h16v16H4zM4 10h16M4 15h16M10 4v16',
  reset: 'M4 12a8 8 0 1 0 3-6.200M4 4v5h5',
  lock: 'M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  scissors: 'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.500 8L20 18M8.500 16L20 6',
  upload: 'M12 16V4M7 9l5-5 5 5M5 20h14',
  flatten: 'M3 9l9-5 9 5-9 5zM3 15l9 5 9-5',
  shield: 'M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6zM9 12l2 2 4-4',
  compress: 'M12 3v6M9 6l3 3 3-3M12 21v-6M9 18l3-3 3 3M4 12h16',
  editText: 'M4 6V4h11v2M9.500 4v12M7 16h5M14 20l6-6 1.500 1.500-6 6H14z',
  comment: 'M4 5h16v11H11l-4 4v-4H4z',
  image: 'M4 5h16v14H4zM8.500 11a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3zM5 18l5-5 3 3 3-3 4 4',
  code: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 20h2',
  eraser: 'M8 20l-5-5L14 4l6 6-10 10zM9 9l6 6M8 20h12',
  arrow: 'M5 19L19 5M10 5h9v9',
  rect: 'M4 6h16v12H4z',
  circle: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z',
  fill: 'M5 12l7-7 7 7-7 7zM5 12h14M20 16c1 1.500 1.500 2 1.500 3a1.500 1.500 0 0 1-3 0c0-1 .5-1.500 1.500-3z',
  redact: 'M4 7h16M4 17h9M4 10h16v4H4zM5 11h14M5 12h14M5 13h14',
  crop: 'M7 2v15h15M2 7h15v15',
  watermark: 'M3 8c3-3 6 3 9 0s6-3 9 0M3 14c3-3 6 3 9 0s6-3 9 0M3 20c3-3 6 3 9 0s6-3 9 0',
  numbers: 'M9 4L7 20M17 4l-2 16M4 9h17M3 15h17',
  people: 'M9 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM2.500 20c0-4 3-6 6.500-6s6.500 2 6.500 6M16 4.500a3.500 3.500 0 0 1 0 6.500M18 14.500c2.500.8 3.500 2.800 3.500 5.500',
  certificate: 'M4 4h16v11H4zM8 8h8M8 11h4M15 12.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM13.500 17v4l1.500-1 1.500 1v-4',
  find: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l5 5',
  scan: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M8 10h8M8 14h5',
  rotateLeft: 'M4 5v5h5M4.500 10A8 8 0 1 1 4 13',
  rotateRight: 'M20 5v5h-5M19.500 10A8 8 0 1 0 20 13',
  up: 'M12 20V5M6 11l6-6 6 6',
  down: 'M12 4v15M6 13l6 6 6-6',
  install: 'M7 3h10v18H7zM12 7v7M9 11l3 3 3-3',
  link: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
} as const;

export type IconName = keyof typeof PATHS;

const NS = 'http://www.w3.org/2000/svg';

export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'phone-icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', PATHS[name]);
  svg.appendChild(path);
  return svg;
}

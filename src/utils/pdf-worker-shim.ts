// Worker entry point: polyfill runs before pdfjs worker code (ESM import order guarantees this)
import './polyfills';
import 'pdfjs-dist/legacy/build/pdf.worker.min.mjs'; // the page half: scripts/pdfjs-legacy.mjs

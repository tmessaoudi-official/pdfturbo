/**
 * Ruled-table extraction (Wave 2 #56) — cluster the horizontal + vertical grid
 * rules of a lattice table into a cell grid and emit CSV. Pure: operates on
 * already-extracted rules + positioned text items (the export op-walk supplies
 * both). Borderless tables are NOT detected (documented ceiling) — this needs
 * visible grid lines on at least two axes.
 *
 * Coordinates are PDF user space (y-up). Output rows are top-to-bottom and
 * columns left-to-right (reading order).
 */
import type { RuleRect } from '../types/ruleRect';

/** A positioned text fragment in PDF user space (y-up). */
export interface TableTextItem {
  x: number;
  y: number;
  text: string;
  /**
   * Advance width in user-space units, when the extractor knows it. OPTIONAL and ignored by the
   * lattice path (which assigns cells by origin alone, so existing behaviour is byte-identical). It
   * exists for the borderless detector in `borderlessTable.ts`, which cannot find a whitespace column
   * without knowing where text ENDS.
   */
  width?: number;
  /** Limits row 42: pdf.js's `dir === 'rtl'`. A grid whose items hold any is built with the injected cell text. */
  rtl?: boolean;
  /** Limits row 42: the glyph size, the same formula as the flow (`hypot(a, b) || |height| || 12`). */
  size?: number;
}

/**
 * Limits row 42: how one cell's items become its text when the grid holds right-to-left items. Injected, because the
 * line machinery lives in `flowDoc.ts`, which imports this module.
 */
export type CellTextFn = (items: TableTextItem[]) => string;

export interface TableGrid {
  rows: number;
  cols: number;
  cells: string[][];
}

const DEFAULT_TOL = 3;

/**
 * Collapse near-equal coordinate values (a grid line drawn as several segments,
 * or with sub-point jitter) into one representative per cluster (the cluster
 * mean). Input order-independent; output ascending.
 */
export function clusterPositions(values: number[], tol: number): number[] {
  if (!values.length) return [];
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  let group: number[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - sorted[i - 1] <= tol) {
      group.push(sorted[i]);
    } else {
      out.push(group.reduce((s, v) => s + v, 0) / group.length);
      group = [sorted[i]];
    }
  }
  out.push(group.reduce((s, v) => s + v, 0) / group.length);
  return out;
}

/**
 * Build a cell grid from the table's horizontal + vertical rules and the text
 * items inside it. Returns null when there aren't enough lines to form at least
 * one cell (≥2 boundaries on each axis).
 */
export function buildTableGrid(
  hRules: RuleRect[],
  vRules: RuleRect[],
  items: TableTextItem[],
  tol = DEFAULT_TOL,
  cellText?: CellTextFn,
): TableGrid | null {
  // Limits row 42: joining a cell's items left to right with a space is right for left-to-right text only. Chrome draws
  // Arabic one glyph per item, so an Arabic cell came out as spaced presentation forms in page order. A grid holding
  // no right-to-left item keeps the old join exactly.
  const bidiCells = cellText !== undefined && items.some(it => it.rtl);
  const rowBounds = clusterPositions(hRules.map(r => r.y + r.height / 2), tol);
  const colBounds = clusterPositions(vRules.map(r => r.x + r.width / 2), tol);
  if (rowBounds.length < 2 || colBounds.length < 2) return null;

  const rows = rowBounds.length - 1;
  const cols = colBounds.length - 1;
  const cells: string[][] = [];

  for (let r = 0; r < rows; r++) {
    // Top row first → descending y. rowBounds is ascending, so the top band is
    // the highest pair.
    const lo = rowBounds[rows - 1 - r];
    const hi = rowBounds[rows - r];
    // The bands are half-open so adjacent cells cannot both claim an item — EXCEPT at the outermost
    // edge, where the upper bound must be INCLUSIVE. flowDoc's `_itemInRegion` accepts the region
    // bbox inclusively on all four sides, and reconstructPage then REMOVES every in-region word from
    // the paragraph flow; a word sitting exactly on the top or right boundary would therefore be
    // deleted from the flow AND land in no cell, vanishing from DOCX/MD/TXT/CSV with no warning.
    // (Measured before the fix: with such a word as the only text, every cell came out empty and the
    // whole table was discarded as phantom — `buildTableGrid` returned null.) The top band is r === 0
    // because rows are emitted top-first.
    const topBand = r === 0;
    const rowCells: string[] = [];
    for (let c = 0; c < cols; c++) {
      const xLo = colBounds[c];
      const xHi = colBounds[c + 1];
      const lastCol = c === cols - 1;
      const inCell = items.filter(it =>
        it.x >= xLo && (lastCol ? it.x <= xHi : it.x < xHi)
        && it.y >= lo && (topBand ? it.y <= hi : it.y < hi));
      inCell.sort((a, b) => (b.y - a.y) || (a.x - b.x)); // reading order: top→bottom, left→right
      rowCells.push(bidiCells && inCell.length
        ? (cellText as CellTextFn)(inCell)
        : inCell.map(it => it.text.trim()).filter(Boolean).join(' '));
    }
    cells.push(rowCells);
  }

  // Prune bands that are empty across their whole extent, on BOTH axes. A doubled / over-segmented
  // rule (one logical grid line detected as two bounds >tol apart) creates a thin band that catches
  // no text; left in, it emits a spurious empty CSV column (",,") or a blank CSV record, and an empty
  // row in the exported DOCX table. Only the COLUMN half of this existed until 2026-07-31 — rows have
  // the identical failure mode and were not pruned, which is the asymmetry that was the bug.
  //
  // This never drops real data: a band survives if ANY cell in it holds text, so a deliberate blank
  // spacer row in the source (whose cells DO carry text elsewhere in the band) is preserved. If
  // nothing survives at all there is no table to extract.
  const keepRows: number[] = [];
  for (let r = 0; r < rows; r++) {
    if (cells[r].some(v => v !== '')) keepRows.push(r);
  }
  const keepCols: number[] = [];
  for (let c = 0; c < cols; c++) {
    if (keepRows.some(r => cells[r][c] !== '')) keepCols.push(c);
  }
  if (!keepRows.length || !keepCols.length) return null;
  if (keepRows.length === rows && keepCols.length === cols) return { rows, cols, cells };

  return {
    rows: keepRows.length,
    cols: keepCols.length,
    cells: keepRows.map(r => keepCols.map(c => cells[r][c])),
  };
}

/**
 * A signed number and nothing else: a sign, digits with their separators (dot, comma, plain or no-break space), an
 * optional percent, one optional currency sign before or after. No operator, letter, colon, tab or line break can
 * follow, so no formula fits.
 */
const PLAIN_SIGNED_NUMBER = /^[+-] ?(?:\p{Sc} ?)?\.?\d[\d., \u00a0\u202f]*(?:%|\p{Sc})?$/u;
/** What tells a long number after a plus from a phone number, which a sheet reads as a number and strips of its plus. */
const AMOUNT_SHAPE = /[%\p{Sc}]|^\+\d{1,3}(?:[.,]\d{3})+(?:[.,]\d+)?$|^\+\d+[.,]\d{1,2}$/u;

function isSignedAmount(value: string): boolean {
  if (!PLAIN_SIGNED_NUMBER.test(value)) return false;
  return value.startsWith('-') || value.replace(/\D/g, '').length < 7 || AMOUNT_SHAPE.test(value);
}

/**
 * One RFC 4180 CSV field. Cells come from an arbitrary opened PDF (untrusted), so a value
 * beginning with `= + - @` or a tab/CR is neutralised against spreadsheet formula injection
 * (#QA-2026-06-23 P2) by prefixing a single quote before the normal RFC-4180 quoting. A signed
 * amount is exempt: the quote turned every negative amount into text no sheet can add up.
 */
function csvField(value: string): string {
  const v = /^[=+\-@\t\r]/.test(value) && !isSignedAmount(value) ? `'${value}` : value;
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Serialize a grid to CSV (comma-separated fields, newline-separated rows). */
export function gridToCsv(grid: TableGrid): string {
  return grid.cells.map(row => row.map(csvField).join(',')).join('\n');
}

import { describe, it, expect } from 'vitest';
import { clusterPositions, buildTableGrid, gridToCsv, type TableTextItem, type TableGrid } from '../../src/utils/tableExtract';
import { bidiCellText, type RuleRect } from '../../src/utils/flowDoc';

const h = (y: number, x = 0, width = 300): RuleRect => ({ x, y, width, height: 0 });
const v = (x: number, y = 0, height = 200): RuleRect => ({ x, y, width: 0, height });
const t = (x: number, y: number, text: string): TableTextItem => ({ x, y, text });

/** Narrow a possibly-null grid (oxlint forbids `!`). */
function grid(g: TableGrid | null): TableGrid {
  if (!g) throw new Error('expected a table grid, got null');
  return g;
}

describe('clusterPositions', () => {
  it('collapses near-equal values within tolerance to their mean', () => {
    expect(clusterPositions([100, 101, 150, 200, 199], 3)).toEqual([100.5, 150, 199.5]);
  });
  it('returns [] for empty input', () => {
    expect(clusterPositions([], 3)).toEqual([]);
  });
});

describe('buildTableGrid', () => {
  // 2×2 grid: h-lines at y=100/150/200, v-lines at x=50/150/250 (PDF y-up).
  const hRules = [h(100), h(150), h(200)];
  const vRules = [v(50), v(150), v(250)];
  const items = [
    t(60, 170, 'A'), t(160, 170, 'B'),   // top row (higher y)
    t(60, 120, 'C'), t(160, 120, 'D'),   // bottom row
  ];

  it('assigns text to cells in top-to-bottom, left-to-right reading order', () => {
    expect(buildTableGrid(hRules, vRules, items)).toEqual({ rows: 2, cols: 2, cells: [['A', 'B'], ['C', 'D']] });
  });

  it('joins multiple items in one cell by reading order', () => {
    const g = grid(buildTableGrid(hRules, vRules, [t(55, 175, 'Hello'), t(90, 170, 'World'), t(160, 120, 'X')]));
    expect(g.cells[0][0]).toBe('Hello World');
    expect(g.cells[1][1]).toBe('X');
  });

  it('returns null when there are too few grid lines', () => {
    expect(buildTableGrid([h(100)], vRules, items)).toBeNull();   // <2 h-lines
    expect(buildTableGrid(hRules, [v(50)], items)).toBeNull();    // <2 v-lines
  });

  it('tolerates jittered rule coordinates (same line drawn as segments)', () => {
    expect(buildTableGrid([h(100), h(101), h(200)], [v(50), v(49), v(250)], [t(150, 150, 'Z')]))
      .toEqual({ rows: 1, cols: 1, cells: [['Z']] });
  });
});

describe('buildTableGrid — spurious empty-column pruning (QA 2026-06-18 N2)', () => {
  it('drops an interstitial empty column from an over-segmented vertical rule', () => {
    // Real 2-column table, but one logical grid line is detected twice 10pt apart
    // (150 and 160, both > tol) → a thin empty band between the real columns.
    const hR = [h(100), h(200)];
    const vR = [v(50), v(150), v(160), v(250)];
    const its = [t(60, 150, 'A'), t(200, 150, 'B')];
    expect(buildTableGrid(hR, vR, its)).toEqual({ rows: 1, cols: 2, cells: [['A', 'B']] });
  });

  it('keeps a column that carries data in at least one row', () => {
    const hR = [h(100), h(150), h(200)];
    const vR = [v(50), v(150), v(250)];
    const its = [t(60, 170, 'A'), t(60, 120, 'C'), t(160, 120, 'D')]; // right col empty up top, 'D' below
    expect(buildTableGrid(hR, vR, its)).toEqual({ rows: 2, cols: 2, cells: [['A', ''], ['C', 'D']] });
  });

  it('returns null when pruning leaves no data columns', () => {
    const hR = [h(100), h(200)];
    const vR = [v(50), v(150), v(250)];
    expect(buildTableGrid(hR, vR, [])).toBeNull(); // grid lines but no text → nothing to extract
  });
});

describe('gridToCsv', () => {
  it('joins cells with commas and rows with newlines', () => {
    expect(gridToCsv({ rows: 2, cols: 2, cells: [['A', 'B'], ['C', 'D']] })).toBe('A,B\nC,D');
  });
  it('RFC4180-quotes cells containing comma, quote, or newline', () => {
    const csv = gridToCsv({ rows: 1, cols: 3, cells: [['a,b', 'say "hi"', 'line\nbreak']] });
    expect(csv).toBe('"a,b","say ""hi""","line\nbreak"');
  });
  it('leaves plain cells unquoted', () => {
    expect(gridToCsv({ rows: 1, cols: 2, cells: [['plain', 'text']] })).toBe('plain,text');
  });
  it('neutralises spreadsheet formula injection (QA-2026-06-23 P2)', () => {
    const csv = gridToCsv({ rows: 1, cols: 4, cells: [['=HYPERLINK(0)', '+1+A1', '-2+A1', '@cmd']] });
    // each dangerous cell is prefixed with ' (and the one with a paren-only stays — only the
    // leading char matters); formulas no longer evaluate when opened in Excel/Sheets.
    expect(csv).toBe("'=HYPERLINK(0),'+1+A1,'-2+A1,'@cmd");
  });
  it('quotes a neutralised cell that also contains a comma', () => {
    expect(gridToCsv({ rows: 1, cols: 1, cells: [['=A1,B1']] })).toBe('"\'=A1,B1"');
  });
  it('does not touch a cell where the dangerous char is not leading', () => {
    expect(gridToCsv({ rows: 1, cols: 1, cells: [['a=b']] })).toBe('a=b');
  });

  it.each(['-5.00', '+3', '-1.234.567,89', '-1 234.50', '-12%', '-.5', '-1\u202f234,50',
    '-5.00 €', '-$5', '- 5,00\u00a0€', '-₹1,234', '+1,234,567', '+1234567.50', '+123456'])('leaves the plain signed number %s a number', v => {
    expect(gridToCsv({ rows: 1, cols: 1, cells: [[v]] }).replace(/^"|"$/g, '')).toBe(v);
  });

  it.each(["-1+cmd|' /C calc'!A0", '-1+1', '+A1', '-A1', '-(1)', '-1-1', '--1', '-5e3', '-', '+', '-1\t=A1', '-1\r=A1', '-1%+1', '-1:2', '-1*2',
    '-$A1', '-$5:$6', '-€', '-5€+1', '-5€€', '-5 EUR'])(
    'still guards %j, which only starts like a number', v => {
      expect(gridToCsv({ rows: 1, cols: 1, cells: [[v]] }).replace(/^"/, '').startsWith("'")).toBe(true);
    });
});

describe('gridToCsv — a phone number is not an amount', () => {
  // LibreOffice reads a bare +33612345678 as the number 33612345678: the plus, and with it the country code, is gone.
  it.each(['+33612345678', '+33 6 12 34 56 78', '+33 612 345 678', '+1 555 123 4567', '+4420.7946.0958'])('%s keeps its plus', v => {
    expect(gridToCsv({ rows: 1, cols: 1, cells: [[v]] })).toBe(`'${v}`);
  });
});

describe('buildTableGrid — right-to-left cells (limits row 42)', () => {
  const hRules = [h(100), h(150), h(200)];
  const vRules = [v(50), v(150), v(250)];
  const g6 = (x: number, y: number, text: string, rtl = true): TableTextItem => ({ x, y, text, width: 6, size: 12, rtl });

  it('control: a grid with no right-to-left item keeps the old join, even with the cell text injected', () => {
    // `A` and `4` touch (Chrome draws them as two items). Only the injected text would read them as `A4`.
    const out = grid(buildTableGrid(hRules, vRules, [g6(60, 170, 'A', false), g6(66, 170, '4', false)], 3, bidiCellText));
    expect(out.cells[0][0]).toBe('A 4');
  });

  it('a per-glyph Arabic cell reads in logical order, and the Latin cell beside it loses the space', () => {
    // `الطول` drawn one glyph per item, page left to right: ل و ط ل ا.
    const glyphs = [...'لوطلا'].map((c, i) => g6(160 + i * 6, 170, c));
    const out = grid(buildTableGrid(hRules, vRules, [...glyphs, g6(60, 170, 'A', false), g6(66, 170, '4', false)], 3, bidiCellText));
    expect(out.cells[0]).toEqual(['A4', 'الطول']);
    // Without the injected text the old join stands: spaced, in page order.
    expect(grid(buildTableGrid(hRules, vRules, glyphs)).cells[0][0]).toBe('ل و ط ل ا');
  });

  it('a wrapped mixed cell: the full first line takes the side the ragged last line is flush with', () => {
    // LibreOffice, flush right: `برنامج PDFturbo` fills the first line, `الجديد` sits flush right below it. 12 Arabic
    // letters against 8 Latin is near even, and so is the first line alone.
    const items: TableTextItem[] = [
      { x: 60, y: 175, text: 'PDFturbo', width: 54, size: 12, rtl: false },
      { x: 117, y: 175, text: 'برنامج', width: 29, size: 12, rtl: true },
      { x: 116, y: 160, text: 'الجديد', width: 30, size: 12, rtl: true },
    ];
    expect(bidiCellText(items)).toBe('برنامج PDFturbo الجديد');
  });
});

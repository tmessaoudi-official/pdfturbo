/**
 * docxTablePaste — cells pasted into a table. prosemirror-tables 1.8.5 does this itself, but where the
 * pasted cells cross a merged cell it splits that cell at a wrong position (`isolateHorizontal` leaves out
 * the start of the table): it throws, or a row moves. It also throws when the last pasted cell is a merged
 * one. Here the new table is worked out on the grid and put in the place of the old one, in one step.
 */
import { type Node as PMNode, type Schema, type Slice } from 'prosemirror-model';
import { EditorState, type Transaction } from 'prosemirror-state';
import { CellSelection, TableMap, __pastedCells, isInTable, selectionCell, tableNodeTypes, type Rect } from 'prosemirror-tables';

/** A cell and the part of the grid it covers. */
interface GridCell { cell: PMNode; at: Rect }

/** The cells of a table, each once. */
function gridCells(table: PMNode): GridCell[] {
  const map = TableMap.get(table);
  // 0 is no cell: a place that a table with rows of unequal length leaves open.
  return Array.from(new Set(map.map)).filter(pos => pos > 0).map(pos => ({ cell: table.nodeAt(pos) as PMNode, at: map.findCell(pos) }));
}
/** The part of `a` inside `b`, or null. */
function overlap(a: Rect, b: Rect): Rect | null {
  const [top, left, bottom, right] = [Math.max(a.top, b.top), Math.max(a.left, b.left), Math.min(a.bottom, b.bottom), Math.min(a.right, b.right)];
  return top < bottom && left < right ? { top, left, bottom, right } : null;
}
/** `cell` with the size of `at`: itself when it has that size already. */
function sized(cell: PMNode, at: Rect, blank = false): PMNode {
  const [rowspan, colspan] = [at.bottom - at.top, at.right - at.left];
  if (!blank && cell.attrs.rowspan === rowspan && cell.attrs.colspan === colspan) return cell;
  const attrs = { ...cell.attrs, rowspan, colspan, colwidth: cell.attrs.colspan === colspan ? cell.attrs.colwidth : null };
  return blank ? cell.type.createAndFill({ ...attrs, src: null }) as PMNode : cell.type.create(attrs, cell.content, cell.marks);
}
/** What is left of a cell around `hole`. The piece that holds the start of the cell keeps the text. */
function around({ cell, at }: GridCell, hole: Rect): GridCell[] {
  const middle = { top: Math.max(at.top, hole.top), bottom: Math.min(at.bottom, hole.bottom) };
  const pieces: Rect[] = [
    { ...at, bottom: hole.top }, { ...at, top: hole.bottom },
    { ...at, ...middle, right: hole.left }, { ...at, ...middle, left: hole.right },
  ];
  return pieces.filter(p => p.top < p.bottom && p.left < p.right)
    .map(p => ({ cell: sized(cell, p, p.top !== at.top || p.left !== at.left), at: p }));
}

/** The rows of a table of `height` by `width` with these cells in it; a place no cell covers gets a blank one. */
function rowsOf(cells: GridCell[], height: number, width: number, old: PMNode): PMNode[] {
  const types = tableNodeTypes(old.type.schema);
  const grid = Array.from({ length: height }, () => new Array<GridCell | undefined>(width));
  for (const c of cells) for (let r = c.at.top; r < c.at.bottom; r++) grid[r].fill(c, c.at.left, c.at.right);
  return grid.map((line, r) => {
    const out: PMNode[] = [];
    for (let c = 0; c < width; c++) {
      const here = line[c];
      if (!here) out.push(types.cell.createAndFill() as PMNode);
      else if (here.at.top === r && here.at.left === c) out.push(here.cell);
    }
    return types.row.create(old.maybeChild(r)?.attrs, out);
  });
}
/** A table of one cell that holds the content of a slice. */
function oneCell(schema: Schema, slice: Slice): PMNode {
  const types = tableNodeTypes(schema);
  const cell = types.cell.createAndFill() as PMNode;
  const doc = schema.topNodeType.create(null, types.table.create(null, types.row.create(null, cell)));
  return EditorState.create({ doc }).tr.replace(3, 3 + cell.content.size, slice).doc.child(0);
}

/**
 * Paste cells into the table the selection is in: over the selected cells (repeated or cut to fill them), or
 * from the cell of the caret on, with new rows and columns where the table is too small. Any other content
 * goes into every selected cell. False when there is nothing here for a table.
 */
export function pasteCells(state: EditorState, slice: Slice, dispatch: (tr: Transaction) => void): boolean {
  if (!isInTable(state)) return false;
  const selected = state.selection instanceof CellSelection ? state.selection : null;
  const area = __pastedCells(slice);
  if (!area && !selected) return false;
  const types = tableNodeTypes(state.schema);
  const pasted = area ? types.table.create(null, area.rows.map(r => types.row.create(null, r))) : oneCell(state.schema, slice);
  const { width, height } = TableMap.get(pasted);

  const $cell = selected ? selected.$anchorCell : selectionCell(state);
  const [table, start] = [$cell.node(-1), $cell.start(-1)];
  const map = TableMap.get(table);
  const first = map.findCell($cell.pos - start);
  const hole: Rect = selected ? map.rectBetween($cell.pos - start, selected.$headCell.pos - start)
    : { top: first.top, left: first.left, bottom: first.top + height, right: first.left + width };

  const placed = gridCells(table).flatMap(c => (overlap(c.at, hole) ? around(c, hole) : [{ cell: sized(c.cell, c.at), at: c.at }]));
  for (let top = hole.top; top < hole.bottom; top += height) {
    for (let left = hole.left; left < hole.right; left += width) {
      for (const { cell, at } of gridCells(pasted)) {
        const to = overlap({ top: top + at.top, left: left + at.left, bottom: top + at.bottom, right: left + at.right }, hole);
        if (to) placed.push({ cell: sized(cell, to), at: to });
      }
    }
  }
  const filled = table.type.create(table.attrs, rowsOf(placed, Math.max(map.height, hole.bottom), Math.max(map.width, hole.right), table));
  const tr = state.tr.replaceWith(start - 1, start - 1 + table.nodeSize, filled);
  const now = TableMap.get(filled);
  const cellAt = (row: number, col: number): number => start + now.map[row * now.width + col];
  tr.setSelection(CellSelection.create(tr.doc, cellAt(hole.top, hole.left), cellAt(hole.bottom - 1, hole.right - 1)));
  dispatch(tr);
  return true;
}

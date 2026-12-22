/**
 * Make `form.flatten()` write what the editor shows, where it shows it.
 *
 * pdf-lib draws a field on the page its own /P names, and never reads its /F flags or its /OC layer. pdf.js, so the
 * editor, draws it on the page whose /Annots lists it, and hides what the flags and the layer hide. So a value covered
 * by a redaction on one page was printed in clear on another, and fields nobody had seen became text in the file.
 */
import {
  PDFCheckBox,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFRadioGroup,
  PDFRef,
  type PDFDocument,
  type PDFForm,
  type PDFPage,
} from '@cantoo/pdf-lib';

// pdf.js AnnotationFlag: INVISIBLE 0x1, HIDDEN 0x2, NOVIEW 0x20 — it shows none of them.
const NOT_VIEWED = 0x1 | 0x2 | 0x20;

/** Whether a reader shows an annotation, by its /F flags. As pdf.js reads them, anything but a positive integer is 0. */
export function isViewed(annot: PDFDict): boolean {
  const f = annot.lookup(PDFName.of('F'));
  const flags = f instanceof PDFNumber && Number.isInteger(f.asNumber()) && f.asNumber() > 0 ? f.asNumber() : 0;
  return !(flags & NOT_VIEWED);
}

/** Every widget a page lists, with the first page that does. */
function listedWidgets(srcDoc: PDFDocument): Map<PDFDict, PDFPage> {
  const listed = new Map<PDFDict, PDFPage>();
  for (const page of srcDoc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const annot = annots.lookup(i);
      if (annot instanceof PDFDict && annot.lookup(PDFName.of('Subtype')) === PDFName.of('Widget') && !listed.has(annot)) {
        listed.set(annot, page);
      }
    }
  }
  return listed;
}

/**
 * Point every widget's /P at the page that lists it, and return that page for each widget that is shown: one a flag
 * hides, or that no page lists, is absent.
 */
export function placeWidgets(srcDoc: PDFDocument): Map<PDFDict, PDFPage> {
  const shown = listedWidgets(srcDoc);
  for (const [widget, page] of shown) {
    widget.set(PDFName.of('P'), page.ref);
    if (!isViewed(widget)) shown.delete(widget);
  }
  return shown;
}

/**
 * Flatten `form`, whose appearances are up to date: a widget not in `shown` draws nothing, and one on a layer keeps to
 * its layer. The widgets themselves go, shown or not, as with pdf-lib alone.
 */
export function flattenShown(srcDoc: PDFDocument, form: PDFForm, shown: ReadonlyMap<PDFDict, PDFPage>): void {
  const ctx = srcDoc.context;
  let blank: PDFRef | undefined;
  /** Each widget, and whether `flatten` looks its appearance up by state (a check box, a radio button) or directly. */
  const byState = new Map<PDFDict, boolean>();
  for (const field of form.getFields()) {
    const states = field instanceof PDFCheckBox || field instanceof PDFRadioGroup;
    for (const widget of field.acroField.getWidgets()) byState.set(widget.dict, states);
  }
  // Those of no field in the form are flattened too, from the page's own list.
  for (const widget of listedWidgets(srcDoc).keys()) if (!byState.has(widget)) byState.set(widget, true);

  for (const [widget, states] of byState) {
    if (!shown.has(widget)) {
      blank ??= ctx.register(ctx.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 0, 0] }));
      widget.set(PDFName.of('AP'), ctx.obj({ N: states ? { Off: blank } : blank }));
      continue;
    }
    const layer = widget.get(PDFName.of('OC'));
    if (!layer) continue;
    const onLayer = (appearance: PDFRef) => ctx.register(ctx.stream('/A Do', {
      Type: 'XObject', Subtype: 'Form', BBox: [-1e5, -1e5, 1e5, 1e5], Resources: { XObject: { A: appearance } }, OC: layer,
    }));
    const ap = widget.lookup(PDFName.of('AP'));
    const normal = ap instanceof PDFDict ? ap.get(PDFName.of('N')) : undefined;
    const byName = ctx.lookup(normal);
    if (byName instanceof PDFDict) {
      // One stream per state: `flatten` chooses the state.
      const wrapped = PDFDict.withContext(ctx);
      for (const [state, ref] of byName.entries()) wrapped.set(state, ref instanceof PDFRef ? onLayer(ref) : ref);
      widget.set(PDFName.of('AP'), ctx.obj({ N: wrapped }));
    } else if (normal instanceof PDFRef) {
      widget.set(PDFName.of('AP'), ctx.obj({ N: onLayer(normal) }));
    }
  }
  form.flatten({ updateFieldAppearances: false });
}

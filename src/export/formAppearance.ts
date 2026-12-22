/**
 * Form values pdf-lib cannot draw by itself.
 *
 * `form.flatten()` builds the appearance of every changed field with Helvetica, for which the pdf-lib fork writes `?`
 * in place of anything outside WinAnsi, so an Arabic name typed into a field was exported as question marks.
 */
import {
  PDFDict,
  PDFDropdown,
  PDFHexString,
  PDFName,
  PDFOptionList,
  PDFStream,
  PDFTextField,
  defaultDropdownAppearanceProvider,
  defaultOptionListAppearanceProvider,
  defaultTextFieldAppearanceProvider,
  setFontAndSize,
  showText,
  type PDFDocument,
  type PDFFont,
  type PDFForm,
  type PDFNumber,
  type PDFOperator,
} from '@cantoo/pdf-lib';
import { isArabicText } from '../shared-kernel/text/script';
import { arabicCovers, arabicSegmenter, getArabicFont, getLatinFont, shapedShowOps } from './arabicOverlay';
import { drawable, isWinAnsi, noteUndrawn } from './undrawn';

/**
 * The height of an Arabic line, in ems. Measured ink runs from 0.89 above the baseline to 0.43 below (`textExtent.ts`):
 * 1.15 with the builder's own 1.2 line spacing clears that, and twice the middle of that range, 0.46, centres it.
 */
const ARABIC_LINE = { full: 1.15, centre: 0.46 };

type TextualField = PDFTextField | PDFDropdown | PDFOptionList;

/** The text a field's appearance shows. */
function shownText(field: TextualField): string {
  if (field instanceof PDFTextField) return field.getText() ?? '';
  return field instanceof PDFDropdown ? field.getSelected()[0] ?? '' : field.getOptions().join('\n');
}

/** Whether flatten draws `field` on a page of `exported` (page indices), finding a widget's page as flatten does. */
function isExported(srcDoc: PDFDocument, field: TextualField, exported: ReadonlySet<number>): boolean {
  const pages = srcDoc.getPages();
  return field.acroField.getWidgets().some((widget) => {
    const named = pages.findIndex(p => p.ref === widget.P());
    if (named >= 0) return exported.has(named);
    const ref = srcDoc.context.getObjectRef(widget.dict);
    const page = ref && srcDoc.findPageForAnnotationRef(ref);
    return !!page && exported.has(pages.indexOf(page));
  });
}

/**
 * Give every field that flatten is about to redraw, and whose value pdf-lib would print with a `?`, an appearance that
 * does not: Arabic in the Arabic font, a hyphen or space Helvetica lacks as the plain one. Record for `outDoc`'s warning
 * every character that will still be drawn as `?`. A field that needs no redraw keeps its own appearance, and one on no
 * page of `exported` is left alone: it is not in the file. A combed field (one character per cell) stays in Helvetica:
 * Arabic letters join.
 */
export async function prepareFieldAppearances(
  srcDoc: PDFDocument, form: PDFForm, outDoc: PDFDocument, exported: ReadonlySet<number>,
): Promise<void> {
  for (const field of form.getFields()) {
    if (!(field instanceof PDFTextField || field instanceof PDFDropdown || field instanceof PDFOptionList)) continue;
    if (!field.needsAppearancesUpdate()) continue;
    const text = shownText(field);
    if ([...text].every(isWinAnsi) || !isExported(srcDoc, field, exported)) continue;
    if (isArabicText(text) && !(field instanceof PDFTextField && field.isCombed())) {
      noteUndrawn(outDoc, text, await arabicCovers(srcDoc));
      await drawArabicValue(srcDoc, field);
    } else {
      noteUndrawn(outDoc, text);
      if (drawable(text) !== text) drawPlainValue(form, field);
    }
  }
}

/** pdf-lib's own appearance, except that its font measures and draws the {@link drawable} form of the value. */
function drawPlainValue(form: PDFForm, field: TextualField): void {
  const font = form.getDefaultFont();
  const standIn = Object.create(font) as PDFFont;
  standIn.widthOfTextAtSize = (text, size) => font.widthOfTextAtSize(drawable(text), size);
  standIn.encodeText = text => font.encodeText(drawable(text));
  field.updateAppearances(standIn);
}

/**
 * Build the appearance through pdf-lib's own provider, which sizes, wraps, aligns and turns the text and draws the
 * border. It knows one font, writes a line with one show operator and has no bidi, so it is handed a stand-in for the
 * Arabic font that measures as `drawArabicLine` does and returns a placeholder per line; each placeholder's show
 * operator is then replaced by the line's real segments, switching font between them.
 */
async function drawArabicValue(srcDoc: PDFDocument, field: TextualField): Promise<void> {
  const arFont = await getArabicFont(srcDoc);
  const latFont = await getLatinFont(srcDoc);
  const segs = await arabicSegmenter(srcDoc);
  const lines = new Map<unknown, string>();
  const standIn = Object.create(arFont) as PDFFont;
  standIn.widthOfTextAtSize = (text, size) => segs(text, size).reduce((sum, seg) => sum + seg.width, 0);
  // The builder sizes a line by the full height and centres it by the height above the baseline. Noto Naskh's own
  // metrics leave room above no letter uses, which pushed the baseline down until the field cut the letters' tails.
  standIn.heightAtSize = (size, options) => size * (options?.descender === false ? ARABIC_LINE.centre : ARABIC_LINE.full);
  standIn.encodeText = (text) => {
    const placeholder = PDFHexString.of('');
    lines.set(placeholder, text);
    return placeholder;
  };
  const withSegments = (ops: PDFOperator[]): PDFOperator[] => {
    let size = 0;
    return ops.flatMap((op) => {
      const { name, args } = op as unknown as { name: string; args?: unknown[] };
      if (name === 'Tf') size = (args as [unknown, PDFNumber])[1].asNumber();
      const text = lines.get(args?.[0]);
      if (text === undefined) return [op];
      return segs(text, size).flatMap((seg): PDFOperator[] => {
        if (seg.useLatin) return [setFontAndSize(latFont.name, size), showText(latFont.encodeText(seg.text))];
        const show = seg.shaped ? shapedShowOps(seg.hex, seg.shaped, size) : [showText(PDFHexString.of(seg.hex))];
        return [setFontAndSize(arFont.name, size), ...show];
      });
    });
  };
  // The default providers return the normal appearance alone, as a flat operator list.
  if (field instanceof PDFTextField) {
    field.updateAppearances(standIn, (f, w, font) => withSegments(defaultTextFieldAppearanceProvider(f, w, font) as PDFOperator[]));
  } else if (field instanceof PDFDropdown) {
    field.updateAppearances(standIn, (f, w, font) => withSegments(defaultDropdownAppearanceProvider(f, w, font) as PDFOperator[]));
  } else {
    field.updateAppearances(standIn, (f, w, font) => withSegments(defaultOptionListAppearanceProvider(f, w, font) as PDFOperator[]));
  }
  for (const widget of field.acroField.getWidgets()) {
    const stream = srcDoc.context.lookup(widget.getAppearances()?.normal, PDFStream);
    stream.dict.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('Font'), PDFDict)
      .set(PDFName.of(latFont.name), latFont.ref);
  }
}

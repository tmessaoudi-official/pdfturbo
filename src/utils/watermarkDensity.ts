/**
 * Where the copies of a watermark go.
 *
 * One function for the editor, the export preview (`watermarkPanel.drawOnCanvas`) and the file
 * (`exportPipeline.drawWatermarkOnPage`): each used to space its own copies, so the file did not
 * show what the editor did.
 */
export const MIN_WM_DENSITY = 1;
export const MAX_WM_DENSITY = 10;

/**
 * The centre of each copy's baseline on a page shown `width` × `height`, y down. Density is how many
 * copies fit along a side; copies never come closer than the text itself allows.
 */
export function watermarkTiles(
  textWidth: number, fontSize: number, width: number, height: number, density = 3,
): Array<{ x: number; y: number }> {
  const count = Math.max(MIN_WM_DENSITY, Math.min(MAX_WM_DENSITY, density));
  const stepX = Math.max(textWidth * 1.2, width / (count + 0.5));
  const stepY = Math.max(fontSize * 2.5, height / (count + 0.5));
  // The last copy sits exactly one step past the edge at a whole density; the hair of slack keeps rounding, which
  // differs between a zoomed canvas and the page in points, from deciding whether it is there.
  const endX = width + stepX * (1 + 1e-9), endY = height + stepY * (1 + 1e-9);
  const tiles: Array<{ x: number; y: number }> = [];
  for (let y = -(stepY / 2); y <= endY; y += stepY) {
    for (let x = -(stepX / 2); x <= endX; x += stepX) tiles.push({ x, y });
  }
  return tiles;
}

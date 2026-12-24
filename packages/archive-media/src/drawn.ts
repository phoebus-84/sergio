// An SVG is a document: what goes on from here is a picture of it.

/**
 * An SVG drawn as a PNG `width` px wide, with what it holds and nothing else: its links lead into itself, to the
 * web (which is not asked) or to data it carries, and it has no entities, or it
 * is refused. No script runs.
 */
export async function drawSvg(svg: Buffer, fit: { width: number }): Promise<Buffer> {
  const text = svg.toString("utf-8");
  const links = [...text.matchAll(/href\s*=\s*(["'])([\s\S]*?)\1/gi)].map(([, , link]) => link!.trim());
  if (/<!ENTITY/i.test(text) || !links.every((link) => link === "" || /^(?:#|data:|https?:)/i.test(link))) throw new Error("it names what is outside it");
  const { renderAsync } = await import("@resvg/resvg-js");
  return (await renderAsync(text, { fitTo: { mode: "width", value: fit.width }, font: { loadSystemFonts: false } })).asPng();
}

// What an SVG is written again as: what is drawn is this text, so nothing may be in it that was not judged.

import { describe, expect, it } from "vitest";
import { SaxesParser, type SaxesTagNS } from "saxes";
import { LIMITS, readSvg } from "../src/svg-reading.mjs";
import { fakePng } from "./support/pictures.js";

const svg = (inside: string, more = "") => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"${more}>${inside}</svg>`;
const read = (text: string, limits = {}) => { const got = readSvg(Buffer.from(text), { ...LIMITS, ...limits }); return { ...got, svg: Buffer.from(got.svg).toString("utf-8") }; };
/** The elements of a document, with their attributes, as another parser finds them. */
function elements(text: string): { name: string; attributes: Record<string, string> }[] {
  const found: { name: string; attributes: Record<string, string> }[] = [];
  const parser = new SaxesParser({ xmlns: true });
  parser.on("error", (error) => { throw error; });
  parser.on("opentag", (tag: SaxesTagNS) => { found.push({ name: tag.name, attributes: Object.fromEntries(Object.values(tag.attributes).map((one) => [one.name, one.value])) }); });
  parser.write(text).close();
  return found;
}
const data = (bytes: Buffer | string, type: string) => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
const why = (text: string, limits = {}) => { try { read(text, limits); return "read"; } catch (error) { return (error as { why?: string }).why; } };

describe("an SVG written again", () => {
  it("has the elements it had and no other: what is written as text stays text", () => {
    for (const text of ['&lt;image href="/etc/x.png"/&gt;', "&#60;image href='/etc/x.png'/&#62;", '<![CDATA[<image href="/etc/x.png"/>]]>', "a ]]&gt; &amp;lt;image/&amp;gt;"]) {
      const got = read(svg(`<text>${text}</text>`));
      expect(elements(got.svg).map(({ name }) => name), text).toEqual(["svg", "text"]);
    }
    expect(read(svg("<text>&amp;lt;b&amp;gt; &lt; &amp;</text>")).svg).toBe(svg("<text>&#38;lt;b&#38;gt; &#60; &#38;</text>"));
  });

  it("has the attributes it had and no other: a quote in a value stays in it", () => {
    for (const value of ['a&quot; href=&quot;/etc/x.png', "a' href='/etc/x.png", "a&#34;/&gt;&lt;image href=&#34;/etc/x.png", "a&#10;b&#9;c&#13;d", "&amp;quot;"]) {
      const [, image] = elements(read(svg(`<image id="${value}"/>`)).svg);
      const [, was] = elements(svg(`<image id="${value}"/>`));
      expect(image, value).toEqual(was);
      expect(Object.keys(image!.attributes)).toEqual(["id"]);
    }
  });

  it("carries a picture under the type its bytes are, however its address is written, and says what it leaves out", () => {
    const png = fakePng(4), base64 = png.toString("base64");
    const link = (address: string) => elements(read(svg(`<image href="${address}"/>`)).svg)[1]!.attributes.href;
    for (const address of [data(png, "image/png"), data(png, "text/plain"), `data:image/png;charset=x;base64,${base64}`, `data:image/png;base64,${encodeURIComponent(base64)}`, `data:image/png;base64,${base64.replace(/(.{20})/g, "$1&#10; ")}`]) {
      expect(link(address), address.slice(0, 40)).toBe(data(png, "image/png"));
    }
    const got = read(svg('<image href="https://museum.example/1.png"/><image href="data:image/avif;base64,AAAA"/><image href="http://museum.example/2.png"/><a href="https://museum.example"/><feImage href="data:,%zz"/>'));
    expect(got.leftOut).toEqual({ web: 2, unknown: 2 });
    expect(elements(got.svg).every(({ attributes }) => !("href" in attributes))).toBe(true);
    expect(read(svg("")).leftOut).toEqual({ web: 0, unknown: 0 });
  });

  it("counts the pixels of what it carries with those of what that carries", () => {
    const picture = `<image href="${data(fakePng(30), "image/png")}"/>`;
    const inner = `<image href="${data(svg(picture), "image/svg+xml")}"/>`;
    expect(why(svg(picture + inner), { pixels: 1800 })).toBe("read");
    expect(why(svg(picture + inner), { pixels: 1799 })).toBe("too-many-pixels");
    expect(why(svg(inner + inner), { pixels: 1799 })).toBe("too-many-pixels");
  });

  it("is refused past each of its limits, by that limit's name", () => {
    const deep = (n: number) => "<g>".repeat(n) + "</g>".repeat(n);
    expect([why(svg(deep(LIMITS.depth - 1))), why(svg(deep(LIMITS.depth)))]).toEqual(["read", "too-deep"]);
    const wide = (n: number) => `<g ${Array.from({ length: n }, (_, i) => `a${i}="x"`).join(" ")}/>`;
    expect([why(svg(wide(LIMITS.attributes))), why(svg(wide(LIMITS.attributes + 1)))]).toEqual(["read", "too-many-attributes"]);
    expect([why(svg("<g/>".repeat(9)), { elements: 10 }), why(svg("<g/>".repeat(10)), { elements: 10 })]).toEqual(["read", "too-many-elements"]);
    expect(why(svg(`<image href="${data(svg("<g/>".repeat(8)), "image/svg+xml")}"/>`), { elements: 10 })).toBe("too-many-elements");
    expect(why(svg('<image href="/etc/x.png"/>'))).toBe("names-a-file");
    expect(why(svg("<g>"))).toBe("not-xml");
    expect(why(`<!DOCTYPE svg [<!ENTITY a "&b;">]>${svg("")}`)).toBe("entities");
  });
});

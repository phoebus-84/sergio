// An SVG read as XML and written again with what may be drawn, so that what is
// drawn is what was read here: no doctype, no entity, no comment, and of its
// links those that lead into itself and the pictures it carries, each of them
// known by its bytes and counted.

import { setImmediate as pause } from "node:timers/promises";
import { SaxesParser, type SaxesTagNS } from "saxes";
import { sizeOf } from "./image-size.js";

/** The entities an SVG may name, and how long each may be: drawing programs write a dozen, the names of their namespaces. */
const MAX_ENTITIES = 100;
const MAX_ENTITY = 1000;
/** What all their uses may add to the text. */
const MAX_ENTITIES_ADD = 1024 * 1024;
/** What is read between two pauses, so that what else this process does goes on. */
const PIECE = 256 * 1024;
/** The elements whose link is a file that is drawn. Any other's loads nothing. */
const LOADS = new Set(["image", "feimage"]);
const PREDEFINED = new Set(["lt", "gt", "amp", "quot", "apos"]);

const escaped = (text: string) => text.replace(/[&<>]/g, (char) => `&#${char.charCodeAt(0)};`);
/** A value of an attribute, where a line's end and a tab would be read as a space. */
const quoted = (text: string) => text.replace(/[&<>"\t\n\r]/g, (char) => `&#${char.charCodeAt(0)};`);

/** The entities a doctype declares, each its own plain text. Any other kind is refused. */
function entitiesOf(doctype: string): Map<string, string> {
  const declared = [...doctype.matchAll(/<!ENTITY\s+([^\s%"'<>&;]+)\s+(?:"([^"]*)"|'([^']*)')\s*>/g)].map(([, name, double, single]) => [name!, double ?? single!] as const);
  const all = doctype.match(/<!ENTITY/g)?.length ?? 0;
  if (all > MAX_ENTITIES || declared.length !== all || declared.some(([, value]) => value.length > MAX_ENTITY || /[<&%]/.test(value))) throw new Error("it has entities that are not plain text, or too many");
  return new Map(declared.filter(([name]) => !PREDEFINED.has(name)));
}

/** The bytes a `data:` address carries, or null when it is not one. */
function carried(address: string): Buffer | null {
  const [, how, payload] = /^data:([^,]*),([\s\S]*)$/i.exec(address) ?? [];
  if (payload === undefined) return null;
  if (/;\s*base64\s*$/i.test(how!)) return Buffer.from(payload, "base64");
  try { return Buffer.from(decodeURIComponent(payload)); } catch { return null; }
}

class Reading {
  readonly parser = new SaxesParser({ xmlns: true });
  private readonly out: string[] = [];

  /** `left`: the pixels its pictures may still have, one count for an SVG and those it carries. `depth`: how many it is inside. */
  constructor(private readonly text: string, private readonly left: { pixels: number }, private readonly depth = 0) {
    const { parser } = this;
    parser.on("error", (error) => { throw error; });
    parser.on("doctype", (doctype) => this.declare(entitiesOf(doctype)));
    parser.on("opentag", (tag) => this.open(tag));
    parser.on("closetag", ({ name, isSelfClosing }) => { if (!isSelfClosing) this.out.push(`</${name}>`); });
    parser.on("text", (text) => { this.out.push(escaped(text)); });
    parser.on("cdata", (text) => { this.out.push(escaped(text)); });
  }

  done(): string {
    this.parser.close();
    return this.out.join("");
  }

  whole(): string {
    this.parser.write(this.text);
    return this.done();
  }

  private declare(entities: Map<string, string>): void {
    if (entities.size === 0) return;
    let added = 0;
    for (const [, name] of this.text.matchAll(/&([^\s&;#]+);/g)) added += entities.get(name!)?.length ?? 0;
    if (added > MAX_ENTITIES_ADD) throw new Error("its entities come to too much text");
    for (const [name, value] of entities) Object.defineProperty(this.parser.ENTITIES, name, { value, enumerable: true, configurable: true, writable: true });
  }

  private open({ name, local, attributes, isSelfClosing }: SaxesTagNS): void {
    const kept = Object.values(attributes).flatMap((one) => {
      const value = one.local === "href" ? this.link(local.toLowerCase(), one.value.trim()) : one.name === "xml:base" ? null : one.value;
      return value === null ? [] : [` ${one.name}="${quoted(value)}"`];
    });
    this.out.push(`<${name}${kept.join("")}${isSelfClosing ? "/" : ""}>`);
  }

  /** A link as it goes on, or null when it is left out: it would load nothing. */
  private link(element: string, link: string): string | null {
    if (link.startsWith("#")) return link;
    // What it leads to is not asked: a page's link, a picture on the web.
    if (!LOADS.has(element) || link === "" || /^https?:/i.test(link)) return null;
    if (!/^data:/i.test(link)) throw new Error("it names a file, which is outside it, whether or not it is there");
    const bytes = carried(link);
    if (!bytes) return null;
    const size = sizeOf(bytes);
    if (size) {
      this.left.pixels -= size.width * size.height;
      if (this.left.pixels < 0) throw new Error("the pictures it carries have more pixels than are drawn");
      return `data:${size.mime};base64,${bytes.toString("base64")}`;
    }
    // An SVG in it is read as it is; what one carries inside that is not drawn.
    const inner = bytes.toString("utf-8");
    if (this.depth > 1 || !/^\uFEFF?\s*</.test(inner)) return null;
    return `data:image/svg+xml;base64,${Buffer.from(new Reading(inner, this.left, this.depth + 1).whole()).toString("base64")}`;
  }
}

/** The SVG as it may be drawn, its pictures of `maxPixels` at most all together. Rejects when it is not XML, or holds what may not be. */
export async function readSvg(text: string, maxPixels: number): Promise<string> {
  const reading = new Reading(text, { pixels: maxPixels });
  for (let at = 0; at < text.length; at += PIECE) {
    if (at > 0) await pause();
    reading.parser.write(text.slice(at, at + PIECE));
  }
  return reading.done();
}

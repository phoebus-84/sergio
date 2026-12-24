// An SVG read as XML and written again with what may be drawn, so that what is
// drawn is what was read here: no doctype, no entity, no comment, and of its
// links those that lead into itself and the pictures it carries, each of them
// known by its bytes and counted. Plain JavaScript, loaded by the process that
// draws (draw-child.mjs): nothing of an SVG is read in the one that asks.

import { SaxesParser } from "saxes";
import { sizeOf } from "./picture-size.mjs";

/**
 * What is read of one SVG, those it carries counted with it.
 *
 * `depth`: drawing programs nest groups some tens deep. `attributes`, of one
 * element: an Inkscape root has some forty. `elements`: what the renderer takes.
 * `pixels`, of the pictures it carries: 256 MiB of them. `entities`, each of
 * `entity` characters at most: drawing programs write a dozen, the names of
 * their namespaces; `entitiesAdd` is what all their uses may add.
 */
export const LIMITS = Object.freeze({ depth: 256, attributes: 500, elements: 1_000_000, pixels: 64 * 1024 * 1024, entities: 100, entity: 1000, entitiesAdd: 1024 * 1024 });

/** Why an SVG is not drawn, by a word the process that asks has a sentence for: nothing of what it holds is said. */
export class Refused extends Error {
  /** @param {string} why */
  constructor(why) {
    super(why);
    this.why = why;
  }
}

/** The elements whose link is a file that is drawn. Any other's loads nothing. */
const LOADS = new Set(["image", "feimage"]);
const PREDEFINED = new Set(["lt", "gt", "amp", "quot", "apos"]);
/** What is given to the parser at once, and written out at once. */
const PIECE = 64 * 1024;

/** @param {string} text */
const escaped = (text) => text.replace(/[&<>]/g, (char) => `&#${char.charCodeAt(0)};`);
/** A value of an attribute, where a line's end and a tab would be read as a space. @param {string} text */
const quoted = (text) => text.replace(/[&<>"\t\n\r]/g, (char) => `&#${char.charCodeAt(0)};`);

/** The bytes a `data:` address carries, or null when they cannot be told. @param {string} address */
function carried(address) {
  const comma = address.indexOf(",");
  if (comma < 0) return null;
  const payload = address.slice(comma + 1);
  if (/;\s*base64\s*$/i.test(address.slice(0, comma))) return Buffer.from(payload.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))), "base64");
  try { return Buffer.from(decodeURIComponent(payload)); } catch { return null; }
}

/** @typedef {{ pixels: number; elements: number; entities: number; web: number; unknown: number }} Count */

class Reading {
  /**
   * @param {Buffer} bytes
   * @param {typeof LIMITS} limits
   * @param {Count} count what is left, and what was left out, of an SVG and those it carries
   * @param {number} inside how many it is inside
   */
  constructor(bytes, limits, count, inside = 0) {
    this.bytes = bytes;
    this.limits = limits;
    this.count = count;
    this.inside = inside;
    this.depth = 0;
    this.attributes = 0;
    this.text = "";
    /** @type {Buffer[]} */
    this.out = [];
    const parser = this.parser = new SaxesParser({ xmlns: true });
    parser.on("error", () => { throw new Refused("not-xml"); });
    parser.on("doctype", (doctype) => this.declare(doctype));
    parser.on("opentagstart", () => {
      this.attributes = 0;
      if (++this.depth > limits.depth) throw new Refused("too-deep");
      if (--count.elements < 0) throw new Refused("too-many-elements");
    });
    parser.on("attribute", () => { if (++this.attributes > limits.attributes) throw new Refused("too-many-attributes"); });
    parser.on("opentag", (tag) => this.open(tag));
    parser.on("closetag", ({ name, isSelfClosing }) => { this.depth--; if (!isSelfClosing) this.write(`</${name}>`); });
    parser.on("text", (text) => this.write(escaped(text)));
    parser.on("cdata", (text) => this.write(escaped(text)));
  }

  read() {
    const decoder = new TextDecoder("utf-8");
    for (let at = 0; at < this.bytes.length; at += PIECE) this.parser.write(decoder.decode(this.bytes.subarray(at, at + PIECE), { stream: true }));
    this.parser.write(decoder.decode()).close();
    this.out.push(Buffer.from(this.text));
    return Buffer.concat(this.out);
  }

  /** @param {string} text */
  write(text) {
    this.text += text;
    if (this.text.length < PIECE) return;
    this.out.push(Buffer.from(this.text));
    this.text = "";
  }

  /** The entities a doctype declares, each its own plain text. Any other kind is refused. @param {string} doctype */
  declare(doctype) {
    const { limits, count, parser } = this;
    const declared = [...doctype.matchAll(/<!ENTITY\s+([^\s%"'<>&;]+)\s+(?:"([^"]*)"|'([^']*)')\s*>/g)].map(([, name, double, single]) => /** @type {const} */ ([name, double ?? single]));
    const all = doctype.match(/<!ENTITY/g)?.length ?? 0;
    if (all > limits.entities || declared.length !== all || declared.some(([, value]) => value.length > limits.entity || /[<&%]/.test(value))) throw new Refused("entities");
    for (const [name, value] of declared) {
      if (PREDEFINED.has(name)) continue;
      const get = () => {
        count.entities -= value.length;
        if (count.entities < 0) throw new Refused("entities");
        return value;
      };
      Object.defineProperty(parser.ENTITIES, name, { get, enumerable: true, configurable: true });
    }
  }

  /** @param {import("saxes").SaxesTagNS} tag */
  open({ name, local, attributes, isSelfClosing }) {
    let text = `<${name}`;
    for (const one of Object.values(attributes)) {
      if (one.name === "xml:base") continue;
      const value = one.local === "href" ? this.link(local.toLowerCase(), one.value.trim()) : one.value;
      if (value !== null) text += ` ${one.name}="${quoted(value)}"`;
    }
    this.write(`${text}${isSelfClosing ? "/" : ""}>`);
  }

  /** A link as it goes on, or null when it is left out. @param {string} element @param {string} link */
  link(element, link) {
    if (link.startsWith("#")) return link;
    if (!LOADS.has(element) || link === "") return null; // It loads nothing: a page's link.
    if (/^https?:/i.test(link)) {
      this.count.web++; // It is not asked.
      return null;
    }
    if (!/^data:/i.test(link)) throw new Refused("names-a-file");
    const picture = this.picture(carried(link));
    if (picture === null) this.count.unknown++;
    return picture;
  }

  /** A picture it carries, by its bytes, or null when they are of no kind that is drawn. @param {Buffer | null} bytes */
  picture(bytes) {
    if (!bytes) return null;
    const size = sizeOf(bytes);
    if (size) {
      this.count.pixels -= size.width * size.height;
      if (this.count.pixels < 0) throw new Refused("too-many-pixels");
      return size.mime === "image/tiff" ? null : `data:${size.mime};base64,${bytes.toString("base64")}`;
    }
    // An SVG in it is read as it is; what one carries inside that is not drawn.
    if (this.inside > 1 || !/^(?:\xEF\xBB\xBF)?\s*</.test(bytes.toString("latin1", 0, 100))) return null;
    return `data:image/svg+xml;base64,${new Reading(bytes, this.limits, this.count, this.inside + 1).read().toString("base64")}`;
  }
}

/**
 * The SVG as it may be drawn, and how many of its pictures were left out: `web`,
 * at an address that is not asked; `unknown`, of no kind that is drawn. Throws a
 * Refused when it is not XML, or holds what may not be.
 * @param {Buffer} bytes
 * @param {typeof LIMITS} limits
 */
export function readSvg(bytes, limits = LIMITS) {
  const count = { pixels: limits.pixels, elements: limits.elements, entities: limits.entitiesAdd, web: 0, unknown: 0 };
  const svg = new Reading(bytes, limits, count).read();
  return { svg, leftOut: { web: count.web, unknown: count.unknown } };
}

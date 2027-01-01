// ---------------------------------------------------------------------------
// The text of a settings.yaml with `sheet.approval` set, or taken away (ADR-0140)
// ---------------------------------------------------------------------------
// The rest of the file is other people's: every other byte stays as it was where
// it can, and where it cannot the document is written anew with its comments.
// What is made is read again, and says what it said but for this one value.
// ---------------------------------------------------------------------------

import { Document, isMap, isScalar, parseDocument, type Pair, type YAMLMap } from "yaml";
import { readsSettings } from "@studio/contracts/src/budget-said.mjs";
import { canonicalJson } from "@studio/contracts/src/receipt.mjs";
import { sheetApprovalOfFiles } from "@studio/contracts/src/sheet-reviews.mjs";

type Approval = "review" | "auto" | null;
type Mapping = Record<string, unknown>;

const isMapping = (value: unknown): value is Mapping => value !== null && typeof value === "object" && !Array.isArray(value);
const under = (map: YAMLMap, name: string): Pair | undefined => map.items.find((one) => isScalar(one.key) && one.key.value === name);
const startOf = (node: unknown): number | undefined => (isScalar(node) ? node.range?.[0] : undefined);

/** The text so changed; null where another value of the file is said by this one (`*name`), and would go or change with it. `source` parses, to a mapping or to nothing, whose `sheet` is a mapping or nothing. */
export function withSheetApproval(source: string, approval: Approval): string | null {
  const before = (parseDocument(source).toJS() ?? {}) as Mapping;
  const { approval: _was, ...rest } = isMapping(before.sheet) ? before.sheet : {} as Mapping;
  const sheet = approval === null ? rest : { ...rest, approval };
  const { sheet: _sheet, ...others } = before;
  const wanted = canonicalJson(Object.keys(sheet).length === 0 ? others : { ...others, sheet });
  const says = (text: string | null): boolean => {
    if (text === null) return false;
    try {
      const read = parseDocument(text);
      if (read.errors.length > 0 || canonicalJson(read.toJS() ?? {}) !== wanted) return false;
      // And as the policy is read: one that says nothing leaves it to the level above.
      const { approval: said, from, why } = sheetApprovalOfFiles([0], readsSettings() ?? ((each: string) => parseDocument(each).toJS() as unknown), () => text);
      return why === null && (approval === null ? from === null : said === approval);
    } catch {
      return false; // a name that nothing has any more
    }
  };
  for (const way of [inPlace, anew, commentsAlone]) {
    const text = way(source, approval);
    if (says(text)) return text;
  }
  return null;
}

/** With no other byte changed; null where it cannot be done so. */
function inPlace(source: string, approval: Approval): string | null {
  const top = parseDocument(source).contents;
  const added = approval === null ? source : `${source}${source === "" || source.endsWith("\n") ? "" : "\n"}sheet:\n  approval: ${approval}\n`;
  if (top === null) return added;
  if (!isMap(top) || top.flow) return null;
  const pair = under(top, "sheet");
  if (!pair) return added;
  const sheet = pair.value;
  if (!isMap(sheet)) return null;
  const said = under(sheet, "approval");
  const line = (at: number): number => source.lastIndexOf("\n", at - 1) + 1;
  if (!said) {
    const first = startOf(sheet.items[0]?.key);
    if (approval === null) return source;
    return sheet.flow || first === undefined ? null : `${source.slice(0, first)}approval: ${approval}\n${source.slice(line(first), first)}${source.slice(first)}`;
  }
  const [start, end] = (isScalar(said.value) && said.value.range) || [];
  if (start === undefined || end === undefined) return null;
  if (approval !== null) return source.slice(0, start) + approval + source.slice(end);
  const from = startOf(sheet.items.length === 1 ? pair.key : said.key);
  if (from === undefined || (sheet.flow && sheet.items.length > 1)) return null;
  const next = source.indexOf("\n", end);
  return source.slice(0, line(from)) + (next < 0 ? "" : source.slice(next + 1));
}

/** The document written again, its comments with it. */
function anew(source: string, approval: Approval): string | null {
  const read = parseDocument(source);
  const document = isMap(read.contents) ? read : new Document({});
  if (document !== read) document.commentBefore = read.commentBefore;
  try {
    const sheet = document.get("sheet");
    if (approval === null) {
      if (isMap(sheet)) sheet.delete("approval");
      if (!isMap(sheet) || sheet.items.length === 0) document.delete("sheet");
    } else if (isMap(sheet)) sheet.set("approval", approval);
    else document.set("sheet", document.createNode({ approval }));
    return document.toString();
  } catch {
    return null;
  }
}

/** Where nothing else is said: the lines that are comments, so that the file declares nothing. */
const commentsAlone = (source: string): string =>
  source.split(/(?<=\n)/).filter((line) => /^\s*(#.*)?$/.test(line.replace(/\r?\n$/, ""))).join("");

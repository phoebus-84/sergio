// Which tools ask a model, found in what their code calls (ADR-0092).
//
// The whole program is read by the TypeScript compiler. Every object with a
// name, parameters and an `execute` is a tool; from its `execute` this follows
// each function, class and value of the studio and of the integrations it
// names, and says what of these it comes to:
//
// - a paid or an included call (`paidCall`, `includedCall`, an integration's
//   `money.paid`);
// - a POST with `fetch` to anything but the gateway: the voice worker, or a
//   provider spoken to by hand;
// - a call that is waited for, into a package that runs models (MODEL_PACKAGES),
//   but for those in ASKS_NOTHING.
//
// What it cannot see: a model reached any other way, as a program started here
// or on a rented machine.

import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url)).split(sep).join("/");
const MODEL_PACKAGES = /^packages\/(fal-media|comfyui|comfyui-speech|elevenlabs|codex-image|worldlabs-atlas|media-index)\//;

/** Calls into those packages that ask no model for work: they look, send or bring a file, or keep an index. */
const ASKS_NOTHING = new Set([
  "fal-media.uploadFile", "fal-media.lookup",
  "comfyui.serverInfo", "comfyui.probeWorkflow", "comfyui-speech.probeSpeech",
  "worldlabs-atlas.uploadFile", "worldlabs-atlas.download", "worldlabs-atlas.getOperation", "worldlabs-atlas.cancelOperation",
  "media-index.load", "media-index.write", "media-index.remove", "media-index.release", "media-index.giveWay", "media-index.withPauses",
  // Compare vectors that are there already.
  "media-index.like", "media-index.mostDifferent",
  // Which instants of a film to look at: read from its length and its cuts.
  "media-index.momentsOf",
]);

/** The doors by which a unit's budget is reserved, by their names in the studio's code; an integration's are `money.paid` and `rented.run`. */
const MONEY = new Set(["paidCall", "withSpend", "reserveSpend", "runRented"]);

/** The tools of the program that starts at `entries` (the studio's extension when none), each with the calls that ask a model. */
export const askingTools = (entries?: readonly string[]): Map<string, string[]> => toolsThat("ask", entries);

/** The same tools, each with the calls that reserve money, a machine rented among them, and the POSTs by hand, which the calls that ask a model do not say. */
export const payingTools = (entries?: readonly string[]): Map<string, string[]> => toolsThat("pay", entries);

function toolsThat(what: "ask" | "pay", entries: readonly string[] = [join(ROOT, "studio/agent/extensions/index.ts")]): Map<string, string[]> {
  const configured = ts.getParsedCommandLineOfConfigFile(join(ROOT, "studio/agent/tsconfig.json"), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined })!;
  // The studio's own packages by their sources: their built types have no bodies to follow.
  const paths = Object.fromEntries(["episode", "film", "cast", "style"].map((name) => [`@studio/${name}`, [join(ROOT, `studio/${name}/src/index.ts`)]]));
  const program = ts.createProgram([...entries], { ...configured.options, noEmit: true, paths });
  const checker = program.getTypeChecker();
  const place = (node: ts.Node): string => node.getSourceFile().fileName.replace(ROOT, "");
  const followed = (node: ts.Node): boolean => /^(studio|integrations)\//.test(place(node)) && !/\.d\.m?ts$/.test(place(node)) && !place(node).includes("node_modules/");

  const asksOf = (call: ts.CallExpression): string | null => {
    const { expression } = call;
    const name = ts.isPropertyAccessExpression(expression) ? expression.name.text : ts.isIdentifier(expression) ? expression.text : "";
    if (what === "pay") {
      if (MONEY.has(name)) return name;
      // An integration's doors, by whose method it is and not by how it was come to: taken out of the service, held under another name, or maybe there.
      const method = checker.getResolvedSignature(call)?.declaration;
      const of = method && ts.isMethodSignature(method) && ts.isInterfaceDeclaration(method.parent) ? `${method.parent.name.text}.${method.name.getText()}` : "";
      if (of === "MoneyService.paid") return "money.paid";
      if (of === "RentedService.run") return "rented.run";
    }
    if (what === "ask" && (name === "paidCall" || name === "includedCall")) return name;
    if (what === "ask" && name === "paid" && place(call).startsWith("integrations/")) return "money.paid";
    if (name === "fetch" && call.arguments[1] && /method:\s*["']POST["']/.test(call.arguments[1].getText())) {
      const address = call.arguments[0]!.getText();
      return /gatewayUrl|^[`"']\/api\//.test(address) ? null : `POST ${address}`;
    }
    if (what === "pay") return null;
    const signature = checker.getResolvedSignature(call);
    const from = signature?.declaration && MODEL_PACKAGES.exec(place(signature.declaration));
    if (!from || !checker.typeToString(signature.getReturnType()).startsWith("Promise<")) return null;
    const asked = `${from[1]}.${name}`;
    return ASKS_NOTHING.has(asked) ? null : asked;
  };

  const askedFrom = (start: ts.Node): string[] => {
    const seen = new Set<ts.Node>();
    const asked = new Set<string>();
    const next = [start];
    while (next.length > 0) {
      const at = next.pop()!;
      if (seen.has(at)) continue;
      seen.add(at);
      const visit = (node: ts.Node): void => {
        if (ts.isTypeNode(node)) return;
        if (ts.isCallExpression(node)) {
          const asks = asksOf(node);
          if (asks) asked.add(asks);
        }
        if (ts.isIdentifier(node)) {
          let symbol = checker.getSymbolAtLocation(node);
          if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
          for (const declared of symbol?.declarations ?? []) {
            if (followed(declared) && (ts.isFunctionLike(declared) || ts.isVariableDeclaration(declared) || ts.isClassDeclaration(declared) || ts.isPropertyAssignment(declared))) next.push(declared);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(at);
    }
    return [...asked].sort();
  };

  const tools = new Map<string, string[]>();
  for (const source of program.getSourceFiles()) {
    if (!followed(source)) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isObjectLiteralExpression(node)) {
        const field = (name: string) => node.properties.find((p) => p.name && ts.isIdentifier(p.name) && p.name.text === name);
        const [name, execute] = [field("name"), field("execute")];
        if (name && execute && field("parameters")) {
          const type = checker.getTypeAtLocation(ts.isPropertyAssignment(name) ? name.initializer : name);
          // A name known only when it runs is the host's, passing on an integration's tool, which is found where it is written.
          if (type.isStringLiteral()) tools.set(type.value, askedFrom(execute));
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return tools;
}

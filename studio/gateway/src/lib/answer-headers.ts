// What every answer of the gateway says of its own type, in one place.
//
// The gateway serves files somebody else wrote: a library's texts, pictures
// and pages, what a provider made. A browser shows one opened by its address
// as a page of the gateway's own origin, so a file is a picture, a sound, a
// text or bytes there, and never a page or a script. A route says the type its
// file has, as it did; what is sent is held to this, whichever route it was:
//
// - every answer says `X-Content-Type-Options: nosniff`: its type is the one
//   said, and is not guessed from its bytes;
// - a type a browser runs (HTML, XML, a script) is sent as the text it is;
// - a type this list does not know is sent as bytes;
// - an SVG stays a picture, with a policy under which it draws itself, its
//   own styles and the pictures inside it, and runs and asks for nothing.

import type { FastifyInstance } from "fastify";

/** Types sent as they are: what a page draws or plays, texts and data a browser only shows, and files it only keeps. */
const SENT_AS_IT_IS = [
  /^(?:image|audio|video|font|model)\/[a-z0-9.+-]+$/,
  /^text\/(?:plain|markdown|yaml|x-yaml|csv|vtt|css|event-stream|x-strudel)$/,
  /^application\/(?:json|jsonl|x-ndjson|yaml|x-yaml|pdf|zip|gzip|ogg|x-blender|octet-stream|x-subrip|vnd\.apple\.mpegurl|x-mpegurl)$/,
];

/** Texts a browser runs, or reads for something it runs: HTML, XML and what is written in it, scripts. */
const RUN_BY_A_BROWSER = /(?:html|xml|xslt?|(?:java|ecma|live|j)script)$/;

/** The policy of an SVG opened by itself. A picture in a page is drawn as it was. */
export const SVG_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox";

/** The type an answer is sent with, for the one its route says. */
export function sentType(said: string): string {
  const type = said.split(";")[0]!.trim().toLowerCase();
  if (type === "image/svg+xml") return said;
  // Before the pictures and models: one written in XML is a document, and only SVG is shown.
  if (RUN_BY_A_BROWSER.test(type)) return "text/plain; charset=utf-8";
  if (SENT_AS_IT_IS.some((known) => known.test(type))) return said;
  return type.startsWith("text/") ? "text/plain; charset=utf-8" : "application/octet-stream";
}

/** Hold every answer to the rule. Registered before any other hook, so that an answer given by one is held too. */
export function registerAnswerHeaders(app: FastifyInstance): void {
  app.addHook("onRequest", async (_request, reply) => {
    void reply.header("X-Content-Type-Options", "nosniff");
  });
  app.addHook("onSend", async (_request, reply, payload) => {
    const said = reply.getHeader("content-type");
    // No type is said of no body: a 204, a 304.
    if (said === undefined && (payload === undefined || payload === null || payload === "")) return payload;
    const type = sentType(said === undefined ? "application/octet-stream" : String(said));
    if (type !== said) void reply.header("Content-Type", type);
    if (/^image\/svg\+xml/i.test(type)) void reply.header("Content-Security-Policy", SVG_POLICY);
    return payload;
  });
}

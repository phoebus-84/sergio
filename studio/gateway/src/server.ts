import Fastify from "fastify";
import { guardedNames } from "@studio/contracts/src/guarded-names.mjs";
import fastifyWebsocket from "@fastify/websocket";
import fastifyCors from "@fastify/cors";
import type { Config } from "./config/schema.js";
import { registerRoutes } from "./routes/index.js";
import { EventStreamManager, createEvent, type EventBus } from "./events/bus.js";
import { PiProcessManager } from "./rpc/process-manager.js";
import { ClaudeSessionManager, agentEnvFile, resolveRepoRoot } from "./rpc/claude-manager.js";
import { CodexSessionManager } from "./rpc/codex-manager.js";
import { agentGatewayUrl, type AgentGateway } from "./rpc/client.js";
import { agentBackendFrom, type AgentSessionManager } from "./rpc/agent-sessions.js";
import { registerRequestKeys } from "./requests/keys.js";
import { registerOneAnswer } from "./requests/one-answer.js";
import { registerPersonWrites } from "./journal/person-writes.js";
import { TurnKeeper, type TurnFiles } from "./rpc/turn-files.js";
import { WorkspaceWatcher } from "./events/watcher.js";
import { registerEditorRoutes, registerChannelFileRoutes, registerSeriesFileRoutes } from "./routes/editor.js";
import { registerReviewRoutes } from "./routes/reviews.js";
import fastifyStatic from "@fastify/static";
import fastifyMultipart from "@fastify/multipart";
import { registerUnreadGuard, registerWorkspaceFileRoutes } from "./routes/workspace-files.js";
import { proxyUrl, registerMediaRoutes } from "./routes/media.js";
import { MediaMeasures } from "./workspace/media-measures.js";
import { MediaProxies } from "./workspace/media-proxies.js";
import { registerAssetRoutes } from "./routes/assets.js";
import { registerBudgetRoutes } from "./routes/budget.js";
import { registerEpisodeCutRoutes } from "./routes/cuts.js";
import { registerFilmRoutes } from "./routes/films.js";
import { registerFootageRoutes } from "./routes/footage.js";
import { registerSourceRoutes } from "./routes/sources.js";
import { registerStyleRoutes } from "./routes/styles.js";
import { registerLibraryCreationRoutes } from "./routes/library-units.js";
import { registerSeriesRoutes } from "./routes/series.js";
import { registerSheetApprovalRoutes } from "./routes/sheet-approval.js";
import { sweepUnfinished } from "./workspace/create-units.js";
import { JournalReader } from "./journal/reader.js";
import { registerResearchRoutes } from "./routes/research.js";
import { registerMusicRoutes } from "./routes/music.js";
import { registerAgentSessionRoutes } from "./routes/agent-session.js";
import { registerAgentRunRoutes } from "./routes/agent-run.js";
import { registerSectionRoutes } from "./routes/sections.js";
import { registerJournalAsideRoute } from "./routes/journal-aside.js";
import { registerSpaceRoutes } from "./routes/space.js";
import { LOCK_TTL_MS } from "@studio/contracts/src/lock-file.mjs";
import { sayLeftFreeing } from "@studio/contracts/src/unit-space.mjs";
import { registerCharacterRoutes } from "./routes/characters.js";
import { registerPlaceRoutes } from "./routes/level-places.js";
import { registerArchiveRoutes } from "./routes/archives.js";
import { Previews, previewsDir } from "./previews/previews.js";
import { registerModelRoutes } from "./routes/models.js";
import { keyReplacedSaid, noticeKey } from "@studio/runtime";
import { registerPersonRoutes } from "./routes/person.js";
import { registerToolRunRoutes } from "./routes/tool-runs.js";
import { registerGenerationRoutes } from "./routes/generations.js";
import { moneyOfRun } from "./generations/spends.js";
import { ToolRuns } from "./tools/tool-runs.js";
import { RunChoiceFile, runChoiceFilePath } from "./rpc/run-choice.js";
import { SessionFeed, SessionRecord, unitKeyOf } from "./agent/session-record.js";
import * as path from "node:path";
import { existsSync, chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { registerOpenApiRoute } from "./contract/index.js";
import { registerErrorHandler } from "./errors/middleware.js";
import { gatewayLoggerOptions } from "./logging/index.js";
import { createAuthMiddleware, createCredentialMatcher } from "./auth/middleware.js";
import { createLibrarySigner } from "./auth/library-signature.js";
import { registerAnswerHeaders } from "./lib/answer-headers.js";
import { registerLibraryMount } from "./routes/library.js";
import { KeptHealth } from "./health/kept.js";
import { registerProviderKeyRoutes, type ProviderKeyOptions } from "./health/provider-keys.js";
import { configuredHostNames, hostAllowed } from "./auth/host.js";
import { ErrorCode, GatewayError, refuse, refuseMisshapenCorrelation, refusalAsSent, withoutPlaces } from "./errors/index.js";
import { resolveOperatorKey } from "./auth/token.js";
import { OPERATOR_KEY_ENV } from "@studio/contracts/src/operator-key.mjs";
import { createRuntimeClient, type RuntimeClient } from "./runtime/client.js";
import type { WorkspaceService } from "./workspace/service.js";
import { FixtureWorkspaceService } from "./workspace/fixture-service.js";
import { FileSystemWorkspaceService } from "./workspace/filesystem-service.js";
import { registerUnitAddressGuard } from "./workspace/unit-address.js";

/**
 * The largest request body a route takes unless it says otherwise, in bytes:
 * Fastify's own default, written here on purpose. A body is read before the
 * token is checked, so this is what any caller, without a token, can make the
 * gateway buffer. The two routes that write a file's text take more
 * (`FILE_BODY_LIMIT` in lib/text-limit.ts). A larger body is answered
 * 413 with the refusing route's limit in `details.limit`.
 */
export const DEFAULT_BODY_LIMIT = 1024 * 1024;

/**
 * The headers of the gateway's own answers that a page of another origin may
 * read (#230): a file's revision (`file/*` and `{level}/files`), when it was
 * last changed, and where a range sits and that ranges are taken (`file/*`,
 * `/library/`).
 */
export const EXPOSED_HEADERS = Object.freeze(["X-Content-Revision", "X-Last-Modified", "Content-Range", "Accept-Ranges"]);

export interface GatewayInstance {
  app: ReturnType<typeof Fastify>;
  config: Config;
  token: string;
  /** Unified event bus for publishing events. */
  events: EventStreamManager;
  /** Pipeline runtime client. */
  runtime: RuntimeClient;
  /** The small pictures of what the searches found (ADR-0109). */
  previews: Previews;
  /** Start listening. Returns the assigned address. */
  start: () => Promise<string>;
  /** Gracefully shut down the server. */
  stop: () => Promise<void>;
  /**
   * The warnings, logged once at the start, for each pipeline manifest of
   * the library that no unit reads (#253, ADR-0066). Found in the background:
   * a walk of the whole library, never repeated at a status reading.
   */
  misplacedPipelines: Promise<string[]>;
  /**
   * Every route the gateway serves, as registered: what a test walks to hold
   * each one's refusals to the one error shape (ADR-0079), with the schema of
   * its body when it declares one.
   */
  routes: ReadonlyArray<{ method: string; url: string; body?: unknown }>;
}

export interface GatewayOptions {
  /**
   * Makes the agent's session manager in place of the one AVG_AGENT_BACKEND
   * names: tests give the Claude backend a scripted query().
   */
  agent?: (context: { libraryRoot: string; bus: EventBus; gateway: AgentGateway; turnFiles: TurnFiles }) => AgentSessionManager;
  /**
   * How the providers' keys are checked: tests give a stand-in for the
   * provider, which is never really called from a test (#238).
   */
  keys?: ProviderKeyOptions;
  /**
   * The module that registers the tools the operator runs, in place of the
   * agent's extension: tests give fake ones (ADR-0085).
   */
  toolsExtension?: string;
  /** Where the log is written, in place of the process's output: tests read it. */
  logTo?: { write(line: string): void };
  /** Where the previews of what a search found are kept, in place of the engine's own cache: tests give a folder of theirs. */
  previewsDir?: string;
}

/**
 * Create a configured gateway instance.
 *
 * The server is assembled but NOT started. Call `start()` to bind.
 *
 * @param config Validated gateway configuration.
 * @param token The canonical bearer token (from resolveToken).
 */
export async function createGateway(
  config: Config,
  token: string,
  workspace?: WorkspaceService,
  options: GatewayOptions = {},
): Promise<GatewayInstance> {
  // Resolve the library root once, to an absolute path. A relative default
  // breaks downstream consumers (e.g. the pipeline runtime resolves
  // "<root>/../video-built-in-pipelines" and the watcher).
  //
  // Written as two bindings from one expression rather than two expressions:
  // everything downstream — the watcher, the static mount, the execution
  // service, both route registrars AND the workspace service that lists what
  // the studio shows — has to name the same tree, and the way they stop
  // naming the same tree is by each re-deriving it.
  const configuredLibrary = process.env.AVG_LIBRARY_ROOT ?? config.libraryRoots[0] ?? "./library";
  const libraryRoot = path.resolve(configuredLibrary);

  const app = Fastify({
    bodyLimit: DEFAULT_BODY_LIMIT,
    // Built in logging/index.ts, which holds every line to one rule: nothing in it that is named as a credential, at any level.
    logger: { ...gatewayLoggerOptions(config.logging), ...(options.logTo ? { stream: options.logTo } : {}) },
    // What Fastify refuses before any hook or route is asked (an address that does not decode), said as every refusal is.
    frameworkErrors: (error, _request, reply) => void refuse(reply.header("X-Content-Type-Options", "nosniff"), error.statusCode ?? 500,
      error.code === "FST_ERR_BAD_URL" ? ErrorCode.BAD_REQUEST : ErrorCode.INTERNAL, error.code === "FST_ERR_BAD_URL" ? "The address asked is not one that can be read: a `%` in it is followed by two hexadecimal digits." : "The request could not be taken."),
    // Trust only loopback proxies by default
    trustProxy: config.host === "127.0.0.1" || config.host === "::1" || config.host === "localhost",
  });

  // Every route, as it is registered: before any is (ADR-0079).
  const routes: { method: string; url: string; body?: unknown }[] = [];
  app.addHook("onRoute", (route) => {
    const body = (route.schema as { body?: unknown } | undefined)?.body;
    for (const method of [route.method].flat()) routes.push({ method, url: route.url, ...(body ? { body } : {}) });
  });

  // One answer to a request, its connection there or not: before any other hook of an answer (ADR-0124).
  registerOneAnswer(app);
  // What every answer says of its type, before anything may answer.
  registerAnswerHeaders(app);

  // Every refusal says the id its request sent, or the one made for it,
  // whatever built it (ADR-0079), and no place of the machine (#255).
  const libraryRoots = [...new Set([libraryRoot, ...config.libraryRoots.map((root) => path.resolve(root))])];
  app.addHook("onSend", async (request, reply, payload) => refusalAsSent(request, reply, payload, (body) => withoutPlaces(body, libraryRoots)));

  // ── Plugins ──────────────────────────────────────────────────────────────
  await app.register(fastifyWebsocket);

  // ── The name the gateway is called by ──────────────────────────────────
  // Checked before CORS's hook (which answers a preflight in its own), after
  // the WebSocket's (which marks an upgrade, so that a refused one has its
  // socket closed), on every request, public routes and the WebSocket's upgrade
  // included (#221, ADR-0071): a page whose name was pointed at the
  // gateway's address is still refused under its own name.
  const hostNames = configuredHostNames(config.host, config.allowedHosts);
  app.addHook("onRequest", async (request, reply) => {
    // A request injected by the gateway's own code or tests (`app.inject`)
    // came over no socket, and names `localhost:80`: its port is not held to
    // the bound one. Anything from the network came over a socket.
    const address = app.server.listening && request.raw.socket instanceof Socket ? app.server.address() : null;
    const port = address && typeof address === "object" ? address.port : null;
    if (hostAllowed(request.headers.host, { configured: hostNames, port })) return;
    request.log.info({ refused: { statusCode: 403, reason: "UNKNOWN_HOST" } }, "Request refused");
    const refusal = new GatewayError({
      code: ErrorCode.FORBIDDEN,
      message: "This gateway does not answer under that name: call it by a loopback name at its port, or one its configuration lists in allowedHosts.",
      details: { reason: "UNKNOWN_HOST" },
    });
    return reply.status(403).send(refusal.toJSON());
  });

  // What a request calls itself is held to a shape before anything is asked of it (ADR-0088).
  app.addHook("onRequest", refuseMisshapenCorrelation);

  await app.register(fastifyCors, {
    origin: config.allowedOrigins.length > 0 ? config.allowedOrigins : ["http://localhost:5173", "http://localhost:5199"],
    credentials: false,
    // The headers a file's read or write says what it is by (#230): a page of
    // another origin reads only those named here, and could not tell a
    // file's revision, its time, or which bytes of it a range brought.
    exposedHeaders: [...EXPOSED_HEADERS],
  });

  // ── Auth ─────────────────────────────────────────────────────────────────
  // Every request defaults to "agent" (avg-qr4.3): a route registered on a
  // bare Fastify instance without this server's global hook — as several
  // gateway tests do, calling `registerProductionRoutes` directly — still
  // gets a decided value instead of `undefined`, and "no credential" must
  // never read as "operator". Declared before the hook runs, so it is in
  // place for every request the hook itself does not reach.
  app.decorateRequest("principal", "agent");

  // The operator's credential, resolved here like the token rather than
  // accepted as a parameter: nothing legitimate assembles a gateway without
  // also generating this file, and a parameter would let a caller omit it
  // and get a gateway that can never sign a human decision.
  //
  // AVG_OPERATOR_KEY_FILE wins over the config value (avg-qr4.3): the CLI's
  // `resolveCliCredential` (studio/runtime/src/execution/principal.ts)
  // already reads that variable first, falling back to
  // studio/gateway/.operator-key. The gateway and the CLI must resolve to
  // the same file when an operator has pointed one of them elsewhere, or an
  // operator who moved their key for the CLI would silently stop being the
  // operator to the gateway. The cwd-relative default itself is unchanged —
  // it matches the `.gateway-token` convention — this only adds the same
  // override the CLI already honours.
  const operatorKeyFile = process.env[OPERATOR_KEY_ENV] || config.operatorKey.file;
  // A credential file inside the library (avg-qr4.3 final review, M6) is
  // one GET from whoever may read the library's files: the agent, which
  // holds the token and so can sign any path of it (#221), and Pi, which is
  // pointed at the library. The mount also refuses dot files, but a key
  // named `operator-key` is not one. Checked BEFORE resolving the operator
  // key, which would create the file.
  refuseInsideLibrary(libraryRoot, [
    ...(config.token.preShared ? [] : [{ what: "token file", file: config.token.file }]),
    { what: "operator key file", file: operatorKeyFile },
    // The agent's model and effort are the studio's, not the film's (ADR-0078):
    // kept beside the operator key by default. Its place is judged by its
    // entry, not by where a link there leads: a write renames a file over it.
    { what: "agent choice file", file: runChoiceFilePath(config.agentChoiceFile, operatorKeyFile), entry: true },
  ]);
  const keyMade = !existsSync(operatorKeyFile);
  const operatorKey = resolveOperatorKey(operatorKeyFile);
  // Another key than this studio had: what was decided with that one does not count, which is said, and nothing waits for it.
  try {
    const replaced = noticeKey({ root: libraryRoot, keyFile: operatorKeyFile, key: operatorKey, made: keyMade });
    if (replaced) app.log.warn(keyReplacedSaid(replaced));
  } catch (error) {
    app.log.warn(`whether the operator key is the one there was could not be told: ${(error as Error).message}`);
  }
  const authMiddleware = createAuthMiddleware(token, operatorKey, config.token.allowDevToken);

  const PUBLIC_PATHS = new Set(["/health", "/openapi.json", "/ws"]);
  // The library's files take a signed address beside the Authorization
  // header (#221, ADR-0071): the mount checks either itself, in
  // routes/library.ts. It is no longer public.
  const OWN_CREDENTIAL_PREFIXES = ["/library/"];

  // Global preHandler: all routes require auth except public paths.
  // This is more reliable than onRoute which has ordering issues with plugins.
  app.addHook("preHandler", async (request, reply) => {
    /* CORS preflight: no auth header sent by browser. */
    if (request.method === "OPTIONS") return;

    const url = request.url.split("?")[0]!;
    if (PUBLIC_PATHS.has(url) || OWN_CREDENTIAL_PREFIXES.some((p) => url.startsWith(p))) {
      return; // public, or checked by the route itself
    }
    await authMiddleware(request, reply);
    // Refused: the reply is what the hook answers, so that nothing after it runs. An answer under way is no stop by itself.
    if (!request.isAuthenticated) return reply;
  });
  // Then the names in the address, for every route (ADR-0097).
  registerUnitAddressGuard(app);
  // And a path into what only the engine reads, whichever route is asked (ADR-0103).
  registerUnreadGuard(app, libraryRoot);
  // Then a request that was made already: it gets its answer, and nothing below is done for it (ADR-0103).
  registerRequestKeys(app, { root: libraryRoot });
  // Once it is known who asks: what a person changes is told from what the agent does meanwhile (ADR-0090).
  registerPersonWrites(app, libraryRoot);

  // ── Global error handler ─────────────────────────────────────────────────
  registerErrorHandler(app, { libraryRoots });

  // ── Event bus ───────────────────────────────────────────────────────────
  const events = new EventStreamManager();
  events.register(app, [token, operatorKey]);

  // ── Workspace watcher ────────────────────────────────────────────────────
  const watcher = new WorkspaceWatcher(events.bus, {
    root: libraryRoot,
  });
  // Start watcher lazily on server start, stop on shutdown

  // ── Event publisher (poll-based stage transitions) ─────────────────────
  const { EventPublisher } = await import("./events/publisher.js");
  const publisher = new EventPublisher({ bus: events.bus, libraryRoot, operatorKey });

  // ── Pi RPC health ─────────────────────────────────────────────────────
  const { PiRpcHealth } = await import("./rpc/health.js");
  const piHealth = new PiRpcHealth();

  // Owns the agent's sessions for the lifetime of the gateway: one manager,
  // sessions per episode, idle ones evicted. The start route used to build a
  // throwaway manager per request and never spawn anything. Pi unless
  // AVG_AGENT_BACKEND=claude, which runs the same tools under the Claude
  // Agent SDK instead, or AVG_AGENT_BACKEND=codex, under `codex app-server`.
  // The agents reach this gateway with its own token: the folders they start
  // in hold none, and a .env may hold an old one (#118).
  const gateway = { url: agentGatewayUrl(config.host, config.port), token };
  /** The address this gateway wrote to the address file, removed when it stops. */
  let writtenAddress: string | null = null;
  // What the agent writes by itself in a turn is recorded when it ends
  // (ADR-0090): the managers say when that is, whichever harness they drive.
  const turnFiles = new TurnKeeper({
    root: libraryRoot,
    warn: (message) => app.log.warn(message),
    say: (unit, data) => events.bus.publish(createEvent("pi", "turn-recording", { ...data }, unit)),
  });
  const backend = options.agent ? null : agentBackendFrom();
  const piManager: AgentSessionManager = options.agent
    ? options.agent({ libraryRoot, bus: events.bus, gateway, turnFiles })
    : backend === "claude"
      ? new ClaudeSessionManager({ libraryRoot, bus: events.bus, gateway, turnFiles })
      : backend === "codex"
        ? new CodexSessionManager({ libraryRoot, bus: events.bus, gateway, turnFiles })
        : new PiProcessManager({ libraryRoot, bus: events.bus, gateway, turnFiles });

  // Each unit's session with the agent is kept in the unit's folder
  // (ADR-0064), fed from what the manager publishes, whether or not a client
  // is connected; each entry, once written, is said on the event stream.
  // The model and effort the studio chose for the agent (ADR-0078), kept by
  // the gateway beside its own files so that they survive a restart.
  const runChoiceFile = new RunChoiceFile(runChoiceFilePath(config.agentChoiceFile, operatorKeyFile), (message) => app.log.warn(message));
  piManager.runChoice?.choose(runChoiceFile.read(piManager.backend));

  const sessionRecord = new SessionRecord({
    root: libraryRoot,
    warn: (message) => app.log.warn(message),
    onAppend: (ref, entry) => events.bus.publish(createEvent("pi", "session-entry", { entry }, unitKeyOf(ref))),
  });
  const sessionFeed = new SessionFeed(sessionRecord, (message) => app.log.warn(message)).attach(events.bus);
  piManager.start();
  // The agent says its own health (which one, or why none can be used), and
  // is asked from the start: its sessions are started by a unit's
  // session routes as much as by POST /api/pi/start.
  piHealth.watch(piManager);

  // ── Adapter bridge health ──────────────────────────────────────────────
  const { AdapterBridge } = await import("./rpc/adapter-bridge.js");
  // The .env the agent reads keys from: what /health and GET /api/keys read
  // to say which keys it has (#238).
  const keysEnvFile = options.keys?.envFile ?? (() => agentEnvFile(process.env, resolveRepoRoot(), libraryRoot));
  const adapterBridge = new AdapterBridge(undefined, undefined, keysEnvFile);
  const principalOf = createCredentialMatcher(token, operatorKey, config.token.allowDevToken);

  // ── Routes ───────────────────────────────────────────────────────────────
  // Pick workspace service: the real filesystem when this gateway was pointed
  // at a library, otherwise the fixture.
  //
  // It reads `libraryRoot` — the same resolved tree the execution service,
  // the watcher and the static mount use. It used to be built from the raw
  // `config.libraryRoots`, which meant that with AVG_LIBRARY_ROOT set the
  // thing that LISTS episodes for the studio and the thing that EXECUTES them
  // read different trees: the studio would show one library's episodes while
  // a claim leased and journaled into another. See the comment on
  // `registerRoutes`' `libraryRoot` parameter — this class of failure has
  // already cost this project an episode.
  //
  // The fixture's canned answers do not meet the library's schemas (ADR-0063),
  // and this cast is the one place that lets them through: see
  // workspace/fixture-service.ts.
  const ws: WorkspaceService = workspace ?? (
    configuredLibrary !== "."
      ? new FileSystemWorkspaceService([libraryRoot], (message) => app.log.warn(message))
      : new FixtureWorkspaceService() as unknown as WorkspaceService
  );

  // ── Pipeline runtime client ──────────────────────────────────────────────
  const runtime: RuntimeClient = createRuntimeClient(
    libraryRoot,
    {
      log: (msg) => app.log.debug(msg),
      defaultTimeoutMs: 120_000,
    },
  );

  // ── What /health keeps ──────────────────────────────────────────────────
  const keptHealth = new KeptHealth({
    adapter: (signal) => adapterBridge.check(signal),
    runtime: async (signal) => {
      const h = await runtime.health(signal);
      // The runtime answering is the runtime being ready. What its doctor
      // found in the library is said beside it, not instead of it.
      const findings = h.library
        ? `; the library has ${h.library.errors} error(s) and ${h.library.warnings} warning(s): run \`vpr doctor\``
        : "";
      if (h.reachable) return { status: "ready", detail: `vpr ${h.version ?? "unknown"}${findings}` };
      if (!signal.aborted) app.log.warn(`The runtime did not answer its doctor: ${h.error ?? "no reason given"}`);
      return { status: "down", detail: "The runtime did not answer: the gateway's log says why." };
    },
  }, (message) => app.log.warn(message));

  // ── Start event publisher ─────────────────────────────────────────────
  publisher.start(watcher);
  // A cut or a journal written by another process (the agent, the CLI) is
  // said on the event stream too: see events/production-watch.ts.
  const { ProductionWatch, levelsWithJournal, unitsOf, unitsWithJournal } = await import("./events/production-watch.js");
  // By the library's own files, and not by a listing, which reads many more of a unit than this asks.
  const { defaultPipeline, pipelineOf: declaredFor } = await import("@studio/runtime");
  const pipelineOf = async (ref: { channel: string; series: string; episode: string }) => {
    try {
      return declaredFor(libraryRoot, ref);
    } catch {
      return defaultPipeline(libraryRoot, ref); // the service refuses what cannot be read, and the unit is gone past
    }
  };
  const productionWatch = new ProductionWatch({
    bus: events.bus,
    root: libraryRoot,
    publisher,
    pipelineOf,
  }).start();
  // What each unit's stages are now, read once in the background: the first
  // change of a unit after the start is compared with it, and a unit made
  // since has its first states said (#236).
  void publisher.prime(unitsWithJournal(libraryRoot), pipelineOf).catch(() => { /* a unit that cannot be read is read when it changes */ });
  // Each line appended to a unit's journal after the start, whoever wrote
  // it, is said once as `journal.appended` (#228): see events/journal-feed.ts.
  const { JournalFeed } = await import("./events/journal-feed.js");
  const journalFeed = new JournalFeed({ bus: events.bus, root: libraryRoot, warn: (message) => app.log.warn(message) }).start();
  void journalFeed.prime([...unitsWithJournal(libraryRoot), ...levelsWithJournal(libraryRoot)]);
  // A gateway that died in a turn left the unit as it was when the turn began:
  // what the agent had written until then is recorded now (ADR-0090).
  void turnFiles.recover(unitsOf(libraryRoot)).catch((error: unknown) => {
    app.log.warn(`the turns left unfinished could not be looked for: ${error instanceof Error ? error.message : String(error)}`);
  });

  // A unit a killed gateway was making is still hidden beside its place (ADR-0098).
  void sweepUnfinished(libraryRoot).then((swept) => {
    if (swept > 0) app.log.info(`${swept} unit(s) left half made by a gateway that was killed were removed`);
  }).catch((error: unknown) => {
    app.log.warn(`units left half made could not be looked for: ${error instanceof Error ? error.message : String(error)}`);
  });
  // A run that freed space and was killed is said in its journal now
  // (ADR-0094). One that died just now may live until its hold lapses: looked
  // at once more after that.
  let lookAgain: NodeJS.Timeout | undefined;
  let stoppedForGood = false;
  const sayFreed = () => sayLeftFreeing(libraryRoot, { warn: (message) => app.log.warn(message) }).catch((error: unknown) => {
    app.log.warn(`what runs that freed space had dropped could not be looked for: ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  });
  void sayFreed().then((left) => {
    if (left === 0 || stoppedForGood) return;
    lookAgain = setTimeout(() => void sayFreed(), LOCK_TTL_MS + 5_000);
    lookAgain.unref();
  });

  // A library made before #253 may keep a pipeline where none is read any
  // more (an episode's own folder, a loose YAML): its unit would read
  // "pipeline not found", or a built-in of the same id, with nothing saying
  // why. Said once, at the start, with the folder to move it to.
  const { misplacedPipelines, misplacedPipelineWarnings, agentClaimMaxTtl } = await import("@studio/runtime");
  // The bound on a claim taken for the agent (#216): a value that is not a
  // length is said once, here, and the default used by every claim.
  const claimBound = agentClaimMaxTtl(process.env.AVG_AGENT_CLAIM_MAX_TTL_MS);
  if (claimBound.warning) app.log.warn(claimBound.warning);
  const misplaced = misplacedPipelines(libraryRoot)
    .then((found) => {
      const warnings = misplacedPipelineWarnings(found);
      for (const warning of warnings) app.log.warn(warning);
      return warnings;
    })
    .catch((error: unknown) => {
      app.log.warn(`the library's pipeline manifests could not be checked: ${error instanceof Error ? error.message : String(error)}`);
      return [] as string[];
    });

  // ── Serve library assets as static files ─────────────────────────────
  // Uploads are capped so a stray request cannot fill the library's disk.
  await app.register(fastifyMultipart, {
    limits: { fileSize: 512 * 1024 * 1024, files: 20 },
  });

  // The library's files, to a signed address or the Authorization header
  // (#221, ADR-0071). @fastify/static only sends the file the mount has
  // checked: it serves no route of its own.
  await app.register(fastifyStatic, { root: libraryRoot, serve: false });
  // The small pictures of what a search found, fetched and kept by the engine (ADR-0109).
  const previews = new Previews({
    dir: options.previewsDir ?? previewsDir(),
    shown: async () => new Set((await (await import("@studio/agent/mcp/archives.mjs")).listArchives(keysEnvFile() ?? undefined)).archives.filter((one) => one.previews).map((one) => one.id)),
    fetch: async (preview, how) => (await import("@studio/agent/mcp/archives.mjs")).savePreview(preview, how),
    warn: (message) => app.log.warn(message),
  });
  registerLibraryMount(app, {
    root: libraryRoot,
    signer: createLibrarySigner(token),
    previews,
    principalOf,
  });

  // One reader of the library's journals, for a unit's, a film's and a series'.
  const journals = new JournalReader();
  registerRoutes(app, config, libraryRoot, operatorKey, ws, runtime, keptHealth, (request) => request.headers.authorization !== undefined && principalOf(request.headers.authorization) !== undefined, piHealth, piManager, journals);
  registerProviderKeyRoutes(app, { ...options.keys, envFile: keysEnvFile });
  registerEditorRoutes(app, {
    root: libraryRoot,
    bus: events.bus,
  });
  registerChannelFileRoutes(app, libraryRoot);
  registerSeriesFileRoutes(app, libraryRoot);
  // A file of a level measured to be drawn small, kept by its hash (#220, ADR-0081).
  const measures = new MediaMeasures({ root: libraryRoot });
  // Its proxy, the light copy a page scrubs, made one at a time and said on the stream when it is ready or failed (ADR-0111).
  const proxies = new MediaProxies({
    onSettled: ({ project, hash, state, reason }) => {
      const data = { project, hash: `sha256:${hash}` };
      events.bus.publish(state === "ready"
        ? createEvent("workspace", "proxy-ready", { ...data, url: proxyUrl(project, hash) })
        : createEvent("workspace", "proxy-failed", { ...data, reason: reason ?? "it could not be made" }));
    },
  });
  registerMediaRoutes(app, { root: libraryRoot, measures, proxies });
  // What a gateway that was killed left half-made; nothing waits for it.
  void proxies.sweepAll(libraryRoot).catch((error: unknown) => app.log.warn(`half-made proxies were not looked for: ${error instanceof Error ? error.message : String(error)}`));

  // ── Workspace file API ───────────────────────────────────────────────────
  // One implementation per level: list, create, upload, move, delete. This is
  // what lets the studio show what is actually there instead of probing a
  // hardcoded set of filenames.
  for (const [level, prefix] of [
    ["channel", "/api/channels/:channel"],
    ["series", "/api/channels/:channel/series/:series"],
    ["episode", "/api/channels/:channel/series/:series/episodes/:episode"],
  ] as const) {
    registerWorkspaceFileRoutes(app, { root: libraryRoot, level, prefix, bus: events.bus });
    // Music written as code, at the same levels (ADR-0053).
    registerMusicRoutes(app, { root: libraryRoot, level, prefix });
  }

  // The sources and the reference pictures a level sees (ADR-0095).
  registerResearchRoutes(app, { root: libraryRoot });

  // Films: the tree, the cuts and their renders (ADR-0050).
  registerFilmRoutes(app, { root: libraryRoot, bus: events.bus });
  // The cut of a series' episode, by the same routes under its address (ADR-0116).
  registerEpisodeCutRoutes(app, { root: libraryRoot, bus: events.bus });
  // The footage log of a film, and of a series' episode (ADR-0099).
  registerFootageRoutes(app, { root: libraryRoot });
  // A channel's sources, and a unit's pins on them (ADR-0035, ADR-0099).
  registerSourceRoutes(app, { root: libraryRoot, operatorKey, bus: events.bus });
  // A channel and a series made with a name and a title, as the agent makes them (#299).
  registerLibraryCreationRoutes(app, { root: libraryRoot, bus: events.bus });
  // An episode made, its own record, and what a series says of its episodes (ADR-0098).
  registerSeriesRoutes(app, { root: libraryRoot, operatorKey, bus: events.bus, reader: journals });
  // Who reviews the layout sheet of a series' episodes (ADR-0140).
  registerSheetApprovalRoutes(app, { root: libraryRoot });
  // Style templates, a level's style and its parameters (ADR-0054).
  registerStyleRoutes(app, { root: libraryRoot, operatorKey, bus: events.bus });

  // Choosing which attempt fulfils a production role, persisted.
  registerAssetRoutes(app, libraryRoot);

  // Budget read from disk, replacing a handler that returned a fixed $5.
  registerBudgetRoutes(app, libraryRoot);
  registerReviewRoutes(app, {
    root: libraryRoot,
    bus: events.bus,
  });
  // A unit's session with the agent: read it, send a message, stop a turn.
  registerAgentSessionRoutes(app, { root: libraryRoot, manager: piManager, record: sessionRecord });
  // What the agent can run, and the studio's choice of its model and effort.
  registerAgentRunRoutes(app, { manager: piManager, file: runChoiceFile });
  // The operator runs one of the agent's tools, in this process (ADR-0085).
  // Loaded at the first request that needs them: by then the gateway listens,
  // and `gateway.url` names the port it bound. What they read of their
  // environment is what the gateway gives an agent it starts (rpc/client.ts,
  // rpc/claude-manager.ts): the library, this gateway, the keys' file.
  const toolRuns = new ToolRuns({
    root: libraryRoot,
    moneyOf: (ref, run) => moneyOfRun(journals, libraryRoot, ref, run),
    named: (tool, details) => previews.name(tool, details),
    bus: events.bus,
    log: app.log,
    open: async () => {
      const envFile = keysEnvFile();
      const { openOperatorTools } = await import("@studio/agent/mcp/operator.mjs");
      return openOperatorTools({
        ...(options.toolsExtension ? { extension: options.toolsExtension } : {}),
        cwd: libraryRoot,
        environment: {
          AVG_LIBRARY_ROOT: libraryRoot,
          AVG_GATEWAY_URL: gateway.url,
          AVG_GATEWAY_TOKEN: gateway.token,
          ...(envFile ? { SERGIO_ENV_FILE: envFile } : {}),
        },
        log: (message, level) => app.log[level === "error" ? "error" : level === "warning" ? "warn" : "info"](`tools: ${message}`),
      });
    },
  });
  registerToolRunRoutes(app, { root: libraryRoot, runs: toolRuns });
  // How a unit's assets were made, each time, whoever asked (ADR-0105).
  registerGenerationRoutes(app, { root: libraryRoot, reader: journals, hashOf: (file) => measures.hashOf(file), live: (run) => toolRuns.assetsOf(run) });
  // The characters a level sees, a production's cast and a film's places (ADR-0120).
  registerCharacterRoutes(app, { root: libraryRoot, hashOf: (file, signal) => measures.hashOf(file, signal) });
  // The places of a channel and of a series (ADR-0133).
  registerPlaceRoutes(app, { root: libraryRoot });
  // What a unit takes on disk, and freeing it (ADR-0094).
  registerSectionRoutes(app, { root: libraryRoot });
  const space = registerSpaceRoutes(app, { root: libraryRoot });
  registerJournalAsideRoute(app, { root: libraryRoot, operatorKey });
  // The models the studio can reach, whoever runs them (ADR-0091).
  registerModelRoutes(app, { root: libraryRoot });
  // Who this copy's person is (ADR-0127).
  registerPersonRoutes(app, { keyFile: operatorKeyFile, operatorKey });
  // The archives a person can search (ADR-0109).
  registerArchiveRoutes(app, { envFile: keysEnvFile });
  registerOpenApiRoute(app);

  // ── Ready ────────────────────────────────────────────────────────────────
  await app.ready();

  return {
    app,
    config,
    token,
    events,
    runtime,
    previews,
    misplacedPipelines: misplaced,
    routes,
    start: async () => {
      await watcher.start();
      const addr = await app.listen({
        host: config.host,
        port: config.port,
      });
      app.log.info(`File watcher started on ${libraryRoot}`);
      // The library is looked at before anyone changes it: the first change does not wait for all of it, and what a project keeps elsewhere is known should its disk stop answering (contracts guarded-names.mjs).
      keptHealth.ask();
      void guardedNames(libraryRoot).catch((error: Error) => app.log.warn(`The library could not be looked at as the gateway began: ${error.message}`));
      // The agents are given the port the gateway bound, which port 0 leaves
      // to the system: they were told port 0 (#203). The managers hold this
      // object, and read it when they start an agent.
      gateway.url = agentGatewayUrl(config.host, boundPort(app));
      if (config.addressFile) {
        try {
          writeAddressFile(config.addressFile, gateway.url);
        } catch (err) {
          // A program that waits for the file would wait for good, and the
          // port would be held by a gateway nobody can find: it does not
          // start. What start() started is stopped, and the error said.
          await watcher.stop();
          await app.close();
          throw err;
        }
        writtenAddress = gateway.url;
      }
      return addr;
    },
    stop: async () => {
      // First, while the journal and the events are still followed: a run
      // asked to stop writes its line and says its end.
      await toolRuns.stop();
      await keptHealth.stop();
      await previews.close();
      // So does one that frees space.
      stoppedForGood = true;
      clearTimeout(lookAgain);
      await space.stop();
      productionWatch.close();
      // A measure's FFmpeg does not outlive the gateway, nor a proxy's.
      measures.stop();
      await proxies.stop();
      journalFeed.close();
      publisher.stop();
      // Shut down Pi sessions before the gateway goes away, or they outlive it
      // holding episode leases with nothing left to talk to.
      await piManager.stop();
      // What they had written in a turn cut short is recorded.
      await turnFiles.close();
      // What the sessions said as they closed is written before the gateway goes.
      await sessionRecord.close();
      sessionFeed.detach(events.bus);
      await watcher.stop();
      // The event streams are ended first: the server closes only once every
      // connection has, and a listener would hold it open.
      await events.end();
      await app.close();
      if (config.addressFile && writtenAddress) removeAddressFile(config.addressFile, writtenAddress);
      writtenAddress = null;
    },
  };
}

/** The port the gateway's server is bound to. */
function boundPort(app: { server: { address(): unknown } }): number {
  const address = app.server.address();
  if (address && typeof address === "object" && "port" in address && typeof address.port === "number") return address.port;
  throw new Error("The gateway is not listening on a port");
}

/**
 * Writes the gateway's address where the configuration says (#203): to a
 * file beside it first, owner-only, renamed over the old one, so a reader
 * finds the whole address or the one before it, never a part.
 */
function writeAddressFile(file: string, address: string): void {
  const absolute = path.resolve(file);
  mkdirSync(path.dirname(absolute), { recursive: true });
  const partial = `${absolute}.${process.pid}.partial`;
  try {
    writeFileSync(partial, address, { mode: 0o600 });
    // The mode is given when the file is made, and not by a umask.
    chmodSync(partial, 0o600);
    renameSync(partial, absolute);
  } catch (err) {
    rmSync(partial, { force: true });
    throw err;
  }
}

/** Removes the address file, unless another gateway has written its own address there since. */
function removeAddressFile(file: string, address: string): void {
  try {
    if (readFileSync(file, "utf-8") === address) unlinkSync(file);
  } catch {
    // Already gone: nothing to remove.
  }
}

/**
 * The real path of `file`, or of its nearest existing ancestor joined with
 * the rest: a key file that does not exist yet still has to be judged where
 * it WILL be, and a symlinked library must not hide what it contains.
 */
function realish(file: string): string {
  const absolute = path.resolve(file);
  try {
    return realpathSync(absolute);
  } catch {
    const parent = path.dirname(absolute);
    if (parent === absolute) return absolute;
    return path.join(realish(parent), path.basename(absolute));
  }
}

/** Throws, naming the file, when any credential file lies inside the served library root. */
function refuseInsideLibrary(libraryRoot: string, files: { what: string; file: string; entry?: boolean }[]): void {
  const root = realish(libraryRoot);
  for (const { what, file, entry } of files) {
    // An entry is where its name is (its folder's real path), wherever a link there leads.
    const place = entry ? path.join(realish(path.dirname(path.resolve(file))), path.basename(file)) : realish(file);
    const relative = path.relative(root, place);
    if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
      throw new Error(
        `Refusing to start: the ${what} "${path.resolve(file)}" is inside the library root "${libraryRoot}", ` +
        `whose files /library/ serves to the agent's token. Move it outside the library.`,
      );
    }
  }
}

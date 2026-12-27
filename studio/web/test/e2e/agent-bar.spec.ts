import { expect, test } from "@playwright/test";

const UNIT = "/api/channels/kitchen/series/basics/episodes/ep-one";

/* The gateway is a stand-in: no message reaches an agent. */
test("a message without an answer is offered again, and a held Enter sends once", async ({ page }) => {
  const sent: { key: string; body: string }[] = [];
  let answer: "lose" | "unknown" | "take" = "lose";
  await page.addInitScript(() => {
    localStorage.setItem("vs-gateway-url", "http://studio-gateway.test");
    localStorage.setItem("vs-gateway-token", "test-agent-only");
  });
  await page.route("http://studio-gateway.test/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const respond = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, body: JSON.stringify(body) });
    if (req.method() === "OPTIONS") return respond({});
    if (path === `${UNIT}/agent/messages`) {
      sent.push({ key: req.headers()["idempotency-key"]!, body: req.postData()! });
      if (answer === "lose") return route.abort("connectionreset");
      if (answer === "unknown") return respond({ error: "REQUEST_KEY_UNANSWERED", message: "no", correlationId: "c", details: { work: "not-known" } }, 409);
      return respond({ entry: {}, handedOver: true }, 202);
    }
    if (path === "/") return respond({ agent: { backend: "claude", label: "Claude" } });
    if (path === "/api/channels") return respond([{ slug: "kitchen", title: "Kitchen", seriesCount: 1 }]);
    if (path === "/api/channels/kitchen/series") return respond([{ slug: "basics", title: "Basics", episodeCount: 1 }]);
    if (path === "/api/channels/kitchen/series/basics/episodes") return respond([{ slug: "ep-one", title: "Ep One", status: "idle", currentDeliverable: false, blocked: false, lastActivity: "2026-09-28T00:00:00Z" }]);
    if (path === UNIT) return respond({ slug: "ep-one", title: "Ep One", status: "idle", pipeline: "p", scenes: [], stages: [] });
    return respond({ error: "NOT_FOUND", message: "Not needed here" }, 404);
  });
  const open = async () => {
    await page.goto("/");
    const library = page.getByRole("navigation", { name: "Library", exact: true });
    await library.getByRole("button", { name: "Kitchen", exact: true }).click();
    await library.getByRole("button", { name: /^Basics/ }).click();
    await library.getByRole("button", { name: /^Ep One/ }).click();
  };
  await open();
  const box = page.getByRole("textbox", { name: /^Message to Claude/ });
  await box.fill("Make it slower");
  /* Playwright marks each down after the first as a repeat, as a held key is. */
  for (let i = 0; i < 20; i++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  const waiting = page.getByRole("list", { name: "Messages without an answer" });
  await expect(waiting).toContainText("“Make it slower”");
  await expect(page.locator(".agent-status")).toContainText("Claude will not have it twice");
  await expect(box).toHaveValue("Make it slower");
  expect(sent).toHaveLength(1);

  /* The tab keeps it across a reload. */
  await open();
  answer = "unknown";
  await waiting.getByRole("button", { name: "Send again" }).click();
  await expect(page.locator(".agent-status")).toContainText("not known whether Claude has this message");
  await expect(waiting.getByRole("button", { name: "Send again" })).toHaveCount(0);
  expect(new Set(sent.map(({ key }) => key)).size).toBe(1);

  answer = "take";
  await waiting.getByRole("button", { name: "Send as a new message" }).click();
  await expect(waiting).toHaveCount(0);
  await expect(page.locator(".agent-status")).toContainText("Handed to Claude");
  expect(new Set(sent.map(({ key }) => key)).size).toBe(2);
  expect(new Set(sent.map(({ body }) => body)).size).toBe(1);
});

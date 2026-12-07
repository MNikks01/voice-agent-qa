import { expect, test, type APIRequestContext } from "@playwright/test";

// Must be the web app's own key (WEB_API_KEY): the dashboard shows only that key's data.
// MOCK_AGENT_URL is where the API (not the browser) reaches the mock bot; in Compose that is the mock-agent service.
const API = process.env.API_URL ?? "http://localhost:3000";
const KEY = process.env.E2E_API_KEY;
const MOCK = process.env.MOCK_AGENT_URL ?? "http://mock-agent:4000";
const stamp = Date.now();
let candidateRun = 0;

async function waitDone(request: APIRequestContext, id: number, headers: Record<string, string>) {
  await expect
    .poll(async () => ((await (await request.get(`${API}/v1/runs/${id}`, { headers })).json()) as { status: string }).status, {
      timeout: 60_000,
    })
    .toBe("done");
}

// Seeds a good and a broken agent and two scenarios, runs the good one, then the broken one against it.
test.beforeAll(async ({ request }) => {
  test.skip(!KEY, "E2E_API_KEY not set");
  const headers = { authorization: `Bearer ${KEY}` };
  const post = async (path: string, data: object) =>
    (await (await request.post(`${API}${path}`, { headers, data })).json()) as { id: number };
  const good = await post("/v1/agents", { name: `e2e-good-${stamp}`, url: `${MOCK}/` });
  const broken = await post("/v1/agents", { name: `e2e-broken-${stamp}`, url: `${MOCK}/broken` });
  const hi = await post("/v1/scenarios", {
    name: `e2e-hi-${stamp}`,
    language: "hi-IN",
    turns: [{ say: "मेरा बैलेंस बताइए", expectAny: ["बैलेंस"] }],
  });
  const ta = await post("/v1/scenarios", {
    name: `e2e-ta-${stamp}`,
    language: "ta-IN",
    turns: [{ say: "என் கணக்கு இருப்பு என்ன", expectAny: ["இருப்பு"], expectNone: ["english"] }],
  });
  const base = await post("/v1/runs", { agentId: good.id, label: "v1", scenarioIds: [hi.id, ta.id] });
  await waitDone(request, base.id, headers);
  const next = await post("/v1/runs", { agentId: broken.id, label: "v2", scenarioIds: [hi.id, ta.id], baselineRunId: base.id });
  candidateRun = next.id;
  await waitDone(request, next.id, headers);
});

test("shows a regressed Tamil call with its transcript, checks and the failed gate", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Runs" })).toBeVisible();
  await page.getByRole("link", { name: `#${candidateRun}`, exact: true }).click();
  await expect(page.getByRole("heading", { name: new RegExp(`Run #${candidateRun}: e2e-broken`) })).toBeVisible();
  const summary = page.getByRole("region", { name: "Summary" });
  await expect(summary).toContainText("fail");
  await expect(summary).toContainText("50% (1/2)");
  const ta = page.getByRole("article", { name: `e2e-ta-${stamp}` });
  await expect(ta).toContainText("regressed");
  await expect(ta).toContainText("Please speak in English");
  await expect(ta).toContainText("✗ expect_any");
  await expect(page.getByRole("article", { name: `e2e-hi-${stamp}` })).toContainText("same");
});

test("builds a scenario in the browser and shows the API's validation errors", async ({ page }) => {
  await page.goto("/scenarios");
  const name = `e2e-built-${Date.now()}`;
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Language").selectOption("ta-IN");
  await page.getByLabel("Turn 1 caller says").fill("என் அட்டையை முடக்கவும்");
  await page.getByLabel("Turn 1 reply must include one of").fill("முடக்கப்பட்டது");
  await page.getByRole("button", { name: "Create scenario" }).click();
  await expect(page.getByRole("region", { name })).toContainText("முடக்கப்பட்டது");

  await page.getByLabel("Name").fill("broken");
  await page.getByLabel("Turn 1 caller says").fill("");
  await page.getByRole("button", { name: "Create scenario" }).click();
  await expect(page.locator("form").getByRole("alert")).toContainText("turns");
});

test("creating an agent shows its signing secret once, and bad URLs are refused", async ({ page }) => {
  await page.goto("/");
  const form = page.getByRole("form", { name: "New agent" });
  await form.getByLabel("Name").fill(`e2e-ui-${Date.now()}`);
  await form.getByLabel("Turn endpoint URL").fill("not a url");
  await form.getByRole("button", { name: "Create agent" }).click();
  await expect(form.getByRole("alert")).toContainText("valid URL");
  await form.getByLabel("Turn endpoint URL").fill(`${MOCK}/`);
  await form.getByRole("button", { name: "Create agent" }).click();
  await expect(form).toContainText("vqs_");
});

test("unknown runs show not found and pages send security headers", async ({ page, request }) => {
  await page.goto("/runs/999999999");
  await expect(page.getByRole("heading", { name: /not found/i })).toBeVisible();
  await page.goto("/runs/abc");
  await expect(page.getByRole("heading", { name: /not found/i })).toBeVisible();
  const res = await request.get("/");
  expect(res.headers()["x-frame-options"]).toBe("DENY");
  expect(res.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
});

// Scripted client contracts only. PostgreSQL access fixtures are a separate proof.
const canonical = (value) =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : value && typeof value === "object"
      ? `{${Object.keys(value)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
          .join(",")}}`
      : JSON.stringify(value);
function querySignature(query) {
  if (query?.action === "transaction") {
    if (
      typeof query.key !== "string" ||
      !/^[a-zA-Z0-9_-]{16,80}$/.test(query.key)
    )
      return "[invalid transaction key]";
    return canonical({ ...query, key: "[generated action key]" });
  }
  return canonical(query);
}
function mismatchPaths(expected, actual, path = "", output = []) {
  if (output.length >= 12 || canonical(expected) === canonical(actual))
    return output;
  if (
    !expected ||
    !actual ||
    typeof expected !== "object" ||
    typeof actual !== "object" ||
    Array.isArray(expected) !== Array.isArray(actual)
  )
    output.push(path || "request");
  else
    for (const key of Object.keys(expected)) {
      mismatchPaths(
        expected[key],
        actual[key],
        (path ? path + "." : "") + key,
        output,
      );
      if (output.length >= 12) break;
    }
  if (
    expected &&
    actual &&
    typeof expected === "object" &&
    typeof actual === "object" &&
    Object.keys(actual).some((key) => !Object.hasOwn(expected, key)) &&
    output.length < 12
  )
    output.push((path ? path + "." : "") + "[unexpected field]");
  return output;
}
const location = (step, page) =>
  step.role
    ? page.getByRole(step.role, { name: step.name, exact: true })
    : step.label
      ? page.getByLabel(step.label, { exact: step.action !== "select" })
      : page.getByText(step.text, { exact: true });
// State is synthetic and private to one journey. A scripted read chooses which
// records are visible; validated writes supply their latest values automatically.
function applyUiResponse(expected, state, clock) {
  const body = structuredClone(expected.body);
  if (expected.status !== 200 || !expected.effects?.length) return body;
  const working = new Map(
    [...state].map(([id, row]) => [id, structuredClone(row)]),
  );
  const outputs = expected.effects.map((effect) =>
    effect.refs.map((id) => {
      const current = working.get(id);
      if (!current)
        throw Error(
          "A scripted response references a deleted synthetic record.",
        );
      const row = { ...current };
      if (["insert", "update"].includes(effect.action)) {
        Object.assign(row, effect.values);
        for (const field of effect.managed ?? []) row[field] = clock;
        working.set(id, row);
      }
      if (effect.action === "delete") {
        working.delete(id);
        return { id };
      }
      return Object.fromEntries(
        effect.columns.map((key) => [key, structuredClone(row[key])]),
      );
    }),
  );
  if (expected.query.action === "transaction")
    body.results.forEach((result, index) => {
      result.rows = outputs[index];
      result.rowCount = outputs[index].length;
    });
  else {
    body.rows = outputs[0];
    body.rowCount = outputs[0].length;
  }
  state.clear();
  for (const [id, row] of working) state.set(id, row);
  return body;
}
async function runDatabaseUiJourneys(
  browser,
  contract,
  previewOrigin,
  options = {},
) {
  if (
    !contract ||
    contract.version !== 1 ||
    !Array.isArray(contract.flows) ||
    !Array.isArray(contract.records) ||
    contract.flows.length > 4 ||
    JSON.stringify(contract).length > 262144
  )
    throw Error("Invalid isolated UI contract.");
  const flows = [],
    errors = [];
  const deadline = Date.now() + (options.budgetMs ?? 60000);
  for (const flow of contract.flows) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      errors.push("Isolated UI journeys exceeded their total time budget.");
      break;
    }
    const context = await browser.newContext({ serviceWorkers: "block" });
    const records = new Map(
      contract.records.map((row) => [row.id, structuredClone(row)]),
    );
    let timer;
    const failures = [],
      consumed = flow.requests.map(() => 0);
    let authenticated = Boolean(flow.user),
      stepNumber = 0;
    try {
      await context.routeWebSocket("**/*", (socket) => {
        failures.push(
          "Unexpected WebSocket blocked by the isolated UI fixture.",
        );
        socket.close();
      });
      const operation = (async () => {
        const page = await context.newPage();
        page.setDefaultTimeout(options.stepMs ?? 2500);
        page.on("pageerror", () =>
          failures.push("Uncaught application exception."),
        );
        page.on("console", (message) => {
          if (
            message.type() === "error" &&
            !/^Failed to load resource:/.test(message.text())
          )
            failures.push("Application console error.");
        });
        await page.clock.setFixedTime(new Date(contract.clock));
        await context.addInitScript(
          ({ projectId, user }) => {
            // This is deliberately not a valid platform credential.
            if (user)
              localStorage.setItem(
                "bump-app-session-" + projectId,
                "synthetic-ui-token-not-a-real-session",
              );
          },
          { projectId: contract.projectId, user: flow.user },
        );
        await context.route("**/*", async (route) => {
          const request = route.request();
          try {
            const url = new URL(request.url());
            const headers = {
              "access-control-allow-origin": "*",
              "access-control-allow-headers": "Content-Type, Authorization",
              "access-control-allow-methods": "POST, OPTIONS",
              "content-type": "application/json",
            };
            if (
              url.origin === contract.origin &&
              url.pathname === `/api/app-auth/${contract.projectId}/account`
            ) {
              if (request.method() === "OPTIONS")
                return await route.fulfill({ status: 204, headers });
              const body = request.postDataJSON();
              if (
                request.method() !== "POST" ||
                !["config", "session", "logout"].includes(body?.action)
              )
                throw Error(
                  "Unexpected auth action; real auth/OAuth mutations are forbidden in UI fixtures.",
                );
              if (body.action === "logout") authenticated = false;
              const result =
                body.action === "config"
                  ? {
                      methods: ["email", "google"],
                      signupEnabled: true,
                      allowAnonymous: false,
                      passwordPolicy: { passwordMinLength: 12 },
                    }
                  : { user: authenticated ? flow.user : null };
              return await route.fulfill({
                status: 200,
                headers,
                body: JSON.stringify(result),
              });
            }
            if (
              url.origin === contract.origin &&
              url.pathname === `/api/app-data/${contract.projectId}`
            ) {
              if (request.method() === "OPTIONS")
                return await route.fulfill({ status: 204, headers });
              if (request.method() !== "POST")
                throw Error("Unexpected data HTTP method.");
              const body = request.postDataJSON();
              if (!body || JSON.stringify(body).length > 65536)
                throw Error("Invalid data request.");
              const index = flow.requests.findIndex(
                (expected, i) =>
                  consumed[i] < expected.repeat &&
                  querySignature(expected.query) === querySignature(body),
              );
              if (index < 0) {
                const candidate = flow.requests.find(
                  (expected, i) =>
                    consumed[i] < expected.repeat &&
                    expected.query.action === body.action &&
                    expected.query.table === body.table,
                );
                throw Error(
                  `Unexpected database request (${String(body.table || "transaction").slice(0, 32)}.${String(body.action).slice(0, 16)}); ${
                    candidate
                      ? "differing script fields: " +
                        mismatchPaths(candidate.query, body)
                          .map((path) => path.slice(0, 160))
                          .join(", ")
                      : "no remaining matching action is declared"
                  }. Compare the actual SDK options with the UI request script; fix its payload/steps, do not remove coverage or app features.`,
                );
              }
              const expected = flow.requests[index];
              consumed[index]++;
              return await route.fulfill({
                status: expected.status,
                headers,
                body: JSON.stringify(
                  applyUiResponse(expected, records, contract.clock),
                ),
              });
            }
            // No customer API, other project, external mutation or remote script is contacted.
            if (
              url.origin === previewOrigin &&
              ["GET", "HEAD"].includes(request.method()) &&
              !/^\/(api|_agent)(\/|$)/.test(url.pathname)
            )
              return await route.continue();
            if (
              ["image", "font", "stylesheet"].includes(
                request.resourceType(),
              ) &&
              request.method() === "GET"
            )
              return await route.fulfill({ status: 204, body: "" });
            throw Error(
              "Unexpected outbound request blocked by the isolated UI fixture.",
            );
          } catch (error) {
            failures.push(error.message);
            try {
              await route.fulfill({
                status: 400,
                contentType: "application/json",
                body: JSON.stringify({
                  error: "Isolated UI request contract mismatch.",
                }),
              });
            } catch {
              /* Context teardown cancels in-flight requests. */
            }
          }
        });
        const navigate = async (path) => {
          const url = new URL(path, previewOrigin);
          if (url.origin !== previewOrigin)
            throw Error("External journey navigation blocked.");
          await page.goto(url.toString(), {
            waitUntil: "domcontentloaded",
            timeout: options.stepMs ?? 5000,
          });
        };
        await navigate(flow.path);
        for (const step of flow.steps) {
          stepNumber++;
          if (step.action === "navigate") await navigate(step.path);
          else if (step.action === "confirm")
            page.once("dialog", (dialog) =>
              step.value ? dialog.accept() : dialog.dismiss(),
            );
          else if (step.action === "reload")
            await page.reload({
              waitUntil: "domcontentloaded",
              timeout: options.stepMs ?? 5000,
            });
          else {
            const target = location(step, page);
            if (step.action === "click") await target.click();
            else if (step.action === "fill") await target.fill(step.value);
            else if (step.action === "select")
              await target.selectOption(step.value);
            else if (step.action === "check")
              await target.setChecked(step.value);
            else if (["visible", "hidden"].includes(step.action))
              await target.waitFor({ state: step.action });
            else throw Error("Unknown journey action.");
          }
          if (failures.length) throw Error(failures[0]);
        }
        await page
          .waitForLoadState("networkidle", { timeout: 2000 })
          .catch(() => {});
        if (consumed.some((count) => count === 0))
          throw Error(
            "A declared database request was never exercised by the built UI.",
          );
        if (failures.length) throw Error(failures[0]);
      })();
      await Promise.race([
        operation,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(Error("Journey time budget exceeded.")),
            Math.min(20000, remaining),
          );
        }),
      ]);
      flows.push({
        name: flow.name,
        passed: true,
        requests: consumed.reduce((a, b) => a + b, 0),
      });
    } catch (error) {
      // Do not emit input values, auth headers, local storage or page contents.
      const detail =
        failures[0] ||
        (error.message === "Journey time budget exceeded."
          ? error.message
          : `UI action/assertion failed at step ${stepNumber}; inspect the named control, saved state and navigation.`);
      errors.push(`${flow.name}: ${detail}`);
      flows.push({ name: flow.name, passed: false });
    } finally {
      clearTimeout(timer);
      await context.close();
    }
  }
  return {
    engineVersion: 2,
    errors,
    flows,
    proof:
      "isolated scripted auth/data client journeys; not live OAuth or PostgreSQL proof",
  };
}
module.exports = {
  runDatabaseUiJourneys,
  querySignature,
  applyUiResponse,
  mismatchPaths,
};

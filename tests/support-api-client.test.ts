import assert from "node:assert/strict";
import test from "node:test";
import {
  createSupportTicket,
  getSupportTickets,
  updateSupportTicketStatus,
} from "../src/lib/api/support.js";
import {
  clearBuilderAccessToken,
  getBuilderAccessToken,
  ReauthenticationRequiredError,
} from "../src/lib/api/authenticated-fetch.js";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function accessToken(label: string): string {
  const payload = Buffer.from(
    JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3_600, label }),
  ).toString("base64url");
  return `header.${payload}.signature`;
}

function requestUrl(input: RequestInfo | URL): URL {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return new URL(raw, "http://frontend.test");
}

const rawTicket = {
  id: "ticket-1",
  ticketNumber: "BUMP-HTTP-001",
  subject: "Preview does not load",
  description: "The live preview remains blank after the build completes.",
  category: "technical-issue",
  appLink: "https://example.sites.example.com/app",
  status: "open",
  priority: "medium",
  lastActivityAt: "2026-07-27T10:00:00.000Z",
  createdAt: "2026-07-27T10:00:00.000Z",
  updatedAt: "2026-07-27T10:00:00.000Z",
};

test("support API client matches every customer endpoint contract", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnabled = process.env.NEXT_PUBLIC_API_ENABLED;
  const calls: Array<{ method: string; path: string; authorization: string | null; body?: unknown }> = [];
  clearBuilderAccessToken();
  process.env.NEXT_PUBLIC_API_ENABLED = "true";

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/auth/token") {
      return jsonResponse({ token: accessToken("contract") });
    }

    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({
      method,
      path: `${url.pathname}${url.search}`,
      authorization: headers.get("authorization"),
      body,
    });

    if (url.pathname === "/api/support/tickets" && method === "GET") {
      return jsonResponse({
        success: true,
        data: [rawTicket],
        pagination: { page: 2, limit: 20, total: 21, totalPages: 2, hasMore: false },
      });
    }
    if (url.pathname === "/api/support/tickets" && method === "POST") {
      return jsonResponse({ success: true, data: rawTicket }, 201);
    }
    if (url.pathname === "/api/support/tickets/BUMP%2F1/status" && method === "PATCH") {
      return jsonResponse({ success: true, data: { ...rawTicket, status: "resolved" } });
    }
    return jsonResponse({ error: "Unexpected test request" }, 500);
  }) as typeof fetch;

  try {
    const customerPage = await getSupportTickets({
      page: 2,
      limit: 20,
      status: "open",
      search: "preview issue",
    });
    assert.equal(customerPage.tickets[0]?.subject, rawTicket.subject);
    assert.equal(customerPage.totalPages, 2);

    const created = await createSupportTicket({
      subject: rawTicket.subject,
      description: rawTicket.description,
      category: "technical-issue",
      clientRequestId: "client-1",
    });
    assert.equal(created.id, rawTicket.id);

    const resolved = await updateSupportTicketStatus("BUMP/1", "resolved");
    assert.equal(resolved.status, "resolved");

    assert.deepEqual(
      calls.map(({ method, path }) => ({ method, path })),
      [
        {
          method: "GET",
          path: "/api/support/tickets?page=2&limit=20&status=open&search=preview+issue",
        },
        { method: "POST", path: "/api/support/tickets" },
        { method: "PATCH", path: "/api/support/tickets/BUMP%2F1/status" },
      ],
    );
    assert.ok(calls.every((call) => call.authorization?.startsWith("Bearer ")));
    assert.deepEqual(calls[1]?.body, {
      subject: rawTicket.subject,
      description: rawTicket.description,
      category: "technical-issue",
      clientRequestId: "client-1",
    });
  } finally {
    globalThis.fetch = originalFetch;
    clearBuilderAccessToken();
    if (originalEnabled === undefined) delete process.env.NEXT_PUBLIC_API_ENABLED;
    else process.env.NEXT_PUBLIC_API_ENABLED = originalEnabled;
  }
});

test("authenticated support requests refresh once after an expired API token", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnabled = process.env.NEXT_PUBLIC_API_ENABLED;
  let tokenRequests = 0;
  let supportRequests = 0;
  clearBuilderAccessToken();
  process.env.NEXT_PUBLIC_API_ENABLED = "true";

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.pathname === "/api/auth/token") {
      tokenRequests += 1;
      return jsonResponse({ token: accessToken(`refresh-${tokenRequests}`) });
    }
    if (url.pathname === "/api/support/tickets") {
      supportRequests += 1;
      if (supportRequests === 1) return jsonResponse({ error: "Expired token" }, 401);
      const authorization = new Headers(init?.headers).get("authorization") ?? "";
      assert.match(authorization, /^Bearer header\..+\.signature$/);
      return jsonResponse({
        success: true,
        data: [rawTicket],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasMore: false },
      });
    }
    return jsonResponse({ error: "Unexpected test request" }, 500);
  }) as typeof fetch;

  try {
    const result = await getSupportTickets();
    assert.equal(result.total, 1);
    assert.equal(tokenRequests, 2);
    assert.equal(supportRequests, 2);
  } finally {
    globalThis.fetch = originalFetch;
    clearBuilderAccessToken();
    if (originalEnabled === undefined) delete process.env.NEXT_PUBLIC_API_ENABLED;
    else process.env.NEXT_PUBLIC_API_ENABLED = originalEnabled;
  }
});

test("an expired Auth0 session starts one reauthentication and never becomes empty API data", async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  let tokenRequests = 0;
  let replacement = "";
  clearBuilderAccessToken();

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: {
        pathname: "/dashboard",
        search: "?from=login",
        replace(value: string) {
          replacement = value;
        },
      },
    },
  });
  globalThis.fetch = (async () => {
    tokenRequests += 1;
    return jsonResponse({ code: "TOKEN_EXPIRED", clearSession: true }, 401);
  }) as typeof fetch;

  try {
    const first = getBuilderAccessToken();
    const second = getBuilderAccessToken();
    await assert.rejects(first, ReauthenticationRequiredError);
    await assert.rejects(second, ReauthenticationRequiredError);
    assert.equal(tokenRequests, 1);
    assert.equal(
      replacement,
      "/auth/login?returnTo=%2Fdashboard%3Ffrom%3Dlogin",
    );
  } finally {
    globalThis.fetch = originalFetch;
    clearBuilderAccessToken();
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else delete (globalThis as { window?: unknown }).window;
  }
});

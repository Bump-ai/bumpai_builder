import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import mongoose from "mongoose";
import { apiErrorHandler } from "../middleware/apiErrorHandler.js";
import SupportTicket from "../models/SupportTicket.mongoose.js";
import WorkspaceMember from "../models/WorkspaceMember.mongoose.js";
import WorkspaceSubscription from "../models/WorkspaceSubscription.mongoose.js";
import supportTicketRoutes from "../routes/supportTicketRoutes.js";

interface StoredTicket {
  _id: mongoose.Types.ObjectId;
  userId: string;
  userEmail?: string;
  ticketNumber: string;
  subject: string;
  description: string;
  category: string;
  appLink?: string;
  status: string;
  priority: string;
  clientRequestId?: string;
  lastActivityAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

type ModelMethod = (...args: any[]) => any;

function matches(ticket: StoredTicket, filter: Record<string, any>): boolean {
  return Object.entries(filter).every(([field, expected]) => {
    if (field === "$or") {
      return (expected as Array<Record<string, unknown>>).some((candidate) =>
        matches(ticket, candidate),
      );
    }
    const actual = ticket[field as keyof StoredTicket];
    if (expected instanceof RegExp) return expected.test(String(actual ?? ""));
    if (expected instanceof mongoose.Types.ObjectId) return String(actual) === String(expected);
    return actual === expected;
  });
}

function installMemoryTicketModel() {
  const model = SupportTicket as unknown as Record<string, ModelMethod>;
  const methodNames = [
    "aggregate",
    "countDocuments",
    "create",
    "find",
    "findOne",
    "findOneAndUpdate",
  ] as const;
  const originals = Object.fromEntries(methodNames.map((name) => [name, model[name]]));
  const tickets: StoredTicket[] = [];
  let sequence = 0;

  model.create = async (input: Partial<StoredTicket>) => {
    if (
      input.clientRequestId &&
      tickets.some(
        (ticket) =>
          ticket.userId === input.userId &&
          ticket.clientRequestId === input.clientRequestId,
      )
    ) {
      const duplicate = new Error("duplicate clientRequestId") as Error & { code: number };
      duplicate.code = 11000;
      throw duplicate;
    }
    const now = new Date(Date.now() + sequence);
    sequence += 1;
    const ticket: StoredTicket = {
      _id: new mongoose.Types.ObjectId(),
      userId: String(input.userId),
      userEmail: input.userEmail,
      ticketNumber: `BUMP-HTTP-${String(sequence).padStart(3, "0")}`,
      subject: String(input.subject),
      description: String(input.description),
      category: String(input.category),
      appLink: input.appLink,
      status: "open",
      priority: input.priority ?? "medium",
      clientRequestId: input.clientRequestId,
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
    };
    tickets.push(ticket);
    return { ...ticket, toObject: () => ({ ...ticket }) };
  };

  model.findOne = (filter: Record<string, any>) => ({
    lean: async () => tickets.find((ticket) => matches(ticket, filter)) ?? null,
  });

  model.find = (filter: Record<string, any>) => {
    let result = tickets.filter((ticket) => matches(ticket, filter));
    let skip = 0;
    let limit = Number.POSITIVE_INFINITY;
    const query: Record<string, ModelMethod> = {
      sort: (spec: Record<string, number>) => {
        const [field, direction] = Object.entries(spec)[0] ?? [];
        if (field) {
          result = [...result].sort((left, right) => {
            const leftValue = left[field as keyof StoredTicket];
            const rightValue = right[field as keyof StoredTicket];
            return (
              (new Date(String(leftValue)).getTime() - new Date(String(rightValue)).getTime()) *
              direction
            );
          });
        }
        return query;
      },
      skip: (value: number) => {
        skip = value;
        return query;
      },
      limit: (value: number) => {
        limit = value;
        return query;
      },
      lean: async () => result.slice(skip, skip + limit).map((ticket) => ({ ...ticket })),
    };
    return query;
  };

  model.countDocuments = async (filter: Record<string, any>) =>
    tickets.filter((ticket) => matches(ticket, filter)).length;

  model.aggregate = async () => {
    const byStatus = [...new Set(tickets.map((ticket) => ticket.status))].map((status) => ({
      _id: status,
      count: tickets.filter((ticket) => ticket.status === status).length,
    }));
    const urgentActive = tickets.filter(
      (ticket) => ticket.priority === "urgent" && ticket.status !== "resolved",
    ).length;
    return [{ byStatus, urgentActive: urgentActive ? [{ count: urgentActive }] : [] }];
  };

  model.findOneAndUpdate = (
    filter: Record<string, any>,
    update: Partial<StoredTicket>,
  ) => ({
    lean: async () => {
      const ticket = tickets.find((candidate) => matches(candidate, filter));
      if (!ticket) return null;
      Object.assign(ticket, update, { updatedAt: new Date() });
      return { ...ticket };
    },
  });

  return {
    tickets,
    restore() {
      for (const name of methodNames) model[name] = originals[name];
    },
  };
}

interface TestRequest {
  method?: string;
  user?: string;
  email?: string;
  permissions?: string[];
  body?: unknown;
  rawBody?: string;
}

test("support ticket HTTP routes honor frontend contracts and authorization", async (t) => {
  const memory = installMemoryTicketModel();
  const team = new mongoose.Types.ObjectId();
  t.mock.method(WorkspaceMember, "distinct", async (_field: string, { userId }: { userId: string }) => userId === "auth0|beta" ? [team] : []);
  t.mock.method(WorkspaceSubscription, "exists", async (filter: unknown) => {
    assert.deepEqual(filter, { workspaceId: { $in: [team] }, planId: "team", status: { $in: ["active", "trialing"] } });
    return { _id: team };
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const userId = req.header("x-test-user");
    if (userId) {
      const email = req.header("x-test-email") || undefined;
      req.userId = userId;
      req.userEmail = email;
      req.auth = {
        sub: userId,
        email,
        permissions: (req.header("x-test-permissions") || "")
          .split(",")
          .filter(Boolean),
      } as any;
    }
    next();
  });
  app.use("/api/support/tickets", supportTicketRoutes);
  app.use(apiErrorHandler);

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function request(path: string, options: TestRequest = {}) {
    const headers = new Headers();
    if (options.user) headers.set("x-test-user", options.user);
    if (options.email) headers.set("x-test-email", options.email);
    if (options.permissions?.length) {
      headers.set("x-test-permissions", options.permissions.join(","));
    }
    if (options.body !== undefined || options.rawBody !== undefined) {
      headers.set("content-type", "application/json");
    }
    const response = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers,
      body:
        options.rawBody ??
        (options.body === undefined ? undefined : JSON.stringify(options.body)),
    });
    const payload = await response.json();
    return { response, payload };
  }

  try {
    await t.test("rejects unauthenticated and malformed requests with JSON", async () => {
      const unauthenticated = await request("/api/support/tickets");
      assert.equal(unauthenticated.response.status, 401);
      assert.equal(unauthenticated.payload.error, "Authentication required");
      assert.match(
        unauthenticated.response.headers.get("cache-control") ?? "",
        /private.*no-store/,
      );

      const malformed = await request("/api/support/tickets", {
        method: "POST",
        rawBody: '{"subject":',
      });
      assert.equal(malformed.response.status, 400);
      assert.equal(malformed.payload.code, "MALFORMED_JSON");

      const invalidQuery = await request("/api/support/tickets?page=0&limit=nope", {
        user: "auth0|alpha",
      });
      assert.equal(invalidQuery.response.status, 400);
      assert.deepEqual(Object.keys(invalidQuery.payload.fields).sort(), ["limit", "page"]);

      const repeatedFilter = await request(
        "/api/support/tickets?status=open&status=resolved",
        { user: "auth0|alpha" },
      );
      assert.equal(repeatedFilter.response.status, 400);
      assert.equal(repeatedFilter.payload.fields.status, "Status must be a single value.");

      const tooLarge = await request("/api/support/tickets", {
        method: "POST",
        user: "auth0|alpha",
        rawBody: JSON.stringify({ description: "x".repeat(110_000) }),
      });
      assert.equal(tooLarge.response.status, 413);
      assert.equal(tooLarge.payload.code, "REQUEST_TOO_LARGE");
    });

    let alphaTicket: Record<string, any>;
    let betaTicket: Record<string, any>;

    await t.test("creates idempotently and returns only the customer's safe fields", async () => {
      const input = {
        subject: "Preview does not load",
        description: "The live preview remains blank after the build completes.",
        category: "technical-issue",
        appLink: "https://example.sites.example.com/app",
        clientRequestId: "request-alpha-1",
      };
      const created = await request("/api/support/tickets", {
        method: "POST",
        user: "auth0|alpha",
        email: "alpha@example.com",
        body: input,
      });
      assert.equal(created.response.status, 201);
      assert.equal(created.payload.success, true);
      assert.equal(created.payload.data.status, "open");
      assert.equal(created.payload.data.priority, "medium");
      assert.equal("userId" in created.payload.data, false);
      alphaTicket = created.payload.data;

      const duplicate = await request("/api/support/tickets", {
        method: "POST",
        user: "auth0|alpha",
        email: "alpha@example.com",
        body: input,
      });
      assert.equal(duplicate.response.status, 200);
      assert.equal(duplicate.payload.duplicate, true);
      assert.equal(duplicate.payload.data.id, alphaTicket.id);
      assert.equal(memory.tickets.length, 1);

      const secondUser = await request("/api/support/tickets", {
        method: "POST",
        user: "auth0|beta",
        email: "beta@example.com",
        body: {
          subject: "Billing receipt needed",
          description: "Please provide the receipt for the latest subscription charge.",
          category: "billing",
          clientRequestId: "request-beta-1",
        },
      });
      assert.equal(secondUser.response.status, 201);
      assert.equal(secondUser.payload.data.priority, "high");
      betaTicket = secondUser.payload.data;
    });

    await t.test("isolates customer reads and restricts customer status transitions", async () => {
      const ownList = await request("/api/support/tickets?status=open&search=preview", {
        user: "auth0|alpha",
      });
      assert.equal(ownList.response.status, 200);
      assert.equal(ownList.payload.pagination.total, 1);
      assert.equal(ownList.payload.data[0].id, alphaTicket.id);
      assert.equal("userEmail" in ownList.payload.data[0], false);

      const otherUsersTicket = await request(
        `/api/support/tickets/${encodeURIComponent(betaTicket.id)}`,
        { user: "auth0|alpha" },
      );
      assert.equal(otherUsersTicket.response.status, 404);

      const forbiddenTransition = await request(
        `/api/support/tickets/${encodeURIComponent(alphaTicket.id)}/status`,
        {
          method: "PATCH",
          user: "auth0|alpha",
          body: { status: "in-progress" },
        },
      );
      assert.equal(forbiddenTransition.response.status, 400);

      const resolved = await request(
        `/api/support/tickets/${encodeURIComponent(alphaTicket.id)}/status`,
        {
          method: "PATCH",
          user: "auth0|alpha",
          body: { status: "resolved" },
        },
      );
      assert.equal(resolved.response.status, 200);
      assert.equal(resolved.payload.data.status, "resolved");

      const reopened = await request(
        `/api/support/tickets/${encodeURIComponent(alphaTicket.id)}/status`,
        {
          method: "PATCH",
          user: "auth0|alpha",
          body: { status: "open" },
        },
      );
      assert.equal(reopened.response.status, 200);
      assert.equal(reopened.payload.data.status, "open");
    });

    await t.test("rejects invalid updates and identifiers before persistence", async () => {
      const oversizedIdentifier = "x".repeat(161);
      const invalidIdentifier = await request(
        `/api/support/tickets/${oversizedIdentifier}`,
        { user: "auth0|alpha" },
      );
      assert.equal(invalidIdentifier.response.status, 400);
      assert.equal(invalidIdentifier.payload.fields.ticketId, "Ticket identifier is invalid.");

      const missing = await request(
        `/api/support/tickets/${new mongoose.Types.ObjectId()}`,
        { user: "auth0|alpha" },
      );
      assert.equal(missing.response.status, 404);
    });

    await t.test("rate limits ticket creation per authenticated user", async () => {
      const statuses: number[] = [];
      for (let index = 0; index < 9; index += 1) {
        const result = await request("/api/support/tickets", {
          method: "POST",
          user: "auth0|rate-limit-user",
          email: "rate-limit@example.com",
          body: {
            subject: `Rate limit request ${index}`,
            description: "A valid support description used to verify creation throttling.",
            category: "general-question",
            clientRequestId: `rate-limit-${index}`,
          },
        });
        statuses.push(result.response.status);
      }
      assert.deepEqual(statuses.slice(0, 8), Array(8).fill(201));
      assert.equal(statuses[8], 429);
    });
  } finally {
    memory.restore();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

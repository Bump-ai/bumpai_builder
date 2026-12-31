import assert from "node:assert/strict";
import test from "node:test";
import SupportTicket from "../models/SupportTicket.mongoose.js";
import {
  escapeRegex,
  parseCreateSupportTicket,
  parseSupportTicketListQuery,
  parseUserTicketStatus,
} from "../support/ticketValidation.js";

test("create validation normalizes a valid request", () => {
  const parsed = parseCreateSupportTicket({
    subject: "  Preview   is broken  ",
    description: "Line one.\r\nLine two has enough detail.",
    category: "technical-issue",
    appLink: "https://example.sites.example.com/project?id=1",
    clientRequestId: "request_123",
    ignoredField: "not persisted",
  });

  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.value, {
    subject: "Preview is broken",
    description: "Line one.\nLine two has enough detail.",
    category: "technical-issue",
    appLink: "https://example.sites.example.com/project?id=1",
    clientRequestId: "request_123",
  });
});

test("create validation rejects unsafe and malformed fields", () => {
  const parsed = parseCreateSupportTicket({
    subject: "x",
    description: "short",
    category: "not-a-category",
    appLink: "javascript:alert(1)",
    clientRequestId: "contains spaces",
  });

  assert.equal(parsed.ok, false);
  if (parsed.ok) return;
  assert.deepEqual(Object.keys(parsed.errors).sort(), [
    "appLink",
    "category",
    "clientRequestId",
    "description",
    "subject",
  ]);
});

test("list validation caps page size and validates filters", () => {
  const parsed = parseSupportTicketListQuery({
    page: "2",
    limit: "1000",
    status: "resolved",
    search: "  app   crash  ",
  });

  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.value, {
    page: 2,
    limit: 50,
    status: "resolved",
    search: "app crash",
  });

  const invalid = parseSupportTicketListQuery({ status: "deleted", page: "100001" });
  assert.equal(invalid.ok, false);
  const malformedNumbers = parseSupportTicketListQuery({ page: "0", limit: "not-a-number" });
  assert.equal(malformedNumbers.ok, false);
  if (!malformedNumbers.ok) {
    assert.deepEqual(Object.keys(malformedNumbers.errors).sort(), ["limit", "page"]);
  }
  assert.equal(parseSupportTicketListQuery({ status: ["open", "resolved"] }).ok, false);
});

test("customer status updates only allow open or resolved", () => {
  assert.deepEqual(parseUserTicketStatus({ status: "resolved" }), {
    ok: true,
    value: "resolved",
  });
  assert.equal(parseUserTicketStatus({ status: "in-progress" }).ok, false);
});

test("search input is escaped before becoming a MongoDB regular expression", () => {
  const escaped = escapeRegex("ticket.*(urgent)?");
  assert.equal(escaped, "ticket\\.\\*\\(urgent\\)\\?");
  assert.equal(new RegExp(escaped).test("ticket.*(urgent)?"), true);
  assert.equal(new RegExp(escaped).test("ticket-anything-urgent"), false);
});

test("ticket schema applies safe defaults and enforces required data", async () => {
  const ticket = new SupportTicket({
    userId: "auth0|user-1",
    subject: "Builder preview failed",
    description: "The preview failed after the latest generation completed.",
    category: "technical-issue",
  });

  await ticket.validate();
  assert.match(ticket.ticketNumber, /^BUMP-[A-Z0-9]+-[A-F0-9]{6}$/);
  assert.equal(ticket.status, "open");
  assert.equal(ticket.priority, "medium");
  assert.ok(ticket.lastActivityAt instanceof Date);
  const schemaIndexes = SupportTicket.schema.indexes() as Array<
    [Record<string, unknown>, unknown]
  >;
  const indexes = schemaIndexes.map((index) => index[0]);
  assert.ok(
    indexes.some(
      (fields) =>
        fields.status === 1 &&
        fields.priority === 1 &&
        fields.lastActivityAt === -1,
    ),
  );

  const invalid = new SupportTicket({
    userId: "auth0|user-1",
    subject: "No",
    description: "Too short",
    category: "unknown",
  });
  await assert.rejects(() => invalid.validate());
});

"use client";
import * as React from "react";
import type { AppDatabaseSchema } from "@/types/app-database";
import { Input } from "@/components/ui/input";
const commands: Record<string, string> = {
  r: "SELECT",
  a: "INSERT",
  w: "UPDATE",
  d: "DELETE",
  "*": "ALL",
};
export function PolicyViewer({ schema }: { schema: AppDatabaseSchema | null }) {
  const [search, setSearch] = React.useState(""),
    [table, setTable] = React.useState(""),
    [command, setCommand] = React.useState(""),
    [audience, setAudience] = React.useState("");
  const tables = (schema?.tables ?? [])
    .map((item) => ({
      ...item,
      policies: item.policies.filter(
        (policy) =>
          (!command || commands[policy.command] === command) &&
          (!audience || policy.roles.includes(audience)) &&
          `${policy.name} ${item.name}`
            .toLowerCase()
            .includes(search.toLowerCase()),
      ),
    }))
    .filter((item) => (!table || item.name === table) && item.policies.length);
  return (
    <div className="space-y-5">
      <p className="text-sm text-fg-muted">
        PostgreSQL enforces these rules for every app request. Creator
        management access is separate from visitor access.
      </p>
      {schema?.accessReview && (
        <p className="text-sm text-fg-muted">
          Access intent recorded at revision {schema.accessReview.revision}:{" "}
          {schema.accessReview.purpose}. Catalog agreement does not replace
          testing the app with two accounts.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Input
          aria-label="Search policies"
          placeholder="Search policies or tables…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="max-w-xs"
        />
        <select
          aria-label="Policy table"
          value={table}
          onChange={(event) => setTable(event.target.value)}
          className="rounded-md border border-line bg-surface-2 p-2 text-sm"
        >
          <option value="">All tables</option>
          {schema?.tables.map((item) => (
            <option key={item.name}>{item.name}</option>
          ))}
        </select>
        <select
          aria-label="Policy command"
          value={command}
          onChange={(event) => setCommand(event.target.value)}
          className="rounded-md border border-line bg-surface-2 p-2 text-sm"
        >
          <option value="">All commands</option>
          {["SELECT", "INSERT", "UPDATE", "DELETE", "ALL"].map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
        <select
          aria-label="Policy audience"
          value={audience}
          onChange={(event) => setAudience(event.target.value)}
          className="rounded-md border border-line bg-surface-2 p-2 text-sm"
        >
          <option value="">All audiences</option>
          <option value="app_user">App visitors</option>
          <option value="project_admin">Project management</option>
        </select>
      </div>
      {tables.map((item) => (
        <section key={item.name} className="space-y-3">
          <header className="flex items-center gap-3">
            <h3 className="font-semibold">{item.name}</h3>
            <span
              className={`rounded px-2 py-1 text-xs ${item.verified ? "bg-success-soft text-success-text" : "bg-danger-soft text-danger-text"}`}
            >
              {item.verified
                ? item.viewOf
                  ? "Source RLS verified"
                  : "RLS verified"
                : "Policy drift detected"}
            </span>
            <span className="ml-auto text-xs text-fg-muted">
              {item.policies.length} policies
            </span>
          </header>
          {item.viewOf && (
            <p className="text-xs text-fg-muted">
              Read-only security-invoker view of {item.viewOf}. Source-table
              policies determine which records each visitor can read.
            </p>
          )}
          {(item.rules || item.writable) && (
            <details className="rounded-lg border border-line p-3 text-sm">
              <summary className="cursor-pointer font-medium">
                Custom access rules and writable fields
              </summary>
              <p className="mt-2 text-xs text-fg-muted">
                Custom rules determine access for each command. Omitted commands
                deny access. Writable fields protect values such as tenant IDs
                from reassignment. Lookup tables enforce their own RLS.
              </p>
              <pre className="mt-3 max-h-80 overflow-auto rounded bg-surface-2 p-3 text-xs">
                {JSON.stringify(
                  { rules: item.rules, writable: item.writable },
                  null,
                  2,
                )}
              </pre>
            </details>
          )}
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full text-left text-sm">
              <thead className="bg-surface-2 text-xs text-fg-muted">
                <tr>
                  {["Policy", "Command", "Audience", "Rule"].map((label) => (
                    <th className="px-4 py-3" key={label}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {item.policies.map((policy) => {
                  const management = policy.roles.includes("project_admin");
                  const operation = commands[policy.command] || policy.command;
                  const members = item.allowGuests
                    ? "Members and allowed guests"
                    : "Members";
                  const label = management
                    ? "Creators manage application records"
                    : item.rules
                      ? `Custom ${operation.toLowerCase()} access`
                      : operation === "SELECT"
                        ? item.access === "public_read"
                          ? "Anyone can read"
                          : item.access === "member_read"
                            ? `${members} read shared records`
                            : `${members} read their own records`
                        : `${members} ${operation.toLowerCase()} their own records`;
                  return (
                    <React.Fragment key={policy.name}>
                      <tr className="border-t border-line">
                        <td className="px-4 py-3">
                          <details>
                            <summary className="cursor-pointer font-medium">
                              {label}
                              <span className="mt-1 block text-xs font-normal text-fg-muted">
                                {policy.name}
                              </span>
                            </summary>
                            <div className="mt-3 max-w-xl space-y-2 text-xs text-fg-muted">
                              {policy.using && (
                                <>
                                  <p>
                                    USING decides which existing rows are
                                    visible or can be changed.
                                  </p>
                                  <pre className="overflow-auto rounded bg-surface-2 p-3 text-fg">
                                    USING ({policy.using})
                                  </pre>
                                </>
                              )}
                              {policy.check && (
                                <>
                                  <p>
                                    WITH CHECK decides which new or updated
                                    values may be saved.
                                  </p>
                                  <pre className="overflow-auto rounded bg-surface-2 p-3 text-fg">
                                    WITH CHECK ({policy.check})
                                  </pre>
                                </>
                              )}
                            </div>
                          </details>
                        </td>
                        <td className="px-4 py-3">
                          <span className="rounded bg-surface-3 px-2 py-1 text-xs">
                            {operation}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          {management
                            ? "Project management"
                            : item.rules
                              ? "Determined by custom rule"
                              : operation === "SELECT" &&
                                  item.access === "public_read"
                                ? "Anyone"
                                : item.allowGuests
                                  ? "Signed-in members and allowed guests"
                                  : "Signed-in members"}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs">
                          {[policy.using && "USING", policy.check && "CHECK"]
                            .filter(Boolean)
                            .join(" + ")}
                        </td>
                      </tr>
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ))}
      {!tables.length && (
        <p className="rounded-lg border border-line p-6 text-sm text-fg-muted">
          No policies match these filters.
        </p>
      )}
    </div>
  );
}

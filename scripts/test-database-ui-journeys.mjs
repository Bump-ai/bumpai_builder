// Runs the production journey engine in an isolated browser against synthetic data.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import { validateDatabaseUiContract } from "../server/services/app-database/ui-contract.ts";
const { runDatabaseUiJourneys } = createRequire(import.meta.url)(
  "../server/agent/database-ui-journeys.js",
);
const schema = {
  revision: 1,
  tables: [
    {
      name: "notes",
      access: "private",
      permissions: ["select", "insert", "update", "delete"],
      columns: [
        { name: "id", type: "uuid", nullable: false },
        { name: "user_id", type: "text", nullable: false },
        {
          name: "created_at",
          type: "timestamp with time zone",
          nullable: false,
        },
        { name: "body", type: "text", nullable: false },
        {
          name: "status",
          type: "text",
          nullable: false,
          default: "draft",
          allowedValues: ["draft", "finished"],
        },
      ],
      writable: { insert: ["body"], update: ["body", "status"] },
    },
  ],
};
const query = { table: "notes", action: "select", limit: 20 };
const fixtures = [
  { name: "old", table: "notes", actor: "alice", values: { body: "Old note" } },
  { name: "new", table: "notes", actor: "alice", values: { body: "New note" } },
  {
    name: "other",
    table: "notes",
    actor: "bob",
    values: { body: "Other note" },
  },
];
const input = {
  version: 1,
  actors: ["alice", "bob"],
  fixtures,
  flows: [
    {
      name: "Create edit reload and delete",
      actor: "alice",
      path: "/",
      requests: [
        { query, rows: ["old"] },
        {
          query: {
            table: "notes",
            action: "insert",
            values: { body: "New note" },
          },
          rows: ["new"],
        },
        { query, rows: ["old", "new"], repeat: 2 },
        {
          query: {
            table: "notes",
            action: "update",
            filters: { id: { fixture: "new" } },
            values: { body: "Edited note", status: "finished" },
            expectedAffectedRows: 1,
          },
          rows: ["new"],
        },
        {
          query: {
            table: "notes",
            action: "delete",
            filters: { id: { fixture: "new" } },
            expectedAffectedRows: 1,
          },
          rows: ["new"],
        },
        { query, rows: ["old"] },
      ],
      steps: [
        { action: "visible", text: "Old note" },
        { action: "fill", label: "Note", value: "New note" },
        { action: "click", role: "button", name: "Save" },
        { action: "visible", text: "New note" },
        { action: "reload" },
        { action: "visible", text: "New note" },
        { action: "select", label: "Lifecycle status", value: "finished" },
        { action: "click", role: "button", name: "Edit last note" },
        { action: "visible", text: "Edited note" },
        { action: "reload" },
        { action: "visible", text: "Edited note" },
        { action: "click", role: "button", name: "Delete last note" },
        { action: "visible", text: "Old note" },
        { action: "reload" },
        { action: "visible", text: "Old note" },
        { action: "hidden", text: "Edited note" },
      ],
    },
    {
      name: "Other account denial",
      actor: "bob",
      path: "/",
      requests: [
        { query, rows: ["other"] },
        {
          query: {
            table: "notes",
            action: "update",
            filters: { id: { fixture: "old" } },
            values: { body: "Forbidden" },
          },
          status: 409,
        },
      ],
      steps: [
        { action: "visible", text: "Other note" },
        { action: "click", role: "button", name: "Forbidden save" },
        { action: "visible", role: "alert", name: "Denied" },
      ],
    },
    {
      name: "Independent journey restores starting fixtures",
      actor: "alice",
      path: "/",
      requests: [{ query, rows: ["new"] }],
      steps: [
        { action: "visible", text: "New note" },
        { action: "hidden", text: "Edited note" },
      ],
    },
  ],
};
let backendRequests = 0;
const server = createServer((req, res) => {
  if (req.method !== "GET") {
    backendRequests++;
    res.writeHead(500).end();
    return;
  }
  res.setHeader("content-type", "text/html");
  res.end(`<!doctype html><div id="root"><label>Note<input aria-label="Note"></label><label>Lifecycle status<select><option value="draft">Draft</option><option value="finished">Finished</option></select></label><button id="save">Save</button><button id="edit">Edit last note</button><button id="remove">Delete last note</button><button id="deny">Forbidden save</button><ul id="notes"></ul><p role="alert" aria-label="Denied" hidden>Denied</p></div><script>
 const endpoint='http://native.invalid/api/app-data/fixture';
 let currentRows=[];
 const show=rows=>{currentRows=rows;document.querySelector('#notes').innerHTML='';for(const row of rows){const li=document.createElement('li');li.textContent=row.body;document.querySelector('#notes').append(li);}};
 const request=async q=>{const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(q)});const d=await r.json();if(!r.ok)throw Error('Denied');return d.rows;};
 fetch('http://native.invalid/api/app-auth/fixture/account',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'session'})});
 request(${JSON.stringify(query)}).then(show);
 document.querySelector('#save').onclick=async()=>{const rows=await request({table:'notes',action:'insert',values:{body:document.querySelector('input').value}});show(rows);};
 document.querySelector('#edit').onclick=async()=>show(await request({table:'notes',action:'update',filters:{id:currentRows.at(-1).id},values:{body:'Edited note',status:document.querySelector('select').value},expectedAffectedRows:1}));
 document.querySelector('#remove').onclick=async()=>{const id=currentRows.at(-1).id;await request({table:'notes',action:'delete',filters:{id},expectedAffectedRows:1});show(currentRows.filter(row=>row.id!==id));};
 document.querySelector('#deny').onclick=async()=>{try{await request({table:'notes',action:'update',filters:{id:new URLSearchParams(location.search).get('old')||'${"ID_PLACEHOLDER"}'},values:{body:'Forbidden'}});}catch{document.querySelector('[role=alert]').hidden=false;}};
 if(location.hash==='#outbound')fetch('/danger',{method:'POST'});
 </script>`);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = `http://127.0.0.1:${server.address().port}`;
const contract = validateDatabaseUiContract(
  input,
  "fixture",
  "http://native.invalid",
  schema,
  [{ table: "notes", actions: ["select", "insert", "update", "delete"] }],
);
contract.flows[1].path =
  "/?old=" + contract.flows[1].requests[1].query.filters.id;
let browser;
try {
  browser = await chromium.launch({
    channel: process.env.BUMP_TEST_BROWSER_CHANNEL || "chrome",
    headless: true,
  });
  let result = await runDatabaseUiJourneys(browser, contract, origin, {
    stepMs: 1500,
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.engineVersion, 2);
  assert.ok(result.flows.every((f) => f.passed));
  assert.equal(backendRequests, 0);
  console.log(
    "PASS real browser full CRUD/reload, separate actors, expected denial and zero backend mutations",
  );
  const missing = structuredClone(contract);
  missing.flows = [missing.flows[0]];
  missing.flows[0].steps[2].name = "Missing save";
  result = await runDatabaseUiJourneys(browser, missing, origin, {
    stepMs: 200,
  });
  assert.ok(result.errors.some((e) => e.includes("step 3")));
  console.log("PASS missing control fails the actual journey");
  const mismatch = structuredClone(contract);
  mismatch.flows = [mismatch.flows[0]];
  for (const request of mismatch.flows[0].requests)
    if (request.query.action === "select") request.query.limit = 10;
  result = await runDatabaseUiJourneys(browser, mismatch, origin, {
    stepMs: 200,
  });
  assert.ok(
    result.errors.some((e) => e.includes("Unexpected database request")),
  );
  console.log("PASS actual SDK request mismatch fails");
  const outbound = structuredClone(contract);
  outbound.flows = [outbound.flows[0]];
  outbound.flows[0].path = "/#outbound";
  result = await runDatabaseUiJourneys(browser, outbound, origin, {
    stepMs: 200,
  });
  assert.ok(result.errors.some((e) => e.includes("Unexpected outbound")));
  assert.equal(backendRequests, 0);
  console.log("PASS unexpected outbound mutations are blocked");
  result = await runDatabaseUiJourneys(browser, missing, origin, {
    stepMs: 5000,
    budgetMs: 25,
  });
  assert.ok(result.errors.some((e) => e.includes("budget")));
  assert.equal(browser.contexts().length, 0);
  console.log("PASS total deadline closes isolated contexts");
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

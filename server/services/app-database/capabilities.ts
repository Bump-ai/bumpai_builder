import { AppDatabaseError } from "./config.js";
export const databaseCapabilityIndex = {
  version: 5,
  topics: [
    "policies",
    "queries",
    "transactions",
    "schema",
    "testing",
    "ui-testing",
  ],
  next: "Inspect schema, plan typed access/audiences and apply the returned short planId alone. Build normally after basic integration checks. Detailed SQL permission fixtures and full UI journeys are optional Deep Security Scan work; fetch only the topic needed.",
};
export function databaseCapabilities(topic: string) {
  const details: Record<string, unknown> = {
    "ui-testing": {
      workflow:
        "Optional Deep Security Scan / explicit extended-test work only: author bump-ui-tests.json after wiring the actual UI. Normal build_project never requires it. The scan validates it and can run isolated browser contexts. Scripted synthetic responses are not real SQL/OAuth proof. No real accounts, passwords or customer records belong here; never put the file in public/.",
      grammar:
        "version:1; clock:fixed ISO instant (Date is fixed, timers still run); actors:up to 4 distinct lowercase names; fixtures:1–32 {name,table,actor,values}; flows:1–4 {name,actor (name or null),path,requests,steps}. Up to 24 requests and 32 steps/flow, 64 KiB input, 60 seconds total. Fixture IDs/user_id/created_at/defaults are supplied synthetically. Provide required custom values; {fixture:name}/{actor:name} resolve IDs, and {literal:value} preserves JSON that resembles a reference. Never invent real IDs.",
      requests:
        "Match the EXACT JSON payloads emitted by your maintained SDK, including filters/order/limits/default choices. Each request is {query,rows:[fixtureNames],status?:200|400|401|403|409,repeat?:1..5}; expected errors omit rows. Rows must belong to that query table/base. Aggregates use result:[synthetic metric objects] instead of rows. Transactions use query:{action:transaction,key:validExampleActionKey,steps:[...]}, results:[[fixtureNames],...] per step; actual random key values are validated by format, not literal match. Earlier {step:index,field:id} references are supported. Every declared request must run; repeat is a maximum, not a required count. Unmatched requests fail and never reach the real backend.",
      rowState:
        "Fixture rows are starting blueprints. The harness automatically applies successful INSERT/UPDATE values and DELETE to private per-journey synthetic row state. Later reads/reloads of the same fixture use its latest values, including changed status/title/rating; repeat reads do not reset it. References keep the same synthetic ID, projections expose only requested table/view columns, and each actor journey starts fresh. Do not invent new IDs or duplicate fixtures just to represent an edit. Define different aggregate result scripts when the expected totals change; this is a scripted client contract, not a second SQL engine.",
      mutationResponses:"A successful mutation with expectedAffectedRows:1 returns rows:['target_fixture'], including DELETE (the affected row is returned before removal). rows:[] contradicts that precondition. Example: {query:{table:'notes',action:'delete',filters:{id:{fixture:'note'}},expectedAffectedRows:1},rows:['note']}. For an intentional denied mutation use an expected error status with no rows; do not invent an empty successful response.",
      selectControls:
        "For a native <select>, action:select matches its label text (still requiring a unique control), because a wrapping HTML label can include its option texts. For a custom dropdown, click the combobox and then its option/menuitem by role/name. Avoid a generic visible label such as Finished that also appears in filters when asserting a changed row; use unique changed content.",
      steps:
        "Use {action:click|fill|select|check|visible|hidden, role,name} OR a label OR exact text selector. fill/select need string value; check needs boolean value. {action:navigate,path} and {action:reload} are allowed; paths stay on the isolated preview origin and may contain <fixture:name>. Before a native confirm dialog use {action:confirm,value:true|false}, then click its trigger. No arbitrary JS/CSS selectors. At least one visible assertion per flow; actual source SDK actions need successful exercised requests, reads need nonempty data, and apps with UI writes need two signed-in actors. These tests do not automatically infer missing business workflows.",
      example: {
        version: 1,
        clock: "2030-01-15T12:00:00.000Z",
        actors: ["alice", "bob"],
        fixtures: [
          {
            name: "note",
            table: "notes",
            actor: "alice",
            values: { body: "UI sample" },
          },
        ],
        flows: [
          {
            name: "author saves and reloads",
            actor: "alice",
            path: "/#/notebook",
            requests: [
              {
                query: { table: "notes", action: "select", limit: 50 },
                rows: [],
              },
              {
                query: {
                  table: "notes",
                  action: "insert",
                  values: { body: "UI sample" },
                },
                rows: ["note"],
              },
              {
                query: { table: "notes", action: "select", limit: 50 },
                rows: ["note"],
                repeat: 2,
              },
            ],
            steps: [
              { action: "visible", text: "No notes yet" },
              { action: "click", role: "button", name: "Add note" },
              { action: "fill", label: "Body", value: "UI sample" },
              { action: "click", role: "button", name: "Save" },
              { action: "visible", text: "UI sample" },
              { action: "reload" },
              { action: "visible", text: "UI sample" },
            ],
          },
          {
            name: "outsider direct edit denied",
            actor: "bob",
            path: "/#/edit/<fixture:note>",
            requests: [
              {
                query: {
                  table: "notes",
                  action: "select",
                  filters: { id: { fixture: "note" } },
                  limit: 1,
                },
                rows: [],
              },
            ],
            steps: [
              { action: "visible", text: "This item is unavailable." },
              { action: "hidden", role: "button", name: "Save" },
            ],
          },
        ],
      },
      acceptance:
        "Adapt names, query payloads, selectors and routes to the actual product; the example is not a required app design. Cover every UI CRUD action, post-create navigation, read after reload, unavailable direct mutation routes, author controls in every permitted state, and relevant editor/viewer, member-code onboarding and timezone behavior. Add cases for source features; do not remove real features just to reduce tests. Function-only data paths without direct native data SDK calls retain the general runtime check; this native-data journey engine does not claim complete Function UI or external connector coverage.",
    },
    policies: {
      audienceReview:
        "Initial plan: context:{audiences:[{table,audience:'owner'|'related'|'members'|'public',reason}]}. Specify every changed table and express lifecycle/role behavior in typed rules. Omit expectations/stateChecks initially. For an explicit deep review, supply both expectations and matching context.stateChecks. A members audience includes unrelated registered people; keep requested public/shared content accessible while protecting related-person records.",
      relatedActivity: {
        select: {
          op: "any",
          rules: [
            { op: "owner" },
            {
              op: "all",
              rules: [
                { op: "member" },
                {
                  op: "exists",
                  table: "events",
                  matches: [
                    { column: "id", source: "row", field: "event_id" },
                    { column: "user_id", source: "uid" },
                  ],
                },
              ],
            },
          ],
        },
        insert: {
          op: "all",
          rules: [
            { op: "owner" },
            {
              op: "exists",
              table: "events",
              matches: [
                { column: "id", source: "row", field: "event_id" },
                { column: "status", value: "active" },
              ],
            },
          ],
        },
      },
      lifecycle:
        "The relatedActivity example allows an attendee or its event organizer to read attendance, and inserts only while the referenced event is active. The events lookup target also needs explicit grant-management policies: for a public organizer-owned event use rules:{select:{op:'public'},insert:{op:'owner'},update:{using:{op:'owner'},check:{op:'owner'}},delete:{op:'owner'}}. Adapt names/roles to the actual application. A readable parent FK alone does not check cancellation/closure. Test an allowed active parent and a denied cancelled parent, plus unrelated signed-in readers and non-owner edits. Roles and publication/revocation are also states; preserve deliberate public content.",
      rules:
        "Optional table.rules overrides access presets per command. Missing commands deny. select/insert/delete take a predicate; update takes {using,check}. permissions remains an upper bound. access remains the legacy compatibility label; rules are authoritative. Guests require allowGuests and an explicit member/owner predicate. Avoid a public predicate for authenticated-only work.",
      predicates: [
        "{op:'owner'} native user_id owner",
        "{op:'member'} signed-in native member (guest only if allowGuests)",
        "{op:'public'} deliberately anyone",
        "{op:'deny'}",
        "{op:'all'|'any',rules:[predicate,...]}",
        "{op:'eq'|'ne'|'lt'|'lte'|'gt'|'gte'|'in',column,value} — scalar, IN array, or {claim:'uid'} for eq/ne",
        "{op:'exists',table,matches:[{column,source:'row',field},{column,source:'uid'},{column,value:scalarOrArray}]} — correlated lookup under that table's real RLS",
      ],
      collaboration: {
        op: "exists",
        table: "memberships",
        matches: [
          { column: "workspace_id", source: "row", field: "workspace_id" },
          { column: "subject_id", source: "uid" },
          { column: "role", value: ["editor", "admin"] },
        ],
      },
      published: {
        op: "any",
        rules: [
          { op: "owner" },
          { op: "eq", column: "status", value: "published" },
        ],
      },
      protection:
        "writable:{insert:['workspace_id','body'],update:['body']} prevents tenant reassignment at API and PostgreSQL column-grant levels. System id/user_id/created_at stay protected. UPDATE checks do not compare OLD/NEW; use writable.update for immutability. New fields stay excluded from existing explicit writable lists until deliberately added. Projections are not a privacy boundary: separate data with different read audiences into appropriate RLS tables.",
      memberships:
        "Lookup tables need explicit grant-management rules or permissions:['select']. Subjects must never self-assign roles/organizations through self-owned inserts. A common model: organization SELECT allows owner or a membership lookup; membership SELECT allows its subject (and optionally row author), INSERT/UPDATE/DELETE check organization ownership or an existing permitted role; content checks membership and role. Command-aware validation permits these write dependencies when SELECT expansion is acyclic. Self-referential SELECT policies still require a different model (e.g. a separate member directory), not disabled RLS. Roles are app records, never user-editable auth metadata. User Functions retain RLS; service grants require trusted caller authorization.",
      relationships:
        "references.scope=shared enforces a visible parent in addition to the FK. same_owner enforces shared authorship on private compatibility definitions. reference enforces only the UUID FK and requires advanced rules plus fixture coverage; use it for permission/membership records where an implicit parent-read guard would create SELECT recursion. You must explicitly authorize link/tenant assignment in INSERT/CHECK and protect it with writable.update. A reference never grants access by itself.",
      limits:
        "64 predicate nodes/table, depth 5, 8 boolean children/matches, 20 IN values. Expanded RLS planning is bounded to 256 nodes/eight dependency levels. No raw SQL, arbitrary functions, recursive SELECT policies or cyclic physical FKs. Lookups must use compatible indexed fields. Deny unsupported requirements explicitly.",
      validation:
        "Advanced plan expectations require a scenario describing tenant membership, role and row state; e.g. other_member select allowed for same-team editor and denied for another-team outsider. You may repeat actor/action with different scenarios. These record intent, not observed results. Call test_app_database_access with actual fixtures for collaborators, outsiders, denied edits, publication, revocation and tenant/role escalation. Native users stay in protected auth; roles/shares are app records.",
    },
    queries: {
      workflowChecks:
        "Guard every direct edit/delete route, and keep allowed author/editor controls available after publication or other state changes. A failed read is not empty data or not-found. After creating a resource, prove navigation reaches its saved detail/board and selectors work. Member-code/profile onboarding must work before joining/creating a workspace. Native auth user fields are id,email,name,methods; never fall back to email when storing a publicly/shared display name without a deliberate privacy requirement.",
      times:
        "PostgreSQL timestamps represent instants. datetime-local inputs represent local wall time: do not initialize them with toISOString().slice(0,16). Format local date components (or offset-adjust before slicing); convert the submitted local value back to an ISO instant. Test editing without a time change in a non-UTC timezone.",
      transport:
        "DataRequest supports {signal,timeoutMs:1..30000}. select/query(action:select) retries transport failures once within bounded per-attempt time; HTTP errors do not retry. Mutations and transactions never auto-retry. DatabaseRequestError.outcomeUncertain is true when a write response is lost/cancelled: re-read before retrying; explicit transaction retries retain the original key. Abort obsolete reads when identity/filter changes; do not let stale results overwrite a newer screen. No automatic polling is added.",
      personalViews:
        "RLS defines readable rows, not ownership of every visible record. Personal management lists must additionally filter user_id to the current native app user's id. Public/shared SELECT does not grant edit rights: hide unauthorized edit/delete controls and render a missing/inaccessible edit target as not-found or denied before showing a form. Test with two accounts, including direct edit URLs.",
      mutations:
        "database.update/remove require exactly one affected row and throw a 409 conflict when a record is absent or not writable. Display the error; never report an unconfirmed save/delete as success. Use database.query with an explicit expectedAffectedRows only when a different precondition is deliberately intended; omit it for an intentionally idempotent no-op. A selected/readable row may still be non-writable under RLS.",
      syntax:
        "database.select(table,{columns:['id','title'],filters:{status:'published'},where:{op:'and',conditions:[{column:'score',op:'gte',value:10},{column:'title',op:'contains',value:'help'}]},order:[{column:'created_at',descending:true}],limit:50})",
      filters:
        "where supports and/or, eq/ne/lt/lte/gt/gte/in/is_null/contains. Parameters are bound; contains escapes SQL wildcards and matches text case-insensitively. Legacy equality filters remain supported. Conditions combine with filters using AND.",
      pagination:
        "order has up to three fields; id is appended as a deterministic tie-breaker. after supplies each exact ordering field including id; only non-nullable sort fields and no offset. Otherwise use bounded offset 0–10000. Pages can still change between requests when other writers edit data; transactions provide a consistent business operation, not long-lived browsing snapshots.",
      aggregates:
        "select(table,{aggregate:{metrics:[{name:'total',op:'count'},{name:'amount',op:'sum',column:'amount'}],groupBy:['status']},filters,where,order:[{column:'total',descending:true}],limit,offset}). Metrics: count/sum/avg/min/max, 1–8 metrics, up to 3 groups; order names selected metrics/groups, with group tie-breakers. PostgreSQL applies RLS first. count/numeric may be decimal strings; preserve precision. No projection/cursor/include options on aggregates.",
      relationships:
        "include:[{name:'items',table:'items',foreignKey:'order_id',columns:['id','title'],limit:10}] nests visible children through their UUID FK. On an item, {name:'order',table:'orders',foreignKey:'order_id',relation:'parent',columns:['id','title']} returns its one visible parent or null. At most 2 includes and 20 children per parent. Every table retains RLS. Child lists are bounded, not complete counts; use generic aggregates for counts.",
      limits:
        "100 rows, 256 KiB result, 64 KiB query, 32 predicate nodes/depth4, 50 IN values, existing statement/lock timeouts. Ordinary browser writes still require exact id for update/delete. No browser SQL. This API adds no automatic polling, realtime or app-specific counters.",
    },
    transactions: {
      syntax:
        "database.transaction([{table:'orders',action:'insert',values:{title:'Order'},expectedAffectedRows:1},{table:'items',action:'insert',values:{order_id:{step:0,field:'id'},title:'Item'},expectedAffectedRows:1}], stableActionKey)",
      atomicity:
        "1–8 structured steps run on ONE connection/transaction/native identity with a ten-second database budget (each SQL statement at most five seconds). Mutations require expectedAffectedRows:0|1. Use filters.id plus where predicates as compare-and-set preconditions; a mismatch rolls back everything. Constraints and RLS apply. Steps may reference an earlier single-row ID in values/filters only. No nested transaction, raw SQL or arbitrary code.",
      retry:
        "Create a 16–80 character action key once per intended action (crypto.randomUUID is suitable). Keep the SAME key for retries after uncertain responses; never change the payload. Receipts bind identity, payload, trusted auth epoch/credential revision and schema revision. Native-user replay returns {replayed:true,results:[{rows:[],rowCount}]} without cached private rows; re-read under current RLS. An already trusted service caller retains its authorized saved result. Changed payload/authorization/schema conflicts; inspect before choosing a new action key.",
      functions:
        "context.data({action:'transaction',key,steps}) uses the same operation. EVERY table/action and relationship include needs its declared user/service grant. User calls retain RLS. Service calls use scoped manager authority and must validate business authorization inside the trusted Function; a visitor cannot choose service mode. External email/payment effects are not part of a PostgreSQL transaction.",
    },
    schema: {
      syntax:
        "Up to 256 tables/project, 32 custom columns/table, 8 changed tables/migration. Columns may include a typed literal default (timestamp {generated:'now'}), allowedValues:[...], numeric minimum/maximum, text minLength/maxLength (0–1048576 PostgreSQL characters; nullable remains separately controlled). Use meaningful business bounds, e.g. title minLength:1,maxLength:200, and mirror them in the form. Whitespace is not trimmed by CHECK. Existing options are immutable/inherited if omitted; required added columns need a non-null valid default. No raw CHECK expressions, arbitrary defaults/functions or destructive changes.",
      timestamps:
        "PostgreSQL supplies protected id, user_id and created_at automatically. For last-modified time add a custom timestamp column such as {name:'updated_at',type:'timestamp',nullable:false,default:{generated:'now'},onUpdate:'now'}. A fixed invoker-rights trigger sets statement time on every UPDATE (including no-op UPDATE); insertion uses the default. Omit this field from writable lists and app/service writes. It is not an optimistic concurrency token; use explicit compare-and-set predicates for that. Trusted backup INSERT recovery preserves saved timestamps. Arbitrary user triggers/functions remain unsupported.",
      indexes:
        "Primary ID and native user_id indexes already exist. Choose additional additive indexes from actual query paths, at most eight/table and 1–4 columns/index. Use a distinct local name up to 24 characters, e.g. {name:'feed_time',columns:['published','created_at']}; Bump adds the table prefix and reserves the name 'owner'. Put equality filters before sort fields; a personal time-sorted list can use ['user_id','created_at']. Uniform descending order can use a backward B-tree scan. Do not index every field or claim mixed-direction/partial/expression indexes are supported. Use unique only for a real business invariant. Validate representative queries before adding more indexes.",
      evolution:
        "Complete changed table definitions in groups of up to eight, with expectedRevision and a signed access plan. Preserve columns/indexes/references/rules/writable lists. For a destructive redesign create new nullable/default-backed fields or new tables, perform explicit bounded backfills, then migrate code; general reviewed drop/type-change workflows are separate future work.",
      boundaries:
        "Native IDs are text. accountReference:true (or {onDelete:'set_null'}) requires nullable: it clears genuinely optional links when the account is removed. {onDelete:'restrict'} permits required links and blocks referenced account deletion/incompatible recovery. Native FK indexes are automatic. No static account-ID defaults; no auth record exposure/directory or role-assignment permission is implied. Never make required/audit links nullable to force success. Arbitrary SQL functions, extensions and multi-table aggregate views remain unsupported; SQL editor DDL is narrower than typed migrations.",
    },
    testing: {
      syntax: {
        expectedRevision: 1,
        actors: ["alice", "bob"],
        fixtures: [
          {
            name: "note",
            table: "notes",
            actor: "alice",
            values: { body: "synthetic" },
          },
        ],
        cases: [
          {
            name: "author reads",
            actor: "alice",
            query: {
              table: "notes",
              action: "select",
              filters: { id: { fixture: "note" } },
            },
            expected: { fixtures: ["note"] },
          },
          {
            name: "outsider denied",
            actor: "bob",
            query: {
              table: "notes",
              action: "select",
              filters: { id: { fixture: "note" } },
            },
            expected: { denied: true },
          },
          {
            name: "signed-out visitor denied",
            actor: null,
            query: {
              table: "notes",
              action: "select",
              filters: { id: { fixture: "note" } },
            },
            expected: { denied: true },
          },
        ],
      },
      fixtures:
        "Synthetic actors/IDs only; optional guests:['name'] marks a subset of declared actors as native guests. {actor:'alice'} inserts their native text UID and {fixture:'note'} an exact synthetic record ID into non-JSON fields. JSON columns preserve literal JSON. Fixtures seed in supplied FK order using creator authority. Cases execute real runtime RLS under synthetic identities/savepoints; non-insert cases target exact filters.id:{fixture:name}. Existing customer rows cannot be targeted. All synthetic account/record/case writes roll back, even failures.",
      identities:
        "actors contains only named signed-in synthetic accounts. For EVERY signed-out/anonymous case use actor:null (JSON null), never actor:'anonymous', a guest, or an omitted actor. Do not add a signed-out identity to actors. guests is a subset of declared names and models signed-in native guests, not anonymous visitors. Public reads do not require enabling guest sign-in: use actor:null to test allowed published fixtures and denied private drafts. For INSERT a signed-in caller authors its NEW row: plan actor:'owner' or 'guest_owner'; other_member/guest_other are for existing target rows. Represent membership/role differences with distinct scenarios and real related fixtures.",
      repairBudget:
        "Group changes before retesting. Optional verification has at most three failed rounds per request; stop automatic test retries then and build normally, reporting unresolved findings for Deep Security Scan. Never disable RLS or claim missing tests passed. File edits/reads do not consume attempts or reset failures. Core build_project calls retain a separate limit of ten.",
      evidence:
        "Observed denial means PostgreSQL 42501 or zero visible/affected fixture rows. Bad queries/data/timeouts are errors, not RLS denials. expected has exactly one of denied:true, rowCount:0|1, fixtures:[]|['name']. Copy any exact expectation scenario; actor/action/outcome must match. Ownership comes from the target fixture, not labels. PRESET AND ADVANCED tables require every declared expectation plus owner/other_member/anonymous for configured SELECT/UPDATE/DELETE and owner/anonymous INSERT; enabled guests add guest_owner/guest_other (INSERT guest_owner). Include declared denials for disabled commands. Views may target an exact fixture of their base table. Test related participants/organizers versus unrelated members, active/cancelled writes, role escalation and membership revocation. Cases always roll back. At most 48/call and 64 reports/revision; focused batches merge and unrelated passes cannot clear a scenario failure. Verify for the missing list. These are real SQL tests, not browser/login proof. The ui-testing capability separately explains synthetic browser journeys.",
    },
  };
  if (!Object.hasOwn(details, topic))
    throw new AppDatabaseError(
      "Choose policies, queries, transactions, schema, testing or ui-testing.",
    );
  return { topic, version: 5, details: details[topic] };
}

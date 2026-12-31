import assert from "node:assert/strict";
import test from "node:test";

import { resolveEmulatorState } from "../src/lib/builder/emulator-state.ts";
import {
  previewRouteMatches,
  previewUrlForRoute,
  routesFromFileTree,
  routesFromProjectFiles,
} from "../src/lib/builder-routes.ts";
import {
  attachmentReferenceFilename,
  attachmentLabel,
  attachmentTextParts,
  stripAttachmentMentions,
} from "../src/lib/builder/attachment-utils.ts";
import {
  buildStaticPreviewUrl,
  normalizeBuildActivity,
  normalizeBuilderWireEvent,
  normalizeFilePayload,
  normalizeHistory,
} from "../src/lib/builder/wire-normalizer.ts";
import { settleInactiveActivities, settleInternalPublishActivities, settleRequestActivities } from "../src/lib/builder/activity-lifecycle.ts";
import {
  getStaticAssetCacheControl,
  IMMUTABLE_CACHE_CONTROL,
  REVALIDATE_CACHE_CONTROL,
} from "../server/services/staticAssetCache.ts";
import {
  resolveAgentAttachmentPath,
  toRunnerRelativePath,
} from "../server/services/attachmentPath.ts";
import {
  createCanonicalPreviewBridgeSource,
  createCanonicalRouteManifestSource,
  ensureCanonicalPreviewBridge,
  ensureCanonicalRouteManifest,
  findMissingNavigationRoutes,
  findPreviewRouteContractIssues,
  isValidPreviewBridge,
} from "../server/validation/routeConsistency.ts";

test("restores secret request cards with only their name and expected revision", () => {
  const messages = normalizeHistory([
    {
      role: "project-secret-request",
      stepId: "project-secret-request-first",
      parts: [{ text: JSON.stringify({ name: "EXAMPLE_API_KEY", expectedRevision: 2, value: "must not travel" }) }],
    },
    {
      role: "status",
      stepId: "project-secret-request-invalid",
      content: JSON.stringify({ name: "VITE_PUBLIC_KEY", expectedRevision: 0 }),
    },
  ]);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].kind, "project-secret-request");
  assert.deepEqual(messages[0].secretRequest, { name: "EXAMPLE_API_KEY", expectedRevision: 2 });
  assert.equal(messages[0].text, "");
});

test("normalizes real and mock credit envelopes to the same contract", () => {
  const real = normalizeBuilderWireEvent({
    type: "credits_updated",
    data: { creditsBalance: 83, creditsConsumed: 17, creditsRemaining: 83 },
  });
  const mockLegacy = normalizeBuilderWireEvent({
    type: "credits_updated",
    creditsBalance: 83,
    creditsConsumed: 17,
  });

  assert.equal(real.creditsBalance, mockLegacy.creditsBalance);
  assert.equal(real.creditsConsumed, mockLegacy.creditsConsumed);
  assert.equal(real.creditsRemaining, 83);
});

test("keeps the preview origin and private credentials while changing hash routes", () => {
  const routed = new URL(
    previewUrlForRoute(
      "https://proj-abc.sites.example.com/api/projects/demo/preview?v=4&token=owner-jwt",
      "/pricing?plan=pro",
    ),
  );

  assert.equal(routed.pathname, "/api/projects/demo/preview");
  assert.equal(routed.hash, "#/pricing?plan=pro");
  assert.equal(routed.searchParams.get("plan"), null);
  assert.equal(routed.searchParams.get("v"), "4");
  assert.equal(routed.searchParams.get("token"), "owner-jwt");
});

test("discovers React Router pages before the preview bridge reports", () => {
  assert.deepEqual(
    routesFromProjectFiles([
      {
        path: "src/App.tsx",
        content: `
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/pricing" element={<Pricing />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        `,
      },
      {
        path: "src/app-routes.ts",
        content: `export const APP_ROUTES = ['/', '/about'] as const;`,
      },
    ]),
    ["/", "/about", "/pricing"],
  );
});

test("does not mistake React page component filenames for URL routes", () => {
  assert.deepEqual(
    routesFromFileTree([
      {
        name: "src",
        path: "src",
        type: "folder",
        children: [
          {
            name: "pages",
            path: "src/pages",
            type: "folder",
            children: [
              { name: "Home.tsx", path: "src/pages/Home.tsx", type: "file" },
              { name: "AboutPage.tsx", path: "src/pages/AboutPage.tsx", type: "file" },
            ],
          },
        ],
      },
    ]),
    [],
  );
});

test("matches concrete preview URLs against declared dynamic routes", () => {
  assert.equal(previewRouteMatches("/destination/:id", "/destination/bali"), true);
  assert.equal(previewRouteMatches("/about", "/AboutPage"), false);
});

test("rejects generated navigation links without matching React Router pages", () => {
  const missing = findMissingNavigationRoutes([
    {
      path: "src/App.tsx",
      content: `
        import { HashRouter, Route, Routes } from "react-router-dom";
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/destinations" element={<Destinations />} />
          <Route path="/destination/:id" element={<Detail />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      `,
    },
    {
      path: "src/components/Header.tsx",
      content: `
        const links = [
          { name: "Home", path: "/" },
          { name: "Deals", path: "/deals" },
          { name: "About", path: "/about" },
        ];
        <Link to="/destinations">Destinations</Link>;
        <Link to={\`/destination/\${destination.id}\`}>View</Link>;
      `,
    },
  ]);

  assert.deepEqual(missing, [
    { route: "/about", files: ["src/components/Header.tsx"] },
    { route: "/deals", files: ["src/components/Header.tsx"] },
  ]);
});

test("accepts navigation when every destination has a matching route", () => {
  const missing = findMissingNavigationRoutes([
    {
      path: "src/App.tsx",
      content: `
        import { HashRouter, Route, Routes } from "react-router-dom";
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/about" element={<About />} />
          <Route path="/destination/:id" element={<Detail />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
        <NavLink to="/about">About</NavLink>
        <Link to={\`/destination/\${destination.id}\`}>View</Link>
      `,
    },
  ]);

  assert.deepEqual(missing, []);
});

test("rejects a React Router app that drops the Builder preview bridge", () => {
  const issues = findPreviewRouteContractIssues([
    {
      path: "src/App.tsx",
      content: `
        import { HashRouter, Route, Routes } from "react-router-dom";
        <HashRouter>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/markets" element={<Markets />} />
          </Routes>
        </HashRouter>
      `,
    },
    {
      path: "src/app-routes.ts",
      content: `
        export const APP_ROUTES = [
          { path: "/", label: "Dashboard" },
          { path: "/markets", label: "Markets" },
        ];
      `,
    },
  ]);

  assert.deepEqual(issues, [
    "APP_ROUTES must be a flat string array, not route objects.",
    "Restore src/components/BuilderPreviewBridge.tsx from the React/Vite template.",
    "Mount <BuilderPreviewBridge routes={APP_ROUTES} /> inside HashRouter.",
  ]);
});

test("accepts a synchronized route manifest and mounted preview bridge", () => {
  const issues = findPreviewRouteContractIssues([
    {
      path: "src/App.tsx",
      content: `
        import { HashRouter, Route, Routes } from "react-router-dom";
        import { APP_ROUTES } from "./app-routes";
        import { BuilderPreviewBridge } from "./components/BuilderPreviewBridge";
        <HashRouter>
          <BuilderPreviewBridge routes={APP_ROUTES} />
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/markets" element={<Markets />} />
          </Routes>
        </HashRouter>
      `,
    },
    {
      path: "src/app-routes.ts",
      content: `export const APP_ROUTES = ["/", "/markets"] as const;`,
    },
    {
      path: "src/components/BuilderPreviewBridge.tsx",
      content: `
        const source = "source: 'bump-preview'";
        const state = "bump:preview-state";
        const navigate = "bump:preview-navigate";
      `,
    },
  ]);

  assert.deepEqual(issues, []);
});

test("accepts concrete preview destinations for declared dynamic routes", () => {
  const issues = findPreviewRouteContractIssues([
    {
      path: "src/App.tsx",
      content: `
        import { HashRouter, Route, Routes } from "react-router-dom";
        import { APP_ROUTES } from "./app-routes";
        import { BuilderPreviewBridge } from "./components/BuilderPreviewBridge";
        <HashRouter>
          <BuilderPreviewBridge routes={APP_ROUTES} />
          <Routes>
            <Route path="/watch/:id" element={<Watch />} />
            <Route path="/journal/:slug" element={<JournalEntry />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </HashRouter>
      `,
    },
    {
      path: "src/app-routes.ts",
      content: `
        export const APP_ROUTES = [
          "/watch/rolex-submariner-5513-meters-first",
          "/journal/the-story-of-the-valjoux-72-chronograph",
        ] as const;
      `,
    },
    {
      path: "src/components/BuilderPreviewBridge.tsx",
      content: `
        const source = "source: 'bump-preview'";
        const state = "bump:preview-state";
        const navigate = "bump:preview-navigate";
      `,
    },
  ]);

  assert.deepEqual(issues, []);
});

test("recreates a missing route manifest from declared React Router pages", () => {
  const repaired = ensureCanonicalRouteManifest([
    {
      path: "src/App.tsx",
      content: `
        import { HashRouter, Route, Routes } from "react-router-dom";
        import { APP_ROUTES } from "./app-routes";
        import { BuilderPreviewBridge } from "./components/BuilderPreviewBridge";
        <HashRouter>
          <BuilderPreviewBridge routes={APP_ROUTES} />
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/watch/:id" element={<Watch />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </HashRouter>
      `,
    },
    {
      path: "src/components/BuilderPreviewBridge.tsx",
      content: createCanonicalPreviewBridgeSource(),
    },
  ]);

  assert.equal(repaired.repaired, true);
  assert.equal(repaired.path, "src/app-routes.ts");
  assert.equal(
    repaired.content,
    createCanonicalRouteManifestSource(["/", "/watch/:id"]),
  );
  assert.deepEqual(findPreviewRouteContractIssues(repaired.files), []);
});

test("synchronizes a stale route manifest while preserving valid concrete dynamic destinations", () => {
  const repaired = ensureCanonicalRouteManifest([
    {
      path: "src/App.tsx",
      content: `
        import { HashRouter, Route, Routes } from "react-router-dom";
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/watch/:id" element={<Watch />} />
          <Route path="/journal" element={<Journal />} />
        </Routes>
      `,
    },
    {
      path: "src/app-routes.ts",
      content: `export const APP_ROUTES = ["/", "/watch/omega-speedmaster", "/removed"] as const;`,
    },
  ]);

  assert.equal(repaired.repaired, true);
  assert.equal(
    repaired.content,
    createCanonicalRouteManifestSource(["/", "/watch/omega-speedmaster", "/journal"]),
  );
});

test("leaves an already synchronized route manifest unchanged", () => {
  const files = [
    {
      path: "src/App.tsx",
      content: `
        import { Routes, Route } from "react-router-dom";
        <Routes><Route path="/" element={<Home />} /></Routes>
      `,
    },
    {
      path: "src/app-routes.ts",
      content: createCanonicalRouteManifestSource(["/"]),
    },
  ];
  const repaired = ensureCanonicalRouteManifest(files);

  assert.equal(repaired.repaired, false);
  assert.deepEqual(repaired.files, files);
});

test("rejects concrete preview destinations outside declared dynamic routes", () => {
  const issues = findPreviewRouteContractIssues([
    {
      path: "src/App.tsx",
      content: `
        import { HashRouter, Route, Routes } from "react-router-dom";
        import { APP_ROUTES } from "./app-routes";
        import { BuilderPreviewBridge } from "./components/BuilderPreviewBridge";
        <HashRouter>
          <BuilderPreviewBridge routes={APP_ROUTES} />
          <Routes><Route path="/watch/:id" element={<Watch />} /></Routes>
        </HashRouter>
      `,
    },
    {
      path: "src/app-routes.ts",
      content: `export const APP_ROUTES = ["/journal/unrelated-entry"] as const;`,
    },
    {
      path: "src/components/BuilderPreviewBridge.tsx",
      content: `
        const source = "source: 'bump-preview'";
        const state = "bump:preview-state";
        const navigate = "bump:preview-navigate";
      `,
    },
  ]);

  assert.deepEqual(issues, [
    "Add declared routes to APP_ROUTES: /watch/:id.",
    "Remove routes not declared by <Route> from APP_ROUTES: /journal/unrelated-entry.",
  ]);
});

test("repairs an AI-authored preview bridge with the canonical Builder protocol", () => {
  const repaired = ensureCanonicalPreviewBridge([
    {
      path: "src/App.tsx",
      content: `
        import { HashRouter, Route, Routes } from "react-router-dom";
        <HashRouter>
          <Routes><Route path="/" element={<Dashboard />} /></Routes>
        </HashRouter>
      `,
    },
    {
      path: "src/components/BuilderPreviewBridge.tsx",
      content: `
        export function BuilderPreviewBridge({ routes }) {
          window.parent.postMessage({ type: "navigation", routes }, "*");
          return null;
        }
      `,
    },
  ]);

  assert.equal(repaired.repaired, true);
  assert.equal(repaired.path, "src/components/BuilderPreviewBridge.tsx");
  assert.equal(isValidPreviewBridge(repaired.content), true);
  assert.equal(
    repaired.files.find((file) => file.path === repaired.path)?.content,
    createCanonicalPreviewBridgeSource(repaired.path),
  );
});

test("leaves the canonical preview bridge unchanged", () => {
  const canonical = createCanonicalPreviewBridgeSource();
  const repaired = ensureCanonicalPreviewBridge([
    {
      path: "src/App.tsx",
      content: `
        import { HashRouter, Route, Routes } from "react-router-dom";
        <HashRouter><Routes><Route path="/" element={<Dashboard />} /></Routes></HashRouter>
      `,
    },
    {
      path: "src/components/BuilderPreviewBridge.tsx",
      content: canonical,
    },
  ]);

  assert.equal(repaired.repaired, false);
  assert.equal(repaired.files[1].content, canonical);
});

test("revalidates mutable preview files while caching hashed Vite assets", () => {
  assert.equal(getStaticAssetCacheControl("index.html"), REVALIDATE_CACHE_CONTROL);
  assert.equal(
    getStaticAssetCacheControl("images/products/i9-13900k.png"),
    REVALIDATE_CACHE_CONTROL,
  );
  assert.equal(
    getStaticAssetCacheControl("assets/company-logo.png"),
    REVALIDATE_CACHE_CONTROL,
  );
  assert.equal(
    getStaticAssetCacheControl("assets/index-CWeP2n8f.js"),
    IMMUTABLE_CACHE_CONTROL,
  );
  assert.equal(
    getStaticAssetCacheControl("assets/index-DM3hf91a.css"),
    IMMUTABLE_CACHE_CONTROL,
  );
});

test("normalizes both build event variants and publish labels", () => {
  const event = normalizeBuilderWireEvent({
    type: "build_status_update",
    step: {
      id: "publish-1",
      role: "publish",
      status: "in-progress",
      label: "Uploading to cloud preview...",
    },
  });

  assert.equal(event.type, "build_step");
  assert.deepEqual(event.step, {
    id: "publish-1",
    role: "publish",
    status: "in-progress",
    label: "Uploading to cloud preview...",
    stepId: "publish-1",
    parts: [{ text: "Uploading to cloud preview..." }],
  });
});

test("settles transient cloud-preview activity when publishing finishes", () => {
  const messages = [
    {
      id: "assistant-message",
      sender: "ai",
      text: "Your changes are ready.",
      timestamp: "2026-07-28T00:00:00.000Z",
      kind: "message",
    },
    {
      id: "activity-undefined-publish",
      sender: "ai",
      text: "",
      timestamp: "2026-07-28T00:00:01.000Z",
      kind: "activity",
      activity: {
        id: "publish-1",
        label: "Updating cloud preview",
        detail: "Uploading to cloud preview...",
        status: "running",
        tool: "publish_internal",
      },
    },
  ];

  const completed = settleInternalPublishActivities(messages, true);
  assert.deepEqual(completed.map((message) => message.id), ["assistant-message"]);

  const failed = settleInternalPublishActivities(messages, false);
  assert.equal(failed[1].activity.status, "failed");
  assert.match(failed[1].activity.detail, /last successful preview/i);
});

test("restores the latest build outcome and its actionable detail for each request", () => {
  const failure = {
    role: "build",
    requestId: "req-1",
    stepId: "build-err-1",
    status: "failed",
    parts: [{ text: "The sign-in page imports a missing module.\nFix src/pages/Login.tsx, then retry." }],
  };
  const messages = normalizeHistory([
    { role: "user", requestId: "req-1", parts: [{ text: "Add sign-in" }] },
    { role: "build", requestId: "req-1", stepId: "build-1", status: "in-progress", parts: [{ text: "Compiling..." }] },
    failure,
    { role: "assistant", requestId: "req-1", stepId: "generation-error-req-1", parts: [{ text: "The request ended before the build passed." }] },
    { role: "user", requestId: "req-2", parts: [{ text: "Fix that import" }] },
    { role: "build", requestId: "req-2", stepId: "build-2", status: "completed", parts: [{ text: "Verified." }] },
    { role: "publish", requestId: "req-2", stepId: "publish-2", status: "failed", parts: [{ text: "The upload timed out. Retry the upload." }] },
  ]);
  const activities = messages.filter((message) => message.kind === "activity");
  assert.equal(activities.length, 3);
  assert.deepEqual(activities[0].activity, normalizeBuildActivity(failure, "unused-fallback"));
  assert.equal(activities[0].activity.label, "Build failed");
  assert.equal(activities[0].id, "activity-req-1-build");
  assert.equal(activities[1].activity.label, "Build complete");
  assert.equal(activities[2].activity.label, "Cloud preview update failed");
  assert.equal(messages[2].id, "generation-error-req-1");
  assert.equal(messages[2].kind, "error");
});

test("groups legacy build phases by user turn without losing a previous request's failure", () => {
  const messages = normalizeHistory([
    { role: "human", content: "Build a page" },
    { role: "build", stepId: "build-1", status: "in-progress", content: "Compiling" },
    { role: "build", stepId: "build-err-1", status: "failed", content: "Missing module" },
    { role: "human", content: "Fix the page" },
    { role: "build", stepId: "build-2", status: "in-progress", content: "Compiling" },
    { role: "build", stepId: "build-err-2", status: "failed", content: "Missing export" },
    { role: "build", stepId: "build-3", status: "completed", content: "Verified" },
  ]);
  const activities = messages.filter((message) => message.kind === "activity");
  assert.equal(activities.length, 2);
  assert.equal(activities[0].activity.detail, "Missing module");
  assert.equal(activities[0].activity.status, "failed");
  assert.equal(activities[1].activity.status, "completed");
  assert.notEqual(activities[0].id, activities[1].id);
});

test("settles only unfinished request activities and preserves explicit build failures", () => {
  const messages = normalizeHistory([
    { role: "build", requestId: "old", status: "failed", content: "Missing module" },
    { role: "build", requestId: "current", status: "in-progress", content: "Compiling" },
    { role: "publish", requestId: "current", status: "in-progress", content: "Uploading" },
    { role: "build", requestId: "other", status: "in-progress", content: "Compiling" },
  ]);
  const settled = settleRequestActivities(messages, "current", "failed", "The runner disconnected. Retry when it is ready.");
  assert.equal(settled[0], messages[0]);
  assert.equal(settled[1].activity.label, "Build failed");
  assert.equal(settled[2].activity.label, "Cloud preview update failed");
  assert.equal(settled[1].activity.detail, "The runner disconnected. Retry when it is ready.");
  assert.equal(settled[3], messages[3]);
});

test("a detailed terminal error replaces an earlier status-only failure", () => {
  const messages = normalizeHistory([{ role: "build", requestId: "current", status: "in-progress", content: "Compiling" }]);
  const statusOnly = settleRequestActivities(messages, "current", "failed");
  const detailed = settleRequestActivities(statusOnly, "current", "failed", "The runner disconnected. Retry when it is ready.");
  const laterGeneric = settleRequestActivities(detailed, "current", "failed", "Generation ended before a successful build.");
  assert.equal(detailed[0].activity.detail, "The runner disconnected. Retry when it is ready.");
  assert.equal(laterGeneric[0].activity.detail, detailed[0].activity.detail);
});

test("history only keeps activity spinners for the actual active request", () => {
  const messages = normalizeHistory([
    { role: "build", requestId: "old", status: "in-progress", content: "Compiling" },
    { role: "build", requestId: "current", status: "in-progress", content: "Compiling" },
    { role: "build", requestId: "failed", status: "failed", content: "Missing module" },
  ]);
  const resumed = settleInactiveActivities(messages, "current");
  assert.equal(resumed[0].activity.status, "unknown");
  assert.equal(resumed[0].activity.label, "Build status unavailable");
  assert.equal(resumed[1].activity.status, "running");
  assert.equal(resumed[2].activity.detail, "Missing module");
  assert.equal(settleInactiveActivities(messages).some((message) => message.activity.status === "running"), false);
});

test("a successful cloud preview upload retains failed uploads from earlier requests", () => {
  const messages = normalizeHistory([
    { role: "publish", requestId: "old", status: "failed", content: "Upload timed out" },
    { role: "publish", requestId: "current", status: "in-progress", content: "Uploading" },
  ]);
  const settled = settleInternalPublishActivities(messages, true, "current");
  assert.deepEqual(settled, [messages[0]]);
});

test("accepts the real hierarchical pod file tree and mock virtual files", () => {
  const real = normalizeFilePayload([
    {
      name: "src",
      path: "src",
      type: "directory",
      children: [{ name: "App.tsx", path: "src/App.tsx", type: "file" }],
    },
  ]);
  assert.equal(real.fileTree[0].type, "folder");
  assert.equal(real.fileTree[0].children[0].path, "src/App.tsx");
  assert.deepEqual(real.virtualFiles, []);

  const mock = normalizeFilePayload([
    {
      path: "src/App.tsx",
      content: "export function App() {}",
      language: "tsx",
      updatedAt: "2026-07-24T00:00:00.000Z",
    },
  ]);
  assert.equal(mock.fileTree[0].type, "folder");
  assert.equal(mock.virtualFiles[0].content, "export function App() {}");
});

test("restores user images and edit groups from Web-App history", () => {
  const messages = normalizeHistory([
    {
      role: "user",
      content: "Use this image",
      requestId: "req-1",
      files: [{
        uniqueId: "hero-image.png",
        name: "Hero image",
        label: "Image 1",
        url: "/api/projects/ai-1/images/hero-image.png",
        mimeType: "image/png",
        isReference: true,
      }],
    },
    {
      role: "status",
      type: "edits",
      requestId: "req-1",
      edits: [{ path: "src/App.tsx", action: "edit" }],
    },
  ]);

  assert.equal(messages[0].files[0].id, "hero-image.png");
  assert.equal(messages[0].files[0].label, "Image 1");
  assert.equal(messages[0].files[0].isReference, true);
  assert.equal(messages[1].kind, "edits");
  assert.equal(messages[1].edits[0].path, "src/App.tsx");
});

test("keeps attachment labels compact and reference state explicit", () => {
  const unselected = normalizeHistory([{
    role: "user",
    content: "Keep this attached",
    files: [{
      id: "very-long-image-name.png",
      name: "very-long-image-name-from-a-customer-upload.png",
      url: "data:image/png;base64,abc",
      mimeType: "image/png",
    }],
  }]);

  assert.equal(unselected[0].files[0].isReference, false);
  assert.equal(attachmentLabel(unselected[0].files[0]), "Image 1");

  const selected = {
    ...unselected[0].files[0],
    label: "Image 7",
    isReference: true,
  };
  assert.equal(attachmentLabel(selected), "Image 7");
  assert.equal(
    stripAttachmentMentions(
      "Use @Image 7 in the hero and keep the original filename hidden.",
      [selected],
    ),
    "Use in the hero and keep the original filename hidden.",
  );

  const inline = attachmentTextParts(
    "Keep this text @Image 7 between this text",
    [selected],
  );
  assert.deepEqual(inline.map((part) => part.type), ["text", "reference", "text"]);
  assert.equal(inline[0].value, "Keep this text ");
  assert.equal(inline[1].file.id, selected.id);
  assert.equal(inline[2].value, " between this text");
});

test("restores Web-App database attachment tokens at their inline position", () => {
  const messages = normalizeHistory([{
    role: "user",
    content: "Use this [Attachment: server-hero-uuid.png] inside the hero text",
    files: [{
      id: "hero-file",
      name: "Customer hero image.png",
      filename: "server-hero-uuid.png",
      url: "/api/projects/ai-1/images/server-hero-uuid.png",
      mimeType: "image/png",
    }],
  }]);

  assert.equal(messages[0].files[0].isReference, true);
  assert.deepEqual(
    attachmentTextParts(messages[0].text, messages[0].files).map((part) => part.type),
    ["text", "reference", "text"],
  );
});
test("uses the old Builder's stable GCS identifier in visible attachment tokens", () => {
  const attachment = {
    id: "attachment-1",
    name: "image.png",
    label: "Image 1",
    filename: "b5f37b-image.png",
    path: "/app/.bumpai/attachments/1785230961978-27412141-b5f37b-image.png",
    url: "/api/projects/ai-1/images/b5f37b-image.png",
    type: "image/png",
    isReference: true,
  };

  assert.equal(
    attachmentReferenceFilename(attachment),
    "b5f37b-image.png",
  );
});

test("resolves old history IDs to timestamped Vite-pod attachment paths", () => {
  const available = [
    ".bumpai/attachments/1785229150027-794015272-827530-image.png",
    ".bumpai/attachments/1785230961978-27412141-b5f37b-image.png",
  ];

  assert.equal(
    resolveAgentAttachmentPath(
      "/app/.bumpai/attachments/b5f37b-image.png",
      available,
    ),
    ".bumpai/attachments/1785230961978-27412141-b5f37b-image.png",
  );
  assert.equal(toRunnerRelativePath("/app/.bumpai/attachments/file.png"), ".bumpai/attachments/file.png");
});


test("builds the signed static GCS URL used after internal publish", () => {
  const url = new URL(buildStaticPreviewUrl({
    projectId: "project-123",
    previewDomain: "sites.example.com",
    token: "short-lived-token",
    version: 4,
  }));

  assert.equal(url.hostname, "proj-project-123.sites.example.com");
  assert.equal(url.searchParams.get("v"), "4");
  assert.equal(url.searchParams.get("token"), "short-lived-token");
});

test("emulator respects creation, generation, build, restore, and ready states", () => {
  const base = {
    phase: "idle",
    projectStatus: "active",
    connectionStatus: "connected",
    podStatus: "ready",
    previewMode: "none",
    hasSuccessfulBuild: false,
    hasPreview: false,
    hasActiveRequest: false,
    isServerRestarting: false,
    hasError: false,
  };

  assert.equal(resolveEmulatorState({ ...base, projectStatus: "creating" }), "initializing");
  assert.equal(resolveEmulatorState({...base,projectStatus:"creating",phase:"failed",hasError:true}),"error");
  assert.equal(resolveEmulatorState({...base,projectStatus:"creating",phase:"failed",hasError:true,hasSuccessfulBuild:true,hasPreview:true}),"ready");
  assert.equal(resolveEmulatorState({ ...base, podStatus: "stopped" }), "idle");
  assert.equal(resolveEmulatorState({ ...base, podStatus: "stopped", connectionStatus: "reconnecting" }), "connecting");
  assert.equal(resolveEmulatorState({ ...base, podStatus: "booting", phase: "preparing", hasActiveRequest: true }), "preparing");
  assert.equal(resolveEmulatorState({ ...base, phase: "analyzing", hasActiveRequest: true }), "generating");
  assert.equal(resolveEmulatorState({ ...base, phase: "preparing", hasActiveRequest: true, hasConversationOnlyRequest: true }), "idle");
  assert.equal(resolveEmulatorState({ ...base, phase: "failed", hasConversationOnlyRequest: true }), "idle");
  assert.equal(resolveEmulatorState({ ...base, phase: "analyzing", hasActiveRequest: true, hasConversationOnlyRequest: true, hasPreview: true }), "ready");
  assert.equal(resolveEmulatorState({ ...base, phase: "failed", hasConversationOnlyRequest: true, hasError: true }), "error");
  assert.equal(resolveEmulatorState({ ...base, phase: "building", hasActiveRequest: true }), "building");
  assert.equal(resolveEmulatorState({ ...base, phase: "fixing", hasActiveRequest: true }), "fixing");
  assert.equal(resolveEmulatorState({ ...base, projectStatus: "restoring" }), "restoring");
  assert.equal(resolveEmulatorState({
    ...base,
    podStatus: "booting",
    connectionStatus: "reconnecting",
    hasSuccessfulBuild: true,
    hasPreview: true,
  }), "ready");
  assert.equal(resolveEmulatorState({
    ...base,
    phase: "failed",
    hasError: true,
    hasSuccessfulBuild: true,
    hasPreview: true,
  }), "ready");
  assert.equal(resolveEmulatorState({
    ...base,
    phase: "failed",
    hasError: true,
  }), "error");
});

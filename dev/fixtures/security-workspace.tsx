import * as React from "react";
import { createRoot } from "react-dom/client";
import { SecurityPanel } from "../../src/components/builder/security/security-panel";
function Fixture() {
  const [sent, setSent] = React.useState("");
  const [metadata, setMetadata] = React.useState("");
  return (
    <main className="h-screen bg-canvas text-fg">
      <SecurityPanel
        projectId={new URLSearchParams(location.search).get("project")!}
        active
        generationDisabledReason={null}
        onUpdateApp={(message, reviewer) => {
          setSent(message);
          setMetadata(JSON.stringify(reviewer));
        }}
      />
      {sent && (
        <p role="status" data-testid="sent-fix" className="sr-only">
          Explicitly sent: {sent}
        </p>
      )}
      {metadata && (
        <p data-testid="fix-metadata" className="sr-only">
          {metadata}
        </p>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Fixture />
  </React.StrictMode>,
);

import React, { Suspense } from "react";
import ProductExperience from "./ProductExperience.jsx";

const AgentRegistryUpdate = React.lazy(() => import("./AgentRegistryUpdate.jsx"));
const AgentCardAnchor = React.lazy(() => import("./AgentCardAnchor.jsx"));

export default function App() {
  const query = new URLSearchParams(window.location.search);
  const action = query.get("action");
  if (action === "anchor-agent-card") {
    return (
      <Suspense fallback={<main className="registry-update-main">Loading Concordium card anchor…</main>}>
        <AgentCardAnchor agentId={query.get("agentId") || ""} />
      </Suspense>
    );
  }
  if (action === "update-agent-card") {
    return (
      <Suspense fallback={<main className="registry-update-main">Loading Concordium wallet update…</main>}>
        <AgentRegistryUpdate />
      </Suspense>
    );
  }
  return <ProductExperience initialPage={window.location.pathname.toLowerCase() === "/chat" ? "chat" : "overview"} />;
}

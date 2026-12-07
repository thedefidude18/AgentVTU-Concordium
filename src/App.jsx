import React, { Suspense } from "react";
import ProductExperience from "./ProductExperience.jsx";

const AgentRegistryUpdate = React.lazy(() => import("./AgentRegistryUpdate.jsx"));

export default function App() {
  if (new URLSearchParams(window.location.search).get("action") === "update-agent-card") {
    return (
      <Suspense fallback={<main className="registry-update-main">Loading Concordium wallet update…</main>}>
        <AgentRegistryUpdate />
      </Suspense>
    );
  }
  return <ProductExperience />;
}

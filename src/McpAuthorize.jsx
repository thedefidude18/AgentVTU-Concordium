import { useEffect, useState } from "react";
import { detectConcordiumWallet } from "./concordium-wallet.js";
import { REGISTRY_UPDATE } from "./registry-update.js";
import concordiumBadge from "../concordiumbadge.svg";

async function readResponse(response) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error_description || body.error || "AgentVTU could not complete this authorization step.");
  return body;
}

export default function McpAuthorize({ providerRef }) {
  const requestId = new URLSearchParams(window.location.search).get("request_id") || "";
  const [client, setClient] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!requestId) {
      setError("This AgentVTU authorization link is incomplete.");
      return;
    }
    fetch(`/api/mcp?route=consent-info&id=${encodeURIComponent(requestId)}`, { cache: "no-store" })
      .then(readResponse)
      .then(setClient)
      .catch((cause) => setError(cause instanceof Error ? cause.message : "This authorization request is unavailable."));
  }, [requestId]);

  const authorize = async () => {
    setBusy(true);
    setError("");
    try {
      const provider = providerRef?.current || await detectConcordiumWallet();
      if (typeof provider.requestAccounts !== "function" || typeof provider.signMessage !== "function") {
        throw new Error("Connect a Concordium Wallet that supports signed-message authorization.");
      }
      const accounts = await provider.requestAccounts();
      const accountAddress = Array.isArray(accounts) ? accounts[0] : "";
      if (!accountAddress) throw new Error("No Concordium account was authorized.");
      const chain = await provider.getSelectedChain?.();
      if (typeof chain !== "string" || chain.toLowerCase() !== REGISTRY_UPDATE.testnetGenesisHash) {
        throw new Error("Switch Concordium Wallet to Testnet before authorizing AgentVTU.");
      }
      const challenge = await readResponse(await fetch("/api/chat-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "challenge", accountAddress }),
      }));
      const signature = await provider.signMessage(accountAddress, challenge.message);
      await readResponse(await fetch("/api/chat-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "verify", accountAddress, nonce: challenge.nonce, signature }),
      }));
      const response = await readResponse(await fetch("/api/mcp?route=consent-approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId }),
      }));
      window.location.assign(response.redirectUrl);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not authorize the AgentVTU connection.");
      setBusy(false);
    }
  };

  const decline = async () => {
    setBusy(true);
    try {
      const response = await readResponse(await fetch("/api/mcp?route=consent-decline", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId }),
      }));
      window.location.assign(response.redirectUrl);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not decline this request.");
      setBusy(false);
    }
  };

  const scopeLabels = {
    "vtu:read": "View your live CCD balance, agents, identity status, service orders, and confirmed agent activity",
    "vtu:checkout": "Verify service recipients, prepare VTU checkout quotes, and confirm fulfillment after a wallet payment",
    "vtu:transfer": "Prepare agent-to-agent CCD transfers and record their confirmed on-chain results",
    offline_access: "Keep this connection active with renewable access tokens",
  };

  return (
    <main className="mcp-consent-page">
      <section className="mcp-consent-card" aria-labelledby="mcp-consent-heading">
        <img className="mcp-consent-logo" src="/assets/agentvtu-icon.png" alt="AgentVTU" />
        <p className="mcp-consent-kicker">AGENTVTU MCP</p>
        <h1 id="mcp-consent-heading">Connect your VTU assistant</h1>
        {client ? (
          <>
            <p className="mcp-consent-intro"><strong>{client.clientName}</strong> is requesting access to your AgentVTU account.</p>
            <ul className="mcp-consent-scopes">
              {client.scopes.map((scope) => <li key={scope}>{scopeLabels[scope] || scope}</li>)}
            </ul>
            <p className="mcp-consent-note">Payments remain under your control. AgentVTU cannot sign or submit Concordium transactions for you.</p>
          </>
        ) : (
          <p className="mcp-consent-intro">{error || "Loading access details…"}</p>
        )}
        {error && client && <p className="mcp-consent-error" role="alert">{error}</p>}
        <div className="mcp-consent-actions">
          <button type="button" className="product-primary-button" onClick={authorize} disabled={busy || !client}>
            {busy ? "Connecting…" : "Continue with Concordium Wallet"}
          </button>
          <button type="button" className="product-outline-button" onClick={decline} disabled={busy || !requestId}>Decline access</button>
        </div>
        <div className="mcp-consent-network"><img src={concordiumBadge} alt="" /> Concordium Testnet wallet sign-in</div>
      </section>
    </main>
  );
}

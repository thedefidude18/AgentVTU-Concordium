import { useCallback, useEffect, useState } from "react";
import { detectConcordiumWallet } from "./concordium-wallet.js";

const USER_ID_STORAGE_KEY = "agentvtu.userId";

function getOrCreateUserId() {
  try {
    const existing = window.localStorage.getItem(USER_ID_STORAGE_KEY);
    if (existing) return existing;
    const created = `user_${window.crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    window.localStorage.setItem(USER_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return "user_demo_local";
  }
}

async function apiJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `Request failed (${response.status})`);
  }
  return payload;
}

export default function ConcordiumIdentityOnboarding({
  wallet,
  providerRef,
  onConnect,
  mode = "all",
  onNavigate,
}) {
  const [userId] = useState(getOrCreateUserId);
  const [statusData, setStatusData] = useState(null);
  const [agentName, setAgentName] = useState("");
  const [agentPurpose, setAgentPurpose] = useState("airtime");
  const [tokenInputs, setTokenInputs] = useState({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const refreshStatus = useCallback(async () => {
    try {
      const data = await apiJson(`/api/identity?userId=${encodeURIComponent(userId)}`);
      setStatusData(data);
    } catch (err) {
      setError(err.message);
    }
  }, [userId]);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  const user = statusData?.user;
  const agents = statusData?.agents || [];
  const isHumanVerified = user?.concordium_identity_status === "VERIFIED";

  const verifyConcordiumId = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (!wallet.account) {
        throw new Error("Connect your Concordium Browser Wallet first.");
      }
      const providerApi = providerRef?.current || await detectConcordiumWallet();
      if (typeof providerApi.requestVerifiablePresentation !== "function") {
        throw new Error("Your Concordium Browser Wallet does not support requestVerifiablePresentation. Update the extension.");
      }

      const { challenge, statement } = await apiJson("/api/identity", {
        method: "POST",
        body: JSON.stringify({
          action: "challenge",
          userId,
          concordiumAccount: wallet.account,
        }),
      });

      const presentation = await providerApi.requestVerifiablePresentation(challenge, statement);
      await apiJson("/api/identity", {
        method: "POST",
        body: JSON.stringify({
          action: "verify",
          userId,
          challenge,
          presentationJson: presentation,
        }),
      });

      setMessage("Concordium ID verified (18+ ZK proof). No personal identity data was stored.");
      await refreshStatus();
    } catch (err) {
      setError(err?.message || "Concordium ID verification failed.");
    } finally {
      setBusy(false);
    }
  };

  const createAgent = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const created = await apiJson("/api/agents", {
        method: "POST",
        body: JSON.stringify({
          action: "create",
          userId,
          name: agentName,
          purpose: agentPurpose,
          maxAmountNgn: 10000,
        }),
      });
      setAgentName("");
      setMessage(`Created ${created.agent.name} (${created.agent.verification_status}). Register its Agent Card on Concordium testnet to activate.`);
      await refreshStatus();
    } catch (err) {
      setError(err?.message || "Could not create agent.");
    } finally {
      setBusy(false);
    }
  };

  const submitAndActivate = async (agentId) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const token = (tokenInputs[agentId] || "").trim();
      if (!token) throw new Error("Enter the CIS-2 badge token address from Concordium Agent Registry.");
      await apiJson("/api/agents", {
        method: "POST",
        body: JSON.stringify({
          action: "submit-registration",
          userId,
          agentId,
          concordiumRegistryToken: token,
        }),
      });
      const verified = await apiJson("/api/agents", {
        method: "POST",
        body: JSON.stringify({
          action: "verify-activate",
          userId,
          agentId,
        }),
      });
      setMessage(`Agent ${verified.agent.name} is now ACTIVE and verified on Concordium testnet.`);
      await refreshStatus();
    } catch (err) {
      setError(err?.message || "Could not verify and activate agent.");
      await refreshStatus();
    } finally {
      setBusy(false);
    }
  };

  const testProtectedExecution = async (agentId) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await apiJson("/api/agent-execute", {
        method: "POST",
        body: JSON.stringify({
          userId,
          ownerAccount: wallet.account || user?.concordium_account,
          agentId,
          capability: "airtime_recharge",
          amountNgn: 500,
        }),
      });
      setMessage(`Authorized by middleware: ${res.agent.name} executed ${res.capability} (₦${res.amountNgn}).`);
    } catch (err) {
      setError(`Blocked by middleware: ${err.message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="product-section" style={{ display: "grid", gap: "16px" }}>
      {(mode === "all" || mode === "profile" || !isHumanVerified) && (
        <article className="product-panel" style={{ padding: "20px", display: "grid", gap: "12px" }}>
          <span className="product-eyebrow">STEP 1 · CONCORDIUM ID (VERIFY & ACCESS)</span>
          <h2 style={{ margin: 0 }}>
            {isHumanVerified ? "Verified human owner" : "Verify Concordium ID before creating agents"}
          </h2>
          <p style={{ margin: 0, opacity: 0.85 }}>
            Option A rule: one verified human owner can create multiple individually registered agents. Only proof outcomes are stored — never personal identity documents.
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "center" }}>
            <strong>Status: {user?.concordium_identity_status || "UNVERIFIED"}</strong>
            {user?.concordium_account && <code>{user.concordium_account}</code>}
          </div>
          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            {!wallet.account && (
              <button type="button" className="product-outline-button" onClick={onConnect} disabled={busy}>
                Connect Concordium Wallet
              </button>
            )}
            <button
              type="button"
              className="product-primary-button"
              onClick={verifyConcordiumId}
              disabled={busy || !wallet.account || isHumanVerified}
            >
              {isHumanVerified ? "Concordium ID Verified" : busy ? "Verifying..." : "Verify Concordium ID (18+ ZK Proof)"}
            </button>
            {mode === "profile" && isHumanVerified && onNavigate && (
              <button type="button" className="product-outline-button" onClick={() => onNavigate("create-agent")}>
                + Create New Agent
              </button>
            )}
          </div>
        </article>
      )}

      {(mode === "all" || mode === "create") && (
        <article className="product-panel" style={{ padding: "20px", display: "grid", gap: "12px" }}>
          <span className="product-eyebrow">STEP 2 · CREATE & REGISTER AGENTS</span>
          <h2 style={{ margin: 0 }}>Accountable A2A Agents</h2>
          <form onSubmit={createAgent} style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <input
              type="text"
              placeholder="Agent name (e.g. Shopping Agent)"
              value={agentName}
              onChange={(e) => setAgentName(e.target.value)}
              disabled={!isHumanVerified || busy}
              style={{ flex: "1 1 200px", padding: "8px 12px" }}
            />
            <select
              value={agentPurpose}
              onChange={(e) => setAgentPurpose(e.target.value)}
              disabled={!isHumanVerified || busy}
              style={{ padding: "8px 12px" }}
            >
              <option value="airtime">Airtime Agent</option>
              <option value="shopping">Shopping Agent</option>
              <option value="gift-cards">Gift Card Agent</option>
              <option value="bills">Bill Payment Agent</option>
            </select>
            <button type="submit" className="product-primary-button" disabled={!isHumanVerified || busy || agentName.trim().length < 2}>
              Create Agent
            </button>
          </form>

          {!isHumanVerified && (
            <p style={{ margin: 0, opacity: 0.75 }}>
              Agent creation is locked until your Concordium ID human verification is complete.
            </p>
          )}
        </article>
      )}

      {agents.length > 0 && (
        <article className="product-panel" style={{ padding: "20px", display: "grid", gap: "12px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
            <div>
              <span className="product-eyebrow">YOUR ACCOUNTABLE AGENTS</span>
              <h2 style={{ margin: "4px 0 0" }}>Registered & Pending Agents ({agents.length})</h2>
            </div>
            {mode === "profile" && onNavigate && (
              <button type="button" className="product-outline-button" onClick={() => onNavigate("create-agent")}>
                + Create Agent
              </button>
            )}
          </div>
          <div style={{ display: "grid", gap: "12px" }}>
            {agents.map((agent) => (
              <div key={agent.id} style={{ border: "1px solid var(--line)", borderRadius: "10px", padding: "14px", display: "grid", gap: "8px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
                  <strong>{agent.name} ({agent.purpose})</strong>
                  <span>Status: <strong>{agent.verification_status}</strong></span>
                </div>
                <div style={{ fontSize: "0.9rem", opacity: 0.85 }}>
                  Agent Card: <a href={`/api/agent-card?agentId=${encodeURIComponent(agent.id)}`} target="_blank" rel="noreferrer">{agent.agent_card_url}</a>
                </div>
                {agent.verification_status !== "ACTIVE" && (
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    <input
                      type="text"
                      placeholder="Paste CIS-2 badge token (e.g. JyP9WyvuUqADHx4rPBHnd)"
                      value={tokenInputs[agent.id] || agent.concordium_registry_token || ""}
                      onChange={(e) => setTokenInputs((prev) => ({ ...prev, [agent.id]: e.target.value }))}
                      style={{ flex: "1 1 240px", padding: "6px 10px" }}
                    />
                    <button type="button" className="product-outline-button" onClick={() => submitAndActivate(agent.id)} disabled={busy}>
                      Verify & Activate
                    </button>
                  </div>
                )}
                <div>
                  <button type="button" className="product-outline-button" onClick={() => testProtectedExecution(agent.id)} disabled={busy}>
                    Test Protected Execution (Airtime ₦500)
                  </button>
                </div>
              </div>
            ))}
          </div>
        </article>
      )}

      {message && <div className="product-panel" style={{ padding: "12px 16px" }} role="status">{message}</div>}
      {error && <div className="product-wallet-alert" role="alert">{error}</div>}
    </section>
  );
}

import { useCallback, useEffect, useState } from "react";
import { detectConcordiumWallet } from "./concordium-wallet.js";

const USER_ID_STORAGE_KEY = "agentvtu.userId";

const PURPOSE_OPTIONS = [
  { id: "airtime", label: "Airtime Agent", hint: "Mobile top-ups" },
  { id: "shopping", label: "Shopping Agent", hint: "Merchant checkout" },
  { id: "gift-cards", label: "Gift Card Agent", hint: "Digital gift cards" },
  { id: "bills", label: "Bill Payment Agent", hint: "Utilities & TV" },
];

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
    <section className="product-section onboarding-stack">
      {(mode === "all" || mode === "profile" || !isHumanVerified) && (
        <article className="product-panel onboarding-card">
          <div className="onboarding-card-header">
            <div>
              <span className="product-eyebrow">STEP 1 · CONCORDIUM ID (VERIFY & ACCESS)</span>
              <h2>{isHumanVerified ? "Verified human owner" : "Verify Concordium ID before creating agents"}</h2>
              <p>Verify once with a zero-knowledge 18+ proof. Only verification outcomes are stored — never personal documents.</p>
            </div>
            <span className={`onboarding-pill ${isHumanVerified ? "verified" : "pending"}`}>
              {user?.concordium_identity_status || "UNVERIFIED"}
            </span>
          </div>

          {user?.concordium_account && (
            <div className="onboarding-account-bar">
              <span>Verified owner account</span>
              <code>{user.concordium_account}</code>
            </div>
          )}

          <div className="onboarding-actions">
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
              {isHumanVerified ? "Concordium ID Verified" : busy ? "Verifying…" : "Verify Concordium ID (18+ ZK Proof)"}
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
        <article className="product-panel onboarding-card">
          <div className="onboarding-card-header">
            <div>
              <span className="product-eyebrow">STEP 2 · CREATE & REGISTER AGENTS</span>
              <h2>Accountable A2A Agents</h2>
              <p>Each agent gets its own A2A Agent Card and independent CIS-8004 badge on Concordium testnet.</p>
            </div>
            <span className={`onboarding-pill ${isHumanVerified ? "verified" : ""}`}>
              {isHumanVerified ? "READY TO CREATE" : "LOCKED"}
            </span>
          </div>

          <form className="onboarding-form" onSubmit={createAgent}>
            <label className="product-field">
              <span>Agent name</span>
              <input
                className="onboarding-input"
                type="text"
                placeholder="e.g. Shopping Agent, Airtime Agent, Gift Card Agent"
                value={agentName}
                onChange={(e) => setAgentName(e.target.value)}
                disabled={!isHumanVerified || busy}
              />
            </label>

            <div className="product-field">
              <span>Agent capability profile</span>
              <div className="onboarding-purpose-grid">
                {PURPOSE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`onboarding-purpose-chip${agentPurpose === opt.id ? " selected" : ""}`}
                    onClick={() => setAgentPurpose(opt.id)}
                    disabled={!isHumanVerified || busy}
                    aria-pressed={agentPurpose === opt.id}
                  >
                    <strong>{opt.label}</strong>
                    <small>{opt.hint}</small>
                  </button>
                ))}
              </div>
            </div>

            {!isHumanVerified && (
              <div className="onboarding-lock-banner">
                Agent creation is locked until your Concordium ID human verification is complete in Step 1.
              </div>
            )}

            <div className="onboarding-actions">
              <button
                type="submit"
                className="product-primary-button"
                disabled={!isHumanVerified || busy || agentName.trim().length < 2}
              >
                Create Agent
              </button>
            </div>
          </form>
        </article>
      )}

      {agents.length > 0 && (
        <article className="product-panel onboarding-card">
          <div className="onboarding-card-header">
            <div>
              <span className="product-eyebrow">YOUR ACCOUNTABLE AGENTS</span>
              <h2>Registered & Pending Agents ({agents.length})</h2>
            </div>
            {mode === "profile" && onNavigate && (
              <button type="button" className="product-outline-button" onClick={() => onNavigate("create-agent")}>
                + Create Agent
              </button>
            )}
          </div>

          <div className="onboarding-stack">
            {agents.map((agent) => (
              <div key={agent.id} className="onboarding-agent-item">
                <div className="onboarding-agent-top">
                  <div>
                    <strong>{agent.name}</strong> <span style={{ color: "var(--muted)" }}>· {agent.purpose}</span>
                  </div>
                  <span className={`onboarding-pill ${agent.verification_status === "ACTIVE" ? "active" : "pending"}`}>
                    {agent.verification_status}
                  </span>
                </div>
                <div className="onboarding-agent-meta">
                  <a href={`/api/agent-card?agentId=${encodeURIComponent(agent.id)}`} target="_blank" rel="noreferrer">
                    View Agent Card
                  </a>
                  {agent.concordium_registry_token && (
                    <span>Badge: <code>{agent.concordium_registry_token}</code></span>
                  )}
                </div>
                {agent.verification_status !== "ACTIVE" && (
                  <div className="onboarding-agent-activate">
                    <input
                      className="onboarding-input"
                      type="text"
                      placeholder="Paste CIS-2 badge token (e.g. JyP9WyvuUqADHx4rPBHnd)"
                      value={tokenInputs[agent.id] || agent.concordium_registry_token || ""}
                      onChange={(e) => setTokenInputs((prev) => ({ ...prev, [agent.id]: e.target.value }))}
                    />
                    <button type="button" className="product-outline-button" onClick={() => submitAndActivate(agent.id)} disabled={busy}>
                      Verify & Activate
                    </button>
                  </div>
                )}
                <div className="onboarding-actions">
                  <button type="button" className="product-outline-button" onClick={() => testProtectedExecution(agent.id)} disabled={busy}>
                    Test Protected Execution (Airtime ₦500)
                  </button>
                </div>
              </div>
            ))}
          </div>
        </article>
      )}

      {message && <div className="product-panel" style={{ padding: "14px 18px" }} role="status">{message}</div>}
      {error && <div className="product-wallet-alert" role="alert">{error}</div>}
    </section>
  );
}

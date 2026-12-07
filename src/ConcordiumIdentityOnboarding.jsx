import { useCallback, useEffect, useState } from "react";
import { detectConcordiumWallet } from "./concordium-wallet.js";

const USER_ID_STORAGE_KEY = "agentvtu.userId";

const PURPOSE_OPTIONS = [
  { id: "airtime", label: "Airtime" },
  { id: "shopping", label: "Shopping" },
  { id: "gift-cards", label: "Gift Cards" },
  { id: "bills", label: "Bills & TV" },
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
  const [anchorChecks, setAnchorChecks] = useState({});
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

  useEffect(() => {
    let active = true;
    const linkedAgents = agents.filter((agent) => agent.concordium_registry_token && agent.verification_status !== "ACTIVE");
    if (linkedAgents.length === 0) return undefined;
    setAnchorChecks((previous) => ({
      ...previous,
      ...Object.fromEntries(linkedAgents.map((agent) => [agent.id, { checking: true, anchored: false }])),
    }));
    Promise.all(linkedAgents.map(async (agent) => {
      try {
        const result = await apiJson("/api/agents", {
          method: "POST",
          body: JSON.stringify({ action: "check-card-anchor", userId, agentId: agent.id }),
        });
        return [agent.id, { checking: false, ...result }];
      } catch (reason) {
        return [agent.id, { checking: false, anchored: false, error: reason.message }];
      }
    })).then((results) => {
      if (active) setAnchorChecks((previous) => ({ ...previous, ...Object.fromEntries(results) }));
    });
    return () => {
      active = false;
    };
  }, [agents, userId]);

  useEffect(() => {
    const onFocus = () => refreshStatus();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshStatus]);

  const isHumanVerified = user?.concordium_identity_status === "VERIFIED";
  const hasAgent = agents.length > 0;
  const hasActiveAgent = agents.some((a) => a.verification_status === "ACTIVE");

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

      setMessage("Concordium ID verified. You can now create and register agents.");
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
      setMessage(`Created ${created.agent.name}. The app record is pending; register it on Concordium Testnet before linking its badge.`);
      await refreshStatus();
    } catch (err) {
      setError(err?.message || "Could not create agent.");
    } finally {
      setBusy(false);
    }
  };

  const linkBadge = async (agentId) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const token = (tokenInputs[agentId] || "").trim();
      if (!token) throw new Error("Enter the CIS-2 badge token address from Concordium Agent Registry.");
      const linked = await apiJson("/api/agents", {
        method: "POST",
        body: JSON.stringify({
          action: "submit-registration",
          userId,
          agentId,
          concordiumRegistryToken: token,
        }),
      });
      setTokenInputs((previous) => ({ ...previous, [agentId]: "" }));
      setMessage(`${linked.agent.name} badge linked. Next, anchor its final Agent Card with the owner wallet.`);
      await refreshStatus();
    } catch (err) {
      setError(err?.message || "Could not link the Registry badge.");
      await refreshStatus();
    } finally {
      setBusy(false);
    }
  };

  const verifyAndActivate = async (agentId) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const anchorCheck = await apiJson("/api/agents", {
        method: "POST",
        body: JSON.stringify({ action: "check-card-anchor", userId, agentId }),
      });
      setAnchorChecks((previous) => ({ ...previous, [agentId]: anchorCheck }));
      if (!anchorCheck.anchored) {
        throw new Error("Anchor the final Agent Card hash first, then return and retry verification.");
      }
      const verified = await apiJson("/api/agents", {
        method: "POST",
        body: JSON.stringify({
          action: "verify-activate",
          userId,
          agentId,
        }),
      });
      setMessage(`${verified.agent.name} is now ACTIVE on Concordium testnet.`);
      await refreshStatus();
    } catch (err) {
      setError(err?.message || "Could not verify and activate the agent.");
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
      setMessage(`Middleware authorized ${res.agent.name} (${res.capability}).`);
    } catch (err) {
      setError(`Blocked by middleware: ${err.message}`);
    } finally {
      setBusy(false);
    }
  };

  const step1State = wallet.account ? "done" : "current";
  const step2State = isHumanVerified ? "done" : wallet.account ? "current" : "";
  const step3State = hasAgent ? "done" : isHumanVerified ? "current" : "";
  const step4State = hasActiveAgent ? "done" : hasAgent ? "current" : "";
  const shortOwner = (wallet.account || user?.concordium_account)
    ? `${(wallet.account || user?.concordium_account).slice(0, 10)}…${(wallet.account || user?.concordium_account).slice(-6)}`
    : "Not connected";

  return (
    <section className="product-section" style={{ marginTop: mode === "create" ? 0 : undefined }}>
      <article className="stepper-card">
        <div className="stepper-head">
          <h2>{mode === "profile" ? "Concordium ID & Agents" : "Create & Register Agent"}</h2>
          <span className={`onboarding-pill ${isHumanVerified ? "verified" : "pending"}`}>
            {isHumanVerified ? "ID VERIFIED" : user?.concordium_identity_status || "UNVERIFIED"}
          </span>
        </div>

        <div className="stepper-bars" aria-label="Onboarding progress">
          <div className={`stepper-bar-item ${step1State}`}><div className="stepper-bar-track" /><span>Wallet</span></div>
          <div className={`stepper-bar-item ${step2State}`}><div className="stepper-bar-track" /><span>Concordium ID</span></div>
          <div className={`stepper-bar-item ${step3State}`}><div className="stepper-bar-track" /><span>Create Agent</span></div>
          <div className={`stepper-bar-item ${step4State}`}><div className="stepper-bar-track" /><span>Active</span></div>
        </div>

        <div className="stepper-meta">
          <div className="stepper-meta-row">
            <span>Owner</span>
            <code>{shortOwner}</code>
          </div>
          <div className="stepper-meta-row">
            <span>Network</span>
            <strong>Testnet</strong>
          </div>
          <div className="stepper-meta-row">
            <span>Privacy</span>
            <strong>ZK Proof · No PII</strong>
          </div>
        </div>

        <div className="stepper-timeline">
          <div className={`stepper-step ${step1State}`}>
            <div className="stepper-rail">
              <span className="stepper-dot">{wallet.account ? "✓" : ""}</span>
              <span className="stepper-line" />
            </div>
            <div className="stepper-body">
              <div className="stepper-body-head">
                <strong>Connect Wallet</strong>
                {!wallet.account && (
                  <button type="button" className="product-outline-button" onClick={onConnect} disabled={busy}>
                    Connect
                  </button>
                )}
              </div>
              <p className="stepper-body-sub">
                {wallet.account ? shortOwner : "Testnet account required"}
              </p>
            </div>
          </div>

          <div className={`stepper-step ${step2State}`}>
            <div className="stepper-rail">
              <span className="stepper-dot">{isHumanVerified ? "✓" : ""}</span>
              <span className="stepper-line" />
            </div>
            <div className="stepper-body">
              <div className="stepper-body-head">
                <strong>Verify Concordium ID</strong>
                {!isHumanVerified && (
                  <button
                    type="button"
                    className="product-primary-button"
                    onClick={verifyConcordiumId}
                    disabled={busy || !wallet.account}
                  >
                    {busy ? "Verifying…" : "Verify"}
                  </button>
                )}
              </div>
              <p className="stepper-body-sub">
                {isHumanVerified ? "Verified" : "One-time ZK proof"}
              </p>
            </div>
          </div>

          <div className={`stepper-step ${step3State}`}>
            <div className="stepper-rail">
              <span className="stepper-dot">{hasAgent ? "✓" : ""}</span>
              <span className="stepper-line" />
            </div>
            <div className="stepper-body">
              <div className="stepper-body-head">
                <strong>Create Agent</strong>
                {mode === "profile" && isHumanVerified && onNavigate && (
                  <button type="button" className="product-outline-button" onClick={() => onNavigate("create-agent")}>
                    Open
                  </button>
                )}
              </div>
              {(mode === "all" || mode === "create") && (
                <form className="onboarding-form" onSubmit={createAgent}>
                  <input
                    className="onboarding-input"
                    type="text"
                    placeholder="Agent name"
                    value={agentName}
                    onChange={(e) => setAgentName(e.target.value)}
                    disabled={!isHumanVerified || busy}
                  />
                  <div className="stepper-chip-row">
                    {PURPOSE_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`stepper-chip${agentPurpose === opt.id ? " selected" : ""}`}
                        onClick={() => setAgentPurpose(opt.id)}
                        disabled={!isHumanVerified || busy}
                        aria-pressed={agentPurpose === opt.id}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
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
              )}
              {!isHumanVerified && (
                <p className="stepper-body-sub">Verify ID first</p>
              )}
            </div>
          </div>

          <div className={`stepper-step ${step4State}`}>
            <div className="stepper-rail">
              <span className="stepper-dot">{hasActiveAgent ? "✓" : ""}</span>
            </div>
            <div className="stepper-body">
              <div className="stepper-body-head">
                <strong>Activate Badge ({agents.length})</strong>
              </div>
              {agents.length === 0 ? (
                <p className="stepper-body-sub">No agents yet</p>
              ) : (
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
                          Agent Card
                        </a>
                        {agent.verification_status !== "ACTIVE" && !agent.concordium_registry_token && (
                          <a href="https://testnet-agent-registry.concordium.com/" target="_blank" rel="noreferrer">
                            Register on Testnet Registry
                          </a>
                        )}
                        {agent.concordium_registry_token && (
                          <span>Badge: <code>{agent.concordium_registry_token}</code></span>
                        )}
                      </div>
                      {agent.verification_status !== "ACTIVE" && (
                        <div className="onboarding-agent-activate">
                          {!agent.concordium_registry_token ? (
                            <>
                              <label className="onboarding-agent-instruction" htmlFor={`badge-token-${agent.id}`}>
                                Register this agent on Testnet with Metadata URL left blank, then paste its CIS-2 badge token here.
                              </label>
                              <input
                                id={`badge-token-${agent.id}`}
                                className="onboarding-input"
                                type="text"
                                placeholder="CIS-2 badge token"
                                value={tokenInputs[agent.id] || ""}
                                onChange={(e) => setTokenInputs((previous) => ({ ...previous, [agent.id]: e.target.value }))}
                              />
                              <button type="button" className="product-outline-button" onClick={() => linkBadge(agent.id)} disabled={busy}>
                                Link Badge
                              </button>
                            </>
                          ) : (
                            <>
                              <div className="onboarding-agent-instruction">
                                {anchorChecks[agent.id]?.checking
                                  ? "Checking Registry card hash…"
                                  : anchorChecks[agent.id]?.anchored
                                    ? "Final card hash confirmed on-chain."
                                    : anchorChecks[agent.id]?.error
                                      ? `Registry check unavailable: ${anchorChecks[agent.id].error}`
                                      : "Anchor the final card hash before activating."}
                              </div>
                              <a
                                className="product-outline-button"
                                href={`/?action=anchor-agent-card&agentId=${encodeURIComponent(agent.id)}`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Anchor Agent Card
                              </a>
                              <button
                                type="button"
                                className="product-outline-button"
                                onClick={() => verifyAndActivate(agent.id)}
                                disabled={busy || anchorChecks[agent.id]?.checking || !anchorChecks[agent.id]?.anchored}
                              >
                                Verify & Activate
                              </button>
                            </>
                          )}
                        </div>
                      )}
                      <div className="onboarding-actions">
                        <button type="button" className="product-text-button" onClick={() => testProtectedExecution(agent.id)} disabled={busy}>
                          Test Middleware Execution →
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {message && <div className="onboarding-account-bar" role="status">{message}</div>}
        {error && <div className="product-wallet-alert" role="alert">{error}</div>}
      </article>
    </section>
  );
}

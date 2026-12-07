import { useCallback, useEffect, useState } from "react";

const USER_ID_STORAGE_KEY = "agentvtu.userId";

function readUserId() {
  try {
    return window.localStorage.getItem(USER_ID_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

export default function AgentsLeaderboard({ onOpenProfile }) {
  const [agents, setAgents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const currentUserId = readUserId();

  const loadLeaderboard = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/agents?scope=leaderboard", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not load platform agents.");
      setAgents(Array.isArray(payload.agents) ? payload.agents : []);
    } catch (err) {
      setError(err?.message || "Could not load agents.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLeaderboard();
  }, [loadLeaderboard]);

  return (
    <section className="product-section" style={{ display: "grid", gap: "16px" }}>
      <article className="product-panel" style={{ padding: "22px", display: "grid", gap: "14px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "12px" }}>
          <div>
            <span className="product-eyebrow">LEADERBOARD & PLATFORM DIRECTORY</span>
            <h2 style={{ margin: "4px 0 0" }}>Registered & Onboarding Agents</h2>
          </div>
          <div style={{ display: "flex", gap: "10px" }}>
            <button type="button" className="product-outline-button" onClick={loadLeaderboard} disabled={loading}>
              {loading ? "Refreshing..." : "Refresh"}
            </button>
            <button type="button" className="product-primary-button" onClick={onOpenProfile}>
              Manage My Agents
            </button>
          </div>
        </div>

        {error && <div className="product-wallet-alert" role="alert">{error}</div>}

        {!loading && agents.length === 0 && (
          <p style={{ margin: 0 }}>No agents registered yet. Verify Concordium ID in Profile to register the first agent.</p>
        )}

        <div style={{ display: "grid", gap: "12px" }}>
          {agents.map((agent, index) => {
            const isMine = currentUserId && agent.user_id === currentUserId;
            const shortOwner = agent.concordium_account
              ? `${agent.concordium_account.slice(0, 10)}…${agent.concordium_account.slice(-6)}`
              : "Unlinked";
            return (
              <div
                key={agent.id}
                style={{
                  border: isMine ? "2px solid #2d62ff" : "1px solid var(--line)",
                  background: isMine ? "#f4f7ff" : "#fff",
                  borderRadius: "12px",
                  padding: "16px",
                  display: "grid",
                  gap: "8px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                    <strong style={{ fontSize: "1.1rem", color: "#2d62ff" }}>#{index + 1}</strong>
                    <strong style={{ fontSize: "1.05rem" }}>{agent.name}</strong>
                    <span style={{ fontSize: "0.9rem", color: "var(--muted)" }}>· {agent.purpose}</span>
                    {isMine && (
                      <span style={{ background: "#2d62ff", color: "#fff", fontSize: "0.78rem", fontWeight: 700, padding: "2px 8px", borderRadius: "999px" }}>
                        YOUR AGENT
                      </span>
                    )}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                    <span>Verified ops: <strong>{agent.authorized_ops ?? 0}</strong></span>
                    <span style={{
                      fontWeight: 700,
                      padding: "3px 10px",
                      borderRadius: "999px",
                      fontSize: "0.85rem",
                      background: agent.verification_status === "ACTIVE" ? "#e6f7ee" : "#eef2f8",
                      color: agent.verification_status === "ACTIVE" ? "#0f7b4b" : "#3a4a5e",
                    }}>
                      {agent.verification_status}
                    </span>
                  </div>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "16px", fontSize: "0.92rem", color: "var(--muted)" }}>
                  <span>Owner: <code>{shortOwner}</code></span>
                  <span>Badge: <code>{agent.concordium_registry_token || "Pending registration"}</code></span>
                  <a href={agent.agent_card_url} target="_blank" rel="noreferrer">Agent Card</a>
                </div>
              </div>
            );
          })}
        </div>
      </article>
    </section>
  );
}

import { useCallback, useEffect, useMemo, useState } from "react";
import concordiumBadge from "../concordiumbadge.svg";

const USER_ID_STORAGE_KEY = "agentvtu.userId";

function readUserId() {
  try {
    return window.localStorage.getItem(USER_ID_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

function getDicebearAvatarUrl(seed) {
  return `https://api.dicebear.com/9.x/bottts-neutral/svg?seed=${encodeURIComponent(seed || "AgentVTU")}`;
}

export default function AgentsLeaderboard({ onOpenProfile, onOpenRegistry }) {
  const [agents, setAgents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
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

  const filteredAgents = useMemo(() => {
    const q = query.trim().toLowerCase();
    return agents.filter((agent) => {
      if (filter === "active" && agent.verification_status !== "ACTIVE") return false;
      if (filter === "mine" && (!currentUserId || agent.user_id !== currentUserId)) return false;
      if (!q) return true;
      return (
        String(agent.name || "").toLowerCase().includes(q) ||
        String(agent.purpose || "").toLowerCase().includes(q) ||
        String(agent.concordium_registry_token || "").toLowerCase().includes(q) ||
        String(agent.concordium_account || "").toLowerCase().includes(q)
      );
    });
  }, [agents, filter, query, currentUserId]);

  const rankClass = (index) => (index === 0 ? "top-1" : index === 1 ? "top-2" : index === 2 ? "top-3" : "");

  return (
    <section className="product-section" style={{ marginTop: 0 }}>
      <article className="product-panel leaderboard-shell">
        <div className="leaderboard-toolbar">
          <div className="leaderboard-search">
            <svg className="leaderboard-search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input
              type="search"
              placeholder="Search agents, badge, or owner…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <div className="leaderboard-filters">
            <button type="button" className={`leaderboard-tab${filter === "all" ? " active" : ""}`} onClick={() => setFilter("all")}>
              All ({agents.length})
            </button>
            <button type="button" className={`leaderboard-tab${filter === "active" ? " active" : ""}`} onClick={() => setFilter("active")}>
              Active
            </button>
            <button type="button" className={`leaderboard-tab${filter === "mine" ? " active" : ""}`} onClick={() => setFilter("mine")}>
              My Agents
            </button>
            {onOpenRegistry && (
              <button type="button" className="leaderboard-tab" onClick={onOpenRegistry}>
                Registry
              </button>
            )}
            <button type="button" className="product-outline-button" onClick={loadLeaderboard} disabled={loading}>
              {loading ? "Refreshing…" : "Refresh"}
            </button>
            <button type="button" className="product-primary-button" onClick={onOpenProfile}>
              + Create Agent
            </button>
          </div>
        </div>

        {error && <div className="product-wallet-alert" role="alert">{error}</div>}

        {!loading && filteredAgents.length === 0 ? (
          <div className="product-empty-state">
            <strong>No matching agents</strong>
            <p>Verify Concordium ID and create your first accountable agent to appear on the leaderboard.</p>
          </div>
        ) : (
          <>
            <div className="leaderboard-table-wrap">
              <table className="leaderboard-table">
                <thead>
                  <tr>
                    <th>Rank</th>
                    <th>Agent</th>
                    <th>Owner</th>
                    <th>Badge Token</th>
                    <th>Status</th>
                    <th>Verified Ops</th>
                    <th>Registry</th>
                    <th>Card</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAgents.map((agent, index) => {
                    const isMine = currentUserId && agent.user_id === currentUserId;
                    const shortOwner = agent.concordium_account
                      ? `${agent.concordium_account.slice(0, 8)}…${agent.concordium_account.slice(-6)}`
                      : "Unlinked";
                    const avatarUrl = getDicebearAvatarUrl(agent.id || agent.name);
                    const registryUrl = agent.concordium_registry_token
                      ? `https://agent-registry-mcp.concordium.com/v1/badge-check/${agent.concordium_registry_token}`
                      : "https://agent-registry.concordium.com/";
                    return (
                      <tr key={agent.id} className={isMine ? "is-mine" : ""}>
                        <td>
                          <span className={`leaderboard-rank ${rankClass(index)}`}>{index + 1}</span>
                        </td>
                        <td>
                          <div className="leaderboard-agent-cell">
                            <img className="leaderboard-avatar" src={avatarUrl} alt={agent.name} />
                            <div>
                              <div className="leaderboard-agent-name">
                                <strong>{agent.name}</strong>
                                {agent.verification_status === "ACTIVE" && (
                                  <img
                                    className="leaderboard-verified-badge"
                                    src={concordiumBadge}
                                    alt="Verified by Concordium"
                                    title="Verified by Concordium"
                                  />
                                )}
                                {isMine && <span className="leaderboard-mine-tag">YOU</span>}
                              </div>
                              {agent.purpose && agent.purpose !== "platform-verifier" && (
                                <div className="leaderboard-sub">{agent.purpose}</div>
                              )}
                            </div>
                          </div>
                        </td>
                        <td><code>{shortOwner}</code></td>
                        <td><code>{agent.concordium_registry_token || "Pending"}</code></td>
                        <td>
                          <span className={`onboarding-pill ${agent.verification_status === "ACTIVE" ? "active" : "pending"}`}>
                            {agent.verification_status}
                          </span>
                        </td>
                        <td><strong>{agent.authorized_ops ?? 0}</strong></td>
                        <td>
                          <a className="product-outline-button" href={registryUrl} target="_blank" rel="noreferrer">
                            Registry
                          </a>
                        </td>
                        <td>
                          <a className="product-outline-button" href={agent.agent_card_url} target="_blank" rel="noreferrer">
                            Agent Card
                          </a>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="leaderboard-mobile-list">
              {filteredAgents.map((agent, index) => {
                const isMine = currentUserId && agent.user_id === currentUserId;
                const avatarUrl = getDicebearAvatarUrl(agent.id || agent.name);
                return (
                  <div key={agent.id} className={`leaderboard-mobile-row${isMine ? " is-mine" : ""}`}>
                    <div className="leaderboard-mobile-left">
                      <span className={`leaderboard-rank ${rankClass(index)}`}>{index + 1}</span>
                      <img className="leaderboard-avatar" src={avatarUrl} alt={agent.name} />
                      <div>
                        <div className="leaderboard-agent-name">
                          <strong>{agent.name}</strong>
                          {agent.verification_status === "ACTIVE" && (
                            <img
                              className="leaderboard-verified-badge"
                              src={concordiumBadge}
                              alt="Verified by Concordium"
                            />
                          )}
                          {isMine && <span className="leaderboard-mine-tag">YOU</span>}
                        </div>
                        {agent.purpose && agent.purpose !== "platform-verifier" && (
                          <div className="leaderboard-sub">{agent.purpose}</div>
                        )}
                      </div>
                    </div>
                    <div className="leaderboard-mobile-right">
                      <strong>{agent.authorized_ops ?? 0} ops</strong>
                      <span className="leaderboard-sub">{agent.verification_status}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </article>
    </section>
  );
}

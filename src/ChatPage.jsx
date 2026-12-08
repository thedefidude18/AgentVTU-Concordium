import { useEffect, useState } from "react";
import { detectConcordiumWallet } from "./concordium-wallet.js";
import { REGISTRY_UPDATE } from "./registry-update.js";
import "./chat-page.css";

const promptSuggestions = [
  { icon: "phone", title: "Recharge airtime", prompt: "Recharge my MTN number with ₦5,000." },
  { icon: "gift", title: "Gift card checkout", prompt: "Prepare an Amazon gift card checkout for ₦5,000 to recipient@example.com." },
  { icon: "shield", title: "Check an agent", prompt: "Show me which of my agents are active on Concordium." },
  { icon: "chart", title: "Review recent orders", prompt: "Show my 10 most recent AgentVTU order statuses." },
];

function ChatIcon({ name, size = 18 }) {
  const paths = {
    add: <><path d="M12 5v14M5 12h14" /></>,
    arrow: <><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></>,
    chart: <><path d="M4 19V5M4 19h17" /><path d="m7 15 4-4 3 2 5-7" /></>,
    chevron: <><path d="m7 10 5 5 5-5" /></>,
    gift: <><path d="M20 12v9H4v-9M2 7h20v5H2zM12 7v14" /><path d="M12 7H8.5a2.5 2.5 0 1 1 2.5-2.5V7ZM12 7h3.5A2.5 2.5 0 1 0 13 4.5V7Z" /></>,
    message: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-6a7.5 7.5 0 1 1 17-3.5Z" /><path d="M8 11h8M8 14h5" /></>,
    phone: <><rect x="6" y="2.5" width="12" height="19" rx="2.5" /><path d="M10 18.5h4" /></>,
    send: <><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></>,
    shield: <><path d="M12 3 20 6v5c0 5-3.4 8.4-8 10-4.6-1.6-8-5-8-10V6z" /><path d="m9 12 2 2 4-4" /></>,
    spark: <><path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" /><path d="m19 16 .8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z" /></>,
  };

  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {paths[name] || paths.message}
    </svg>
  );
}

async function readJson(response) {
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(response.ok
      ? "Chat API returned a non-JSON response. Check that the serverless API runtime is enabled."
      : `Request failed (${response.status}).`);
  }
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

export default function ChatPage({ wallet, providerRef, onNavigate, onOpenService }) {
  const [authInfo, setAuthInfo] = useState(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [recommendedModel, setRecommendedModel] = useState(null);
  const [modelsError, setModelsError] = useState("");
  const [openRouterConsent, setOpenRouterConsent] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState("general");
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState("");
  const [actionDrafts, setActionDrafts] = useState([]);
  const [toolErrors, setToolErrors] = useState([]);
  const [chatError, setChatError] = useState("");
  const [busy, setBusy] = useState(false);

  const agents = authInfo?.agents || [];
  const authenticated = authInfo?.authenticated === true;
  const pageErrors = [...new Set([authError, modelsError, chatError].filter(Boolean))];

  useEffect(() => {
    let active = true;
    fetch("/api/chat", { cache: "no-store" })
      .then(readJson)
      .then((data) => {
        if (!active) return;
        setAuthInfo(data);
        const preferred = data.agents?.find((agent) => agent.verificationStatus === "ACTIVE") || data.agents?.[0];
        if (preferred) setSelectedAgentId(preferred.id);
      })
      .catch((error) => {
        if (active) setAuthError(error instanceof Error ? error.message : "Could not check Chat sign-in.");
      });
    fetch("/api/chat-models", { cache: "no-store" })
      .then(readJson)
      .then((data) => {
        if (active) setRecommendedModel(data.model || null);
      })
      .catch((error) => {
        if (active) setModelsError(error instanceof Error ? error.message : "OpenRouter models could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (authenticated && wallet.account && authInfo.accountAddress !== wallet.account) {
      fetch("/api/chat-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "logout" }),
      })
        .then(readJson)
        .catch(() => {
          setAuthError("The connected wallet changed. Chat sign-out could not be confirmed; refresh this page before continuing.");
        });
      setAuthInfo({ authenticated: false });
      setAuthError("The connected wallet changed. Sign in again to continue.");
      setOpenRouterConsent(false);
    }
  }, [authInfo, authenticated, wallet.account]);

  const authenticateWallet = async () => {
    setAuthBusy(true);
    setAuthError("");
    setChatError("");
    try {
      const provider = providerRef?.current || await detectConcordiumWallet();
      if (typeof provider.signMessage !== "function") {
        throw new Error("This Concordium Wallet does not support signed-message authentication. Update the wallet and try again.");
      }
      const accounts = await provider.requestAccounts();
      const accountAddress = Array.isArray(accounts) ? accounts[0] : "";
      if (!accountAddress) throw new Error("No Concordium account was authorized.");
      const chain = await provider.getSelectedChain();
      if (chain?.toLowerCase() !== REGISTRY_UPDATE.testnetGenesisHash) {
        throw new Error("Switch Concordium Wallet to Testnet before signing in to Chat.");
      }
      const challenge = await readJson(await fetch("/api/chat-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "challenge", accountAddress }),
      }));
      const signature = await provider.signMessage(accountAddress, challenge.message);
      await readJson(await fetch("/api/chat-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verify",
          accountAddress,
          nonce: challenge.nonce,
          signature,
        }),
      }));
      const status = await readJson(await fetch("/api/chat", { cache: "no-store" }));
      setAuthInfo(status);
      const preferred = status.agents?.find((agent) => agent.verificationStatus === "ACTIVE") || status.agents?.[0];
      setSelectedAgentId(preferred?.id || "general");
      setAuthError("");
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Could not authenticate this Concordium account.");
    } finally {
      setAuthBusy(false);
    }
  };

  const signOut = async () => {
    try {
      await readJson(await fetch("/api/chat-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "logout" }),
      }));
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Could not end the Chat session.");
    } finally {
      setAuthInfo({ authenticated: false });
      setMessages([]);
      setActionDrafts([]);
      setOpenRouterConsent(false);
    }
  };

  const sendMessage = async (event) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || busy || !authenticated || !openRouterConsent || !recommendedModel) return;
    setBusy(true);
    setChatError("");
    setToolErrors([]);
    const nextMessages = [
      ...messages.slice(-18).map((message) => ({ role: message.role, content: message.text })),
      { role: "user", content: text },
    ];
    try {
      const result = await readJson(await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: nextMessages,
          selectedAgentId: selectedAgentId === "general" ? "" : selectedAgentId,
          openRouterConsent,
        }),
      }));
      setMessages((current) => [
        ...current,
        { id: `${Date.now()}-user`, role: "user", text },
        { id: `${Date.now()}-assistant`, role: "assistant", text: result.message },
      ]);
      setActionDrafts((current) => [...current, ...(Array.isArray(result.drafts) ? result.drafts : [])]);
      setToolErrors(Array.isArray(result.toolErrors) ? result.toolErrors : []);
      setDraft("");
    } catch (error) {
      setChatError(error instanceof Error ? error.message : "Chat could not complete this request.");
    } finally {
      setBusy(false);
    }
  };

  const startNewChat = () => {
    setMessages([]);
    setDraft("");
    setActionDrafts([]);
    setToolErrors([]);
    setChatError("");
    setOpenRouterConsent(false);
  };

  return (
    <section className="agent-chat-page" aria-label="Agentic Chat">
      {pageErrors.map((error) => <p className="agent-chat-alert" role="alert" key={error}>{error}</p>)}

      <div className="agent-chat-layout">
        <div className="agent-chat-center">
          <div className="agent-chat-toolbar">
            <button type="button" className="agent-chat-new-button" onClick={startNewChat} disabled={busy}>
              <ChatIcon name="add" size={16} />
              <span>New chat</span>
            </button>
            <label className="agent-chat-agent-select">
              <span className="agent-chat-sr-only">Choose an agent</span>
              <select
                aria-label="Choose an agent"
                value={selectedAgentId}
                disabled={!authenticated}
                onChange={(event) => setSelectedAgentId(event.target.value)}
              >
                <option value="general">General assistant</option>
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}{agent.verificationStatus === "ACTIVE" ? "" : " · Pending"}
                  </option>
                ))}
              </select>
            </label>
            <div className="agent-chat-model" role="status" title={recommendedModel?.name || "OpenRouter selects the best free tool-capable model"}>
              <span>Best free model</span>
              {recommendedModel?.name && <small>{recommendedModel.name}</small>}
            </div>
            <div className="agent-chat-auth" role="status">
              <span className={authenticated ? "ready" : ""} />
              {authenticated ? (
                <button type="button" onClick={signOut} disabled={authBusy}>Sign out</button>
              ) : (
                <button type="button" onClick={authenticateWallet} disabled={authBusy}>
                  {authBusy ? "Signing…" : "Sign in"}
                </button>
              )}
            </div>
          </div>

          <div className="agent-chat-transcript" aria-live="polite">
            {messages.length === 0 ? (
              <div className="agent-chat-welcome">
                <h1>How can I help?</h1>
                <p>Ask about your agents, check the Registry, or prepare a checkout.</p>
                <div className="agent-chat-suggestions">
                  {promptSuggestions.map((suggestion) => (
                    <button
                      type="button"
                      key={suggestion.title}
                      onClick={() => setDraft(suggestion.prompt)}
                    >
                      <ChatIcon name={suggestion.icon} size={17} />
                      <span>{suggestion.title}</span>
                    </button>
                  ))}
                </div>
                {authenticated && agents.length === 0 && (
                  <div className="agent-chat-no-agents">
                    <span>{authInfo?.identityStatus === "VERIFIED"
                      ? "No agents are linked to this account yet."
                      : "Complete Concordium ID onboarding to create an accountable agent."}</span>
                    <button type="button" onClick={() => onNavigate("create-agent")}>
                      {authInfo?.identityStatus === "VERIFIED" ? "Create an agent" : "Open onboarding"}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="agent-chat-messages">
                {messages.map((message) => (
                  <article key={message.id} className={`agent-chat-message ${message.role}`}>
                    <span className="agent-chat-message-avatar">
                      <ChatIcon name={message.role === "user" ? "message" : "spark"} size={16} />
                    </span>
                    <div>
                      <strong>{message.role === "user" ? "You" : "AgentVTU Assistant"}</strong>
                      <p>{message.text}</p>
                    </div>
                  </article>
                ))}
                {busy && <p className="agent-chat-thinking" role="status">Thinking…</p>}
                {toolErrors.map((toolError, index) => (
                  <p className="agent-chat-tool-error" role="alert" key={`${toolError.code}-${index}`}>
                    Agent tool could not complete: {toolError.message}
                  </p>
                ))}
                {actionDrafts.map((actionDraft) => (
                  <article className="agent-chat-action-draft" key={actionDraft.id}>
                    <div className="agent-chat-draft-label"><ChatIcon name="shield" size={15} /> CHECKOUT DRAFT · NOT SUBMITTED</div>
                    <strong>{actionDraft.provider} · {actionDraft.serviceId}</strong>
                    <span>Recipient: {actionDraft.recipient}</span>
                    <span>Amount: ₦{new Intl.NumberFormat("en-NG").format(actionDraft.amountNgn)}</span>
                    <span>Agent: {actionDraft.agentName}</span>
                    <p>No order or payment has been created. Continue to the secure checkout to review the details and approve in Concordium Wallet.</p>
                    <button
                      type="button"
                      onClick={() => onOpenService(actionDraft.serviceId, {
                        provider: actionDraft.provider,
                        recipient: actionDraft.recipient,
                        amount: actionDraft.amountNgn,
                        agentId: actionDraft.agentId,
                      })}
                    >
                      Review in secure checkout <ChatIcon name="arrow" size={14} />
                    </button>
                  </article>
                ))}
              </div>
            )}
          </div>

          <form className="agent-chat-composer" onSubmit={sendMessage}>
            <label className="agent-chat-sr-only" htmlFor="agent-chat-prompt">Message your agent</label>
            <textarea
              id="agent-chat-prompt"
              rows={2}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
              placeholder={authenticated ? "Message AgentVTU…" : "Connect your Concordium wallet to start chatting…"}
              disabled={!authenticated || !recommendedModel || busy}
              maxLength={2000}
            />
            <div className="agent-chat-composer-footer">
              <label className="agent-chat-consent">
                <input
                  type="checkbox"
                  checked={openRouterConsent}
                  onChange={(event) => setOpenRouterConsent(event.target.checked)}
                />
                <span>Allow OpenRouter to process this chat and choose its best free model.</span>
              </label>
              <button type="submit" disabled={!draft.trim() || !authenticated || !openRouterConsent || !recommendedModel || busy} aria-label="Send message">
                <ChatIcon name={busy ? "spark" : "send"} size={16} />
              </button>
            </div>
          </form>
          <p className="agent-chat-disclaimer">
            It selects from free models that support AgentVTU tools. Your messages and relevant tool results are processed by OpenRouter; checkout and wallet approval stay under your control.
          </p>
        </div>
      </div>
    </section>
  );
}

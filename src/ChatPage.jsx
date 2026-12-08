import { useEffect, useRef, useState } from "react";
import { AccountAddress, AccountTransactionType, CcdAmount } from "@concordium/web-sdk";
import concordiumBadge from "../concordiumbadge.svg";
import { detectConcordiumWallet } from "./concordium-wallet.js";
import {
  clearImportedSigner,
  createConcordiumX402PaymentPayload,
  encodeX402PaymentPayload,
  getImportedSignerAddress,
  importConcordiumSignerFile,
} from "./x402-concordium-client.js";
import { REGISTRY_UPDATE } from "./registry-update.js";
import { CNGN_LOGO, mobileNetworkLabel, MOBILE_NETWORK_BRANDS } from "./service-brands.js";
import "./chat-page.css";

const promptSuggestions = [
  {
    icon: "chart",
    title: "Check CCD balance",
    description: "Get your live Testnet balance",
    prompt: "Check my live Concordium Testnet CCD balance.",
  },
  {
    icon: "send",
    title: "Send CCD",
    description: "Prepare a wallet transfer",
    prompt: "Help me send CCD. Ask me for the exact recipient Concordium account address and amount, then prepare a draft only.",
  },
  {
    icon: "phone",
    title: "Recharge airtime",
    description: "Prepare a top-up in chat",
    prompt: "I want to recharge airtime. Ask me for the provider, phone number, and exact amount in naira before preparing a checkout.",
  },
  {
    icon: "clock",
    title: "Recent orders",
    description: "Review the latest statuses",
    prompt: "Show my 10 most recent AgentVTU order statuses.",
  },
];

function ChatIcon({ name, size = 18 }) {
  const paths = {
    add: <><path d="M12 5v14M5 12h14" /></>,
    arrow: <><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></>,
    back: <><path d="M19 12H5" /><path d="m12 19-7-7 7-7" /></>,
    chart: <><path d="M4 19V5M4 19h17" /><path d="m7 15 4-4 3 2 5-7" /></>,
    check: <><path d="m5 12 4 4L19 6" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    close: <><path d="m18 6-12 12M6 6l12 12" /></>,
    copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" /></>,
    message: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-6a7.5 7.5 0 1 1 17-3.5Z" /><path d="M8 11h8M8 14h5" /></>,
    logout: <><path d="m10 17 5-5-5-5M15 12H3" /><path d="M12 3h6a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3h-6" /></>,
    phone: <><rect x="6" y="2.5" width="12" height="19" rx="2.5" /><path d="M10 18.5h4" /></>,
    refresh: <><path d="M20 7v5h-5" /><path d="M20 12a8 8 0 1 1-2.3-5.7L20 9" /></>,
    send: <><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></>,
    shield: <><path d="M12 3 20 6v5c0 5-3.4 8.4-8 10-4.6-1.6-8-5-8-10V6z" /><path d="m9 12 2 2 4-4" /></>,
    spark: <><path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" /><path d="m19 16 .8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z" /></>,
  };

  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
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
      : "The request could not be completed (" + response.status + ").");
  }
  if (!response.ok) throw new Error(data.error || "The request could not be completed (" + response.status + ").");
  return data;
}

function getStoredUserId() {
  try {
    return window.localStorage.getItem("agentvtu.userId") || "";
  } catch {
    return "";
  }
}

function readProfileGreetingName() {
  try {
    const saved = window.localStorage.getItem("agentvtu.profileName") || "";
    const clean = saved.trim().replace(/\s+/g, " ").slice(0, 48);
    if (!clean || clean.toLowerCase() === "concordium owner") return "";
    return clean;
  } catch {
    return "";
  }
}

function formatCcd(microCcd) {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  }).format(Number(microCcd) / 1_000_000);
}

function shortAddress(address) {
  if (!address || address.length < 18) return address || "—";
  return address.slice(0, 9) + "…" + address.slice(-6);
}

function restoreSavedMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.map((message) => ({
    ...message,
    actionDrafts: [],
    widgets: Array.isArray(message.widgets) ? message.widgets : [],
    actionsExpired: message.hadActions === true,
  }));
}

function formatHistoryDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Saved chat";
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
}

function formatWidgetDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function formatOrderStatus(value) {
  return String(value || "unknown").replaceAll("_", " ");
}

function InlineAssistantText({ text }) {
  const backtick = String.fromCharCode(96);
  const tokenPattern = new RegExp("(\\*\\*[^*]+\\*\\*|" + backtick + "[^" + backtick + "]+"
    + backtick + ")", "g");
  return String(text).split(tokenPattern).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith(backtick) && part.endsWith(backtick)) {
      return <code key={index}>{part.slice(1, -1)}</code>;
    }
    return part;
  });
}

function AssistantText({ text }) {
  const blocks = String(text).trim().split(/\n\s*\n/).filter(Boolean);
  return blocks.map((block, blockIndex) => {
    const lines = block.split("\n");
    const heading = block.match(/^#{1,3}\s+(.+)$/);
    if (heading) {
      return <h3 key={blockIndex}><InlineAssistantText text={heading[1]} /></h3>;
    }
    if (lines.every((line) => /^\s*[-*]\s+/.test(line))) {
      return (
        <ul key={blockIndex}>
          {lines.map((line, index) => <li key={index}><InlineAssistantText text={line.replace(/^\s*[-*]\s+/, "")} /></li>)}
        </ul>
      );
    }
    if (lines.every((line) => /^\s*\d+[.)]\s+/.test(line))) {
      return (
        <ol key={blockIndex}>
          {lines.map((line, index) => <li key={index}><InlineAssistantText text={line.replace(/^\s*\d+[.)]\s+/, "")} /></li>)}
        </ol>
      );
    }
    return (
      <p key={blockIndex}>
        {lines.map((line, index) => (
          <span key={index}>
            {index > 0 && <br />}
            <InlineAssistantText text={line} />
          </span>
        ))}
      </p>
    );
  });
}

export default function ChatPage({ wallet, providerRef, onNavigate, onBack, onOpenService }) {
  const [greetingName, setGreetingName] = useState(readProfileGreetingName);
  const [authInfo, setAuthInfo] = useState(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [recommendedModel, setRecommendedModel] = useState(null);
  const [availableModels, setAvailableModels] = useState([]);
  const [selectedModelId, setSelectedModelId] = useState("");
  const [modelsError, setModelsError] = useState("");
  const [selectedAgentId, setSelectedAgentId] = useState("general");
  const [messages, setMessages] = useState([]);
  const [conversationId, setConversationId] = useState("");
  const [conversationHistory, setConversationHistory] = useState([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [draft, setDraft] = useState("");
  const [draftState, setDraftState] = useState({});
  const [widgetRefreshBusy, setWidgetRefreshBusy] = useState(false);
  const [widgetRefreshState, setWidgetRefreshState] = useState({});
  const [orderStatusState, setOrderStatusState] = useState({});
  const [chatError, setChatError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copiedId, setCopiedId] = useState("");
  const [agentSignerAddress, setAgentSignerAddress] = useState(getImportedSignerAddress);
  const [agentSignerError, setAgentSignerError] = useState("");
  const agentSignerInputRef = useRef(null);
  const transcriptRef = useRef(null);
  const historyRequestRef = useRef(0);
  const historyAccountRef = useRef("");

  const agents = authInfo?.agents || [];
  const authenticated = authInfo?.authenticated === true;
  const activeAgent = agents.find((agent) => agent.id === selectedAgentId);
  const activeModel = availableModels.find((model) => model.id === selectedModelId) || recommendedModel;
  const pageErrors = [...new Set([authError, modelsError, chatError, ...(!historyOpen ? [historyError] : [])].filter(Boolean))];
  const accountAddress = authInfo?.accountAddress || "";
  const greetingDisplayName = greetingName
    || (authenticated ? activeAgent?.name?.trim() : "")
    || (authenticated ? "Concordium Owner" : "there");

  useEffect(() => {
    let current = true;
    fetch("/api/chat", { cache: "no-store" })
      .then(readJson)
      .then((data) => {
        if (!current) return;
        setAuthInfo(data);
        const preferred = data.agents?.find((agent) => agent.verificationStatus === "ACTIVE") || data.agents?.[0];
        if (preferred) setSelectedAgentId(preferred.id);
      })
      .catch((error) => {
        if (current) setAuthError(error instanceof Error ? error.message : "Could not check Chat sign-in.");
      });
    fetch("/api/chat-models", { cache: "no-store" })
      .then(readJson)
      .then((data) => {
        if (!current) return;
        setRecommendedModel(data.model || null);
        const models = Array.isArray(data.models) && data.models.length > 0
          ? data.models
          : data.model ? [data.model] : [];
        setAvailableModels(models);
        setSelectedModelId(data.model?.id || models[0]?.id || "");
      })
      .catch((error) => {
        if (current) setModelsError(error instanceof Error ? error.message : "The assistant model could not be loaded.");
      });
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    if (!authenticated || !accountAddress) {
      historyRequestRef.current += 1;
      historyAccountRef.current = "";
      setConversationHistory([]);
      setConversationId("");
      setMessages([]);
      setDraftState({});
      setHistoryOpen(false);
      setHistoryBusy(false);
      return undefined;
    }

    if (historyAccountRef.current && historyAccountRef.current !== accountAddress) {
      setConversationHistory([]);
      setConversationId("");
      setMessages([]);
      setDraft("");
      setDraftState({});
    }
    historyAccountRef.current = accountAddress;
    let current = true;
    const requestId = ++historyRequestRef.current;
    setHistoryBusy(true);
    setHistoryError("");
    fetch("/api/chat-history", { cache: "no-store" })
      .then(readJson)
      .then(async (data) => {
        if (!current || requestId !== historyRequestRef.current) return;
        const conversations = Array.isArray(data.conversations) ? data.conversations : [];
        setConversationHistory(conversations);
        if (conversations.length === 0) return;
        const latest = await readJson(await fetch(`/api/chat-history?id=${encodeURIComponent(conversations[0].id)}`, { cache: "no-store" }));
        if (!current || requestId !== historyRequestRef.current) return;
        const conversation = latest.conversation;
        setConversationId(conversation.id);
        setMessages(restoreSavedMessages(conversation.messages));
        setDraft("");
        setDraftState({});
      })
      .catch((error) => {
        if (current && requestId === historyRequestRef.current) {
          setHistoryError(error instanceof Error ? error.message : "Saved Chat history could not be loaded.");
        }
      })
      .finally(() => {
        if (current && requestId === historyRequestRef.current) setHistoryBusy(false);
      });

    return () => {
      current = false;
    };
  }, [accountAddress, authenticated]);

  useEffect(() => {
    const refreshGreeting = () => setGreetingName(readProfileGreetingName());
    window.addEventListener("storage", refreshGreeting);
    window.addEventListener("agentvtu:profile-name-updated", refreshGreeting);
    return () => {
      window.removeEventListener("storage", refreshGreeting);
      window.removeEventListener("agentvtu:profile-name-updated", refreshGreeting);
    };
  }, []);

  useEffect(() => {
    if (authenticated && wallet.account && accountAddress !== wallet.account) {
      fetch("/api/chat-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "logout" }),
      })
        .then(readJson)
        .catch(() => {
          setAuthError("The connected wallet changed. Sign out and sign in again before continuing.");
        });
      setAuthInfo({ authenticated: false });
      setAuthError("The connected wallet changed. Sign in again to continue.");
    }
  }, [accountAddress, authenticated, wallet.account]);

  useEffect(() => {
    const importedAddress = getImportedSignerAddress();
    if (importedAddress && importedAddress !== accountAddress) {
      clearImportedSigner();
      setAgentSignerAddress("");
      setAgentSignerError("The connected account changed. Import its account export again to sign payments.");
    }
  }, [accountAddress]);

  useEffect(() => {
    const transcript = transcriptRef.current;
    if (!transcript || messages.length === 0) return;
    transcript.scrollTo({ top: transcript.scrollHeight, behavior: "auto" });
  }, [messages, busy]);

  const updateDraftState = (id, next) => {
    setDraftState((current) => ({
      ...current,
      [id]: { ...(current[id] || {}), ...next },
    }));
  };

  const handleAgentSignerImport = async (event) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    setAgentSignerError("");
    try {
      const address = await importConcordiumSignerFile(file, accountAddress);
      setAgentSignerAddress(address);
    } catch (error) {
      setAgentSignerError(error instanceof Error ? error.message : "Could not import the Concordium account signer.");
    }
  };

  const getAuthorizedChatWallet = async () => {
    if (!accountAddress) throw new Error("Sign in to AgentVTU Chat first.");
    if (wallet.account && wallet.account !== accountAddress) {
      throw new Error("The connected wallet does not match the Chat account. Sign in again with the same account.");
    }
    const provider = providerRef?.current || await detectConcordiumWallet();
    if (typeof provider.requestAccounts !== "function" || typeof provider.sendTransaction !== "function") {
      throw new Error("This Concordium Wallet cannot authorize Testnet transfers.");
    }
    const accounts = await provider.requestAccounts();
    if (!Array.isArray(accounts) || !accounts.includes(accountAddress)) {
      throw new Error("Authorize the same Concordium account that is signed in to Chat.");
    }
    const chain = await provider.getSelectedChain?.();
    if (typeof chain !== "string" || chain.toLowerCase() !== REGISTRY_UPDATE.testnetGenesisHash) {
      throw new Error("Switch Concordium Wallet to Testnet before continuing.");
    }
    return { provider, sender: accountAddress };
  };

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
      const authAccount = Array.isArray(accounts) ? accounts[0] : "";
      if (!authAccount) throw new Error("No Concordium account was authorized.");
      const chain = await provider.getSelectedChain();
      if (typeof chain !== "string" || chain.toLowerCase() !== REGISTRY_UPDATE.testnetGenesisHash) {
        throw new Error("Switch Concordium Wallet to Testnet before signing in to Chat.");
      }
      const challenge = await readJson(await fetch("/api/chat-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "challenge", accountAddress: authAccount }),
      }));
      const signature = await provider.signMessage(authAccount, challenge.message);
      await readJson(await fetch("/api/chat-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verify",
          accountAddress: authAccount,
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

  const refreshConversationHistory = async () => {
    if (!authenticated) return;
    const requestId = ++historyRequestRef.current;
    setHistoryBusy(true);
    setHistoryError("");
    try {
      const data = await readJson(await fetch("/api/chat-history", { cache: "no-store" }));
      if (requestId === historyRequestRef.current) {
        setConversationHistory(Array.isArray(data.conversations) ? data.conversations : []);
      }
    } catch (error) {
      if (requestId === historyRequestRef.current) {
        setHistoryError(error instanceof Error ? error.message : "Saved Chat history could not be loaded.");
      }
    } finally {
      if (requestId === historyRequestRef.current) setHistoryBusy(false);
    }
  };

  const openSavedConversation = async (id) => {
    if (busy || widgetRefreshBusy) return;
    const requestId = ++historyRequestRef.current;
    setHistoryBusy(true);
    setHistoryError("");
    try {
      const data = await readJson(await fetch(`/api/chat-history?id=${encodeURIComponent(id)}`, { cache: "no-store" }));
      if (requestId !== historyRequestRef.current) return;
      const conversation = data.conversation;
      setConversationId(conversation.id);
      setMessages(restoreSavedMessages(conversation.messages));
      setDraft("");
      setDraftState({});
      setChatError("");
      setHistoryOpen(false);
    } catch (error) {
      if (requestId === historyRequestRef.current) {
        setHistoryError(error instanceof Error ? error.message : "That saved conversation could not be opened.");
      }
    } finally {
      if (requestId === historyRequestRef.current) setHistoryBusy(false);
    }
  };

  const toggleHistory = () => {
    const opening = !historyOpen;
    setHistoryOpen(opening);
    if (opening) refreshConversationHistory();
  };

  const persistConversation = async (conversationMessages, id = conversationId) => {
    const messagesToSave = conversationMessages.slice(-1000).map((message) => ({
      id: message.id,
      role: message.role,
      text: message.text,
      toolErrors: message.toolErrors,
      widgets: message.widgets,
      hadActions: Boolean(message.hadActions || message.actionsExpired || message.actionDrafts?.length),
      createdAt: message.createdAt,
    }));
    const saved = await readJson(await fetch("/api/chat-history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(id ? { id } : {}),
        title: conversationHistory.find((conversation) => conversation.id === id)?.title,
        messages: messagesToSave,
      }),
    }));
    setConversationId(saved.conversation.id);
    setConversationHistory((current) => [
      saved.conversation,
      ...current.filter((conversation) => conversation.id !== saved.conversation.id),
    ]);
    setHistoryError("");
    return saved.conversation;
  };

  const persistA2AActivity = async (text) => {
    const record = {
      id: String(Date.now()) + "-a2a-record",
      role: "assistant",
      text,
      createdAt: new Date().toISOString(),
    };
    const updatedMessages = [...messages, record];
    setMessages(updatedMessages);
    try {
      await persistConversation(updatedMessages);
    } catch (error) {
      setHistoryError(error instanceof Error
        ? "The A2A action completed, but its Chat history record could not be saved. " + error.message
        : "The A2A action completed, but its Chat history record could not be saved.");
    }
  };

  const refreshResponseWidget = async (messageId, widgetType) => {
    const stateKey = `${messageId}:${widgetType}`;
    if (!authenticated || widgetRefreshBusy || busy || historyBusy) return;
    setWidgetRefreshBusy(true);
    setWidgetRefreshState((current) => ({ ...current, [stateKey]: { busy: true, error: "" } }));
    try {
      const result = await readJson(await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: widgetType }),
      }));
      if (widgetType === "orders" && result.identityStatus === "UNVERIFIED") {
        throw new Error("I couldn't verify an AgentVTU owner profile for this wallet, so I can't refresh its orders.");
      }
      const refreshedWidget = widgetType === "balance"
        ? { type: "balance", data: { network: result.network || "testnet", balanceCcd: Number(result.balanceCcd), checkedAt: new Date().toISOString() } }
        : { type: "orders", data: { orders: Array.isArray(result.orders) ? result.orders : [], checkedAt: new Date().toISOString() } };
      const updatedMessages = messages.map((message) => message.id !== messageId
        ? message
        : { ...message, widgets: (message.widgets || []).map((widget) => widget.type === widgetType ? refreshedWidget : widget) });
      setMessages(updatedMessages);
      setWidgetRefreshState((current) => ({ ...current, [stateKey]: { busy: false, error: "" } }));
      try {
        await persistConversation(updatedMessages);
      } catch (error) {
        setHistoryError(error instanceof Error
          ? `The refreshed result arrived, but Chat history could not be saved. ${error.message}`
          : "The refreshed result arrived, but Chat history could not be saved.");
      }
    } catch (error) {
      setWidgetRefreshState((current) => ({
        ...current,
        [stateKey]: { busy: false, error: error instanceof Error ? error.message : "Could not refresh this result." },
      }));
    } finally {
      setWidgetRefreshBusy(false);
    }
  };

  const checkStoredOrderStatus = async (messageId, order) => {
    const orderId = order.id;
    const stateKey = `${messageId}:${orderId}`;
    if (!authenticated || busy || historyBusy || widgetRefreshBusy || orderStatusState[stateKey]?.busy) return;
    setOrderStatusState((current) => ({ ...current, [stateKey]: { busy: true, message: "" } }));
    try {
      const userId = getStoredUserId();
      const { sender } = await getAuthorizedChatWallet();
      const response = await fetch("/api/vtu-purchase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "requeryFulfillment", userId, ownerAccount: sender, orderId }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "VTpass status could not be checked.");
      const outcome = result.order?.fulfillment_status;
      setOrderStatusState((current) => ({
        ...current,
        [stateKey]: {
          busy: false,
          message: outcome === "FULFILLED"
            ? "VTpass confirmed delivery."
            : outcome === "FAILED"
              ? result.fulfillment?.code === "016" && result.fulfillment?.mode === "vtpass-sandbox" && order.service === "airtime" && order.provider === "MTN"
                ? "VTpass Sandbox simulated this MTN airtime as failed (016). Use 08011111111 for a simulated success. No new purchase was submitted."
                : `VTpass confirms failure${result.fulfillment?.code ? ` (code ${result.fulfillment.code})` : ""}. No new purchase was submitted.`
              : "VTpass has not confirmed delivery yet. No new purchase was submitted.",
        },
      }));
      await refreshResponseWidget(messageId, "orders");
    } catch (error) {
      setOrderStatusState((current) => ({
        ...current,
        [stateKey]: { busy: false, message: error instanceof Error ? error.message : "VTpass status could not be checked." },
      }));
    }
  };

  const signOut = async () => {
    if (widgetRefreshBusy) return;
    setAuthBusy(true);
    try {
      await readJson(await fetch("/api/chat-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "logout" }),
      }));
      setAuthInfo({ authenticated: false });
      setMessages([]);
      setConversationId("");
      setConversationHistory([]);
      setDraftState({});
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Could not end the Chat session.");
    } finally {
      setAuthBusy(false);
    }
  };

  const sendMessage = async (event) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || busy || widgetRefreshBusy || historyBusy || !authenticated || !selectedModelId) return;
    const userMessageId = String(Date.now()) + "-user";
    const userMessage = { id: userMessageId, role: "user", text, createdAt: new Date().toISOString() };
    setBusy(true);
    setChatError("");
    setDraft("");
    setMessages((current) => [...current, userMessage]);
    const recentHistory = [];
    let historyBudget = 9000;
    for (const message of [...messages].reverse()) {
      if (recentHistory.length >= 18 || historyBudget <= 0) break;
      const content = String(message.text).slice(0, Math.min(3000, historyBudget));
      if (!content) continue;
      recentHistory.unshift({ role: message.role, content });
      historyBudget -= content.length;
    }
    const nextMessages = [...recentHistory, { role: "user", content: text }];
    let savedConversationId = conversationId;
    let userTurnSaved = false;
    try {
      const savedUserTurn = await persistConversation([...messages, userMessage], savedConversationId);
      savedConversationId = savedUserTurn.id;
      userTurnSaved = true;
      const result = await readJson(await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: nextMessages,
          selectedAgentId: selectedAgentId === "general" ? "" : selectedAgentId,
          selectedModelId,
        }),
      }));
      if (result.model) setSelectedModelId(result.model);
      const assistantId = String(Date.now()) + "-assistant";
      const actionDrafts = Array.isArray(result.drafts) ? result.drafts : [];
      const widgets = Array.isArray(result.widgets) ? result.widgets : [];
      const toolErrors = Array.isArray(result.toolErrors) ? result.toolErrors : [];
      const assistantMessage = {
        id: assistantId,
        role: "assistant",
        text: result.message,
        actionDrafts,
        widgets,
        toolErrors,
        createdAt: new Date().toISOString(),
      };
      setMessages((current) => [
        ...current,
        assistantMessage,
      ]);
      try {
        await persistConversation([...messages, userMessage, assistantMessage], savedConversationId);
      } catch (error) {
        setHistoryError(error instanceof Error
          ? `The reply arrived, but Chat history could not be saved. ${error.message}`
          : "The reply arrived, but Chat history could not be saved.");
      }
    } catch (error) {
      if (!userTurnSaved) {
        setMessages((current) => current.filter((message) => message.id !== userMessageId));
        setDraft(text);
        setHistoryError(error instanceof Error
          ? `The message wasn't sent because it could not be saved. ${error.message}`
          : "The message wasn't sent because Chat history could not be saved.");
      } else {
        setChatError(error instanceof Error
          ? `Your message is saved, but the assistant could not reply. ${error.message}`
          : "Your message is saved, but the assistant could not reply.");
      }
    } finally {
      setBusy(false);
    }
  };

  const startNewChat = async () => {
    if (busy || widgetRefreshBusy || historyBusy) return;
    if (messages.length > 0) {
      setHistoryBusy(true);
      setHistoryError("");
      try {
        await persistConversation(messages);
      } catch (error) {
        setHistoryError(error instanceof Error
          ? `This chat could not be saved, so it is still open. ${error.message}`
          : "This chat could not be saved, so it is still open.");
        return;
      } finally {
        setHistoryBusy(false);
      }
    }
    setConversationId("");
    setMessages([]);
    setDraft("");
    setDraftState({});
    setChatError("");
    setHistoryError("");
    setHistoryOpen(false);
  };

  const prepareX402Quote = async (actionDraft) => {
    if (actionDraft.recipientAgent && !draftState[actionDraft.id]?.recipientAgentConfirmed) {
      updateDraftState(actionDraft.id, {
        busy: false,
        error: "Confirm that this service recipient number or account belongs to the selected recipient agent before requesting a CCD quote.",
        step: "",
      });
      return;
    }
    updateDraftState(actionDraft.id, { busy: true, error: "", step: "Requesting a live Testnet quote…" });
    try {
      const userId = getStoredUserId();
      if (!userId || authInfo?.identityStatus !== "VERIFIED") {
        throw new Error("Complete Concordium ID verification before starting a protected purchase.");
      }
      const { sender } = await getAuthorizedChatWallet();
      if (!agents.some((agent) => agent.id === actionDraft.agentId && agent.verificationStatus === "ACTIVE")) {
        throw new Error("This active agent is no longer available. Select an active agent and prepare a new checkout.");
      }
      const body = {
        userId,
        ownerAccount: sender,
        agentId: actionDraft.agentId,
        serviceId: actionDraft.serviceId,
        provider: actionDraft.provider,
        recipient: actionDraft.recipient,
        amountNgn: actionDraft.amountNgn,
        serviceDetails: actionDraft.serviceDetails || {},
      };
      const response = await fetch("/api/vtu-purchase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = await response.json().catch(() => ({}));
      if (response.status !== 402) {
        throw new Error(payload.error || "The live CCD quote could not be created.");
      }
      const accept = payload.x402?.accepts?.[0];
      if (!payload.orderId || payload.x402?.x402Version !== 2 || !accept?.payTo || !/^\d+$/.test(String(accept.amount || ""))) {
        throw new Error("The checkout service returned an invalid payment quote.");
      }
      if (accept.payTo === sender) {
        throw new Error("The checkout treasury is your own wallet, so this quote cannot be paid. Configure a separate AgentVTU treasury and request a new quote.");
      }
      if (typeof accept.extra?.feePayer !== "string" || !accept.extra.feePayer) {
        throw new Error("The checkout is missing its Concordium sponsor account. No quote was saved.");
      }
      AccountAddress.fromBase58(accept.payTo);
      AccountAddress.fromBase58(accept.extra.feePayer);
      const microCcd = BigInt(accept.amount);
      if (microCcd <= 0n) throw new Error("The checkout service returned an invalid CCD amount.");
      updateDraftState(actionDraft.id, {
        busy: false,
        error: "",
        step: "",
        quote: {
          body,
          orderId: payload.orderId,
          requirement: accept,
          resource: payload.x402.resource,
          payTo: accept.payTo,
          amountMicroCcd: String(microCcd),
          sponsored: true,
          feePayer: accept.extra.feePayer,
        },
      });
    } catch (error) {
      updateDraftState(actionDraft.id, {
        busy: false,
        error: error instanceof Error ? error.message : "The live CCD quote could not be created.",
        step: "",
      });
    }
  };

  const settleX402Purchase = async (actionDraft, payment) => {
    const paymentTo = payment.payTo || draftState[actionDraft.id]?.quote?.payTo;
    if (paymentTo && payment.body?.ownerAccount === paymentTo) {
      updateDraftState(actionDraft.id, {
        busy: false,
        error: "That transaction was sent to your own wallet, not the AgentVTU treasury. It cannot pay for this service. Request a new checkout quote.",
        step: "",
        payment,
      });
      return;
    }
    updateDraftState(actionDraft.id, {
      busy: true,
      error: "",
      step: "Confirming payment and completing the service…",
      payment,
    });
    let errorDetails = null;
    try {
      const paymentSignature = encodeX402PaymentPayload(payment.paymentPayload);
      const response = await fetch("/api/vtu-purchase", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "PAYMENT-SIGNATURE": paymentSignature,
        },
        body: JSON.stringify(payment.body),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        errorDetails = payload.details || null;
        const failure = new Error(payload.error || "Payment was submitted, but service fulfillment has not been confirmed yet.");
        failure.details = errorDetails;
        throw failure;
      }
      updateDraftState(actionDraft.id, {
        busy: false,
        error: "",
        step: "",
        payment,
        receipt: payload,
        errorDetails: null,
      });
      if (actionDraft.recipientAgent) {
        const txHash = payload.settlement?.txHash || payment.txHash;
        const explorerUrl = payload.settlement?.ccdExplorerUrl
          || (txHash ? "https://ccdexplorer.io/testnet/transaction/" + txHash : "");
        const fulfillmentStatus = payload.order?.fulfillment_status || "PENDING";
        const quoteAmountMicroCcd = draftState[actionDraft.id]?.quote?.amountMicroCcd || 0;
        await persistA2AActivity(
          "Agent-to-agent " + actionDraft.serviceId + " order: " + actionDraft.agentName + " → " + actionDraft.recipientAgent.name + ".\n\n"
          + "Service: " + actionDraft.provider + " " + actionDraft.serviceId + " · ₦" + new Intl.NumberFormat("en-NG").format(actionDraft.amountNgn) + "\n"
          + "Concordium: payment settled (" + formatCcd(quoteAmountMicroCcd) + " CCD).\n"
          + "VTpass status: " + String(fulfillmentStatus).toLowerCase().replaceAll("_", " ") + ".\n"
          + (payload.fulfillment?.requestId ? "VTpass request: " + payload.fulfillment.requestId + "\n" : "")
          + (payload.order?.id ? "Order: " + payload.order.id + "\n" : "")
          + (explorerUrl ? "[View Concordium settlement](" + explorerUrl + ")" : ""),
        );
      }
    } catch (error) {
      updateDraftState(actionDraft.id, {
        busy: false,
        error: error instanceof Error ? error.message : "Payment was submitted, but fulfillment could not be confirmed.",
        errorDetails: error?.details || errorDetails,
        step: "",
        payment,
      });
    }
  };

  const checkVtpassStatus = async (actionDraft, payment) => {
    updateDraftState(actionDraft.id, { busy: true, error: "", step: "Checking the existing VTpass request…" });
    try {
      const response = await fetch("/api/vtu-purchase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "requeryFulfillment",
          userId: payment.body?.userId,
          ownerAccount: payment.body?.ownerAccount,
          orderId: payment.orderId,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "VTpass status could not be checked.");
      if (payload.order?.fulfillment_status === "FULFILLED") {
        updateDraftState(actionDraft.id, {
          busy: false,
          error: "",
          step: "",
          payment,
          receipt: payload,
          errorDetails: null,
        });
        if (actionDraft.recipientAgent) {
          await persistA2AActivity(
            "Agent-to-agent " + actionDraft.serviceId + " order: " + actionDraft.agentName + " → " + actionDraft.recipientAgent.name + ".\n\n"
            + "VTpass status requery confirmed delivery.\n"
            + (payload.fulfillment?.requestId ? "VTpass request: " + payload.fulfillment.requestId + "\n" : "")
            + (payload.settlement?.ccdExplorerUrl ? "[View Concordium settlement](" + payload.settlement.ccdExplorerUrl + ")" : ""),
          );
        }
        return;
      }
      const fulfillment = payload.fulfillment || {};
      const failed = fulfillment.outcome === "FAILED";
      updateDraftState(actionDraft.id, {
        busy: false,
        error: failed
          ? "VTpass still reports this request as failed. No new purchase was submitted."
          : "VTpass has not confirmed delivery yet. No new purchase was submitted.",
        step: "",
        payment,
        errorDetails: {
          fulfillmentStatus: fulfillment.outcome || "PENDING",
          vtpassCode: fulfillment.code || null,
          fulfillmentMode: fulfillment.mode || null,
          serviceId: actionDraft.serviceId,
          provider: actionDraft.provider,
          vtpassRequestId: fulfillment.requestId || payload.order?.vtpass_request_id || null,
          vtpassTransactionId: fulfillment.transactionId || null,
          txHash: payload.settlement?.txHash || payment.txHash,
          ccdExplorerUrl: payload.settlement?.ccdExplorerUrl || null,
        },
      });
    } catch (error) {
      updateDraftState(actionDraft.id, {
        busy: false,
        error: error instanceof Error ? error.message : "VTpass status could not be checked. No new purchase was submitted.",
        step: "",
        payment,
      });
    }
  };

  const approveX402Purchase = async (actionDraft) => {
    const current = draftState[actionDraft.id] || {};
    if (!current.quote || current.busy || current.payment || current.receipt) return;
    updateDraftState(actionDraft.id, { busy: true, error: "", step: "Signing the x402 payment in this tab…" });
    try {
      const { sender } = await getAuthorizedChatWallet();
      if (agentSignerAddress !== sender) {
        throw new Error("Import the Concordium account export that matches your connected wallet before approving this payment.");
      }
      const paymentPayload = await createConcordiumX402PaymentPayload({
        requirement: current.quote.requirement,
        resource: current.quote.resource,
        expectedSender: sender,
      });
      const payment = {
        body: current.quote.body,
        orderId: current.quote.orderId,
        paymentPayload,
        payTo: current.quote.payTo,
        sponsored: true,
        sponsorAccount: current.quote.feePayer,
      };
      updateDraftState(actionDraft.id, { payment, step: "Signed. The Concordium facilitator is adding its sponsor signature and submitting the payment…" });
      await settleX402Purchase(actionDraft, payment);
    } catch (error) {
      updateDraftState(actionDraft.id, {
        busy: false,
        error: error instanceof Error ? error.message : "The x402 payment could not be signed.",
        step: "",
      });
    }
  };

  const sendCcdTransfer = async (actionDraft) => {
    const current = draftState[actionDraft.id] || {};
    if (current.busy || current.receipt) return;
    updateDraftState(actionDraft.id, { busy: true, error: "", step: "Waiting for Concordium Wallet…" });
    try {
      const microCcd = Number(actionDraft.amountMicroCcd);
      if (!Number.isSafeInteger(microCcd) || microCcd < 10_000 || microCcd > 1_000_000_000) {
        throw new Error("The CCD transfer draft has an invalid amount.");
      }
      const destination = AccountAddress.fromBase58(actionDraft.toAddress);
      const { provider, sender } = await getAuthorizedChatWallet();
      const txHash = await provider.sendTransaction(
        sender,
        AccountTransactionType.Transfer,
        {
          amount: CcdAmount.fromMicroCcd(BigInt(microCcd)),
          toAddress: destination,
        },
      );
      updateDraftState(actionDraft.id, {
        busy: false,
        error: "",
        step: "",
        receipt: {
          txHash,
          explorerUrl: "https://ccdexplorer.io/testnet/transaction/" + txHash,
        },
      });
      if (actionDraft.recipientAgent?.verified) {
        await persistA2AActivity(
          "Agent-to-agent CCD transfer submitted: " + actionDraft.agentName + " → " + actionDraft.recipientAgent.name + ".\n\n"
          + "Amount: " + formatCcd(microCcd) + " CCD\n"
          + "Recipient owner account: " + shortAddress(actionDraft.toAddress) + "\n"
          + "[View Concordium Testnet transaction](https://ccdexplorer.io/testnet/transaction/" + txHash + ")",
        );
      }
    } catch (error) {
      updateDraftState(actionDraft.id, {
        busy: false,
        error: error instanceof Error ? error.message : "The wallet did not complete this transfer.",
        step: "",
      });
    }
  };

  const copyAnswer = async (message) => {
    try {
      await navigator.clipboard.writeText(message.text);
      setCopiedId(message.id);
      window.setTimeout(() => setCopiedId((current) => current === message.id ? "" : current), 1400);
    } catch {
      setChatError("Your browser could not copy this response to the clipboard.");
    }
  };

  return (
    <section className="agent-chat-page" aria-label="AgentVTU Assistant">
      {pageErrors.map((error, index) => (
        <p className="agent-chat-alert" role="alert" key={String(index) + error}>{error}</p>
      ))}

      <div className="agent-chat-layout">
        <div className="agent-chat-workspace">
          <header className="agent-chat-toolbar">
            <button type="button" className="agent-chat-back" onClick={onBack} aria-label="Back to previous page">
              <ChatIcon name="back" size={19} />
            </button>
            <div className="agent-chat-toolbar-actions">
              {agents.length > 1 && (
                <label className="agent-chat-agent-picker" title="Choose the registered agent used for service actions">
                  <ChatIcon name="shield" size={14} />
                  <span className="agent-chat-sr-only">Agent for service actions</span>
                  <select
                    aria-label="Agent for service actions"
                    value={selectedAgentId}
                    onChange={(event) => setSelectedAgentId(event.target.value)}
                    disabled={busy || historyBusy || widgetRefreshBusy}
                  >
                    {agents.map((agent) => {
                      const eligible = agent.verificationStatus === "ACTIVE"
                        && agent.hasBadge
                        && ["airtime_recharge", "bill_payments"].some((capability) => agent.allowedCapabilities?.includes(capability));
                      const status = eligible
                        ? "Services ready"
                        : agent.verificationStatus === "ACTIVE" && agent.hasBadge
                          ? "Services not enabled"
                          : String(agent.verificationStatus || "Setup required").replaceAll("_", " ").toLocaleLowerCase();
                      return (
                        <option key={agent.id} value={agent.id} disabled={!eligible}>
                          {agent.name} · {status}
                        </option>
                      );
                    })}
                  </select>
                </label>
              )}
              <button
                type="button"
                className="agent-chat-history-button"
                onClick={toggleHistory}
                disabled={!authenticated || historyBusy || busy || widgetRefreshBusy}
                aria-label="Chat history"
                aria-expanded={historyOpen}
                aria-controls="agent-chat-history"
                title="Chat history"
              >
                <ChatIcon name="clock" size={16} />
                <span className="agent-chat-history-label">History</span>
              </button>
              {authenticated ? (
                <button type="button" className="agent-chat-signout" onClick={signOut} disabled={authBusy || busy || historyBusy || widgetRefreshBusy}>
                  <ChatIcon name="logout" size={15} />
                  <span className="agent-chat-signout-label">{authBusy ? "Signing out…" : "Sign out"}</span>
                </button>
              ) : (
                <button type="button" className="agent-chat-signin" onClick={authenticateWallet} disabled={authBusy}>
                  {authBusy ? "Connecting…" : "Connect wallet"}
                </button>
              )}
              <button type="button" className="agent-chat-new" onClick={startNewChat} disabled={busy || historyBusy || widgetRefreshBusy} aria-label="Start a new chat">
                <ChatIcon name="add" size={16} />
                <span>New chat</span>
              </button>
            </div>
          </header>

          {historyOpen && (
            <aside className="agent-chat-history-popover" id="agent-chat-history" aria-label="Saved conversations">
              <div className="agent-chat-history-heading">
                <strong>Chat history</strong>
                <button type="button" onClick={() => setHistoryOpen(false)} aria-label="Close chat history">
                  <ChatIcon name="close" size={16} />
                </button>
              </div>
              {historyError && <p className="agent-chat-history-error" role="alert">{historyError}</p>}
              {historyBusy ? (
                <p className="agent-chat-history-empty" role="status">Loading saved chats…</p>
              ) : conversationHistory.length === 0 ? (
                <p className="agent-chat-history-empty">Your saved conversations will appear here.</p>
              ) : (
                <div className="agent-chat-history-list">
                  {conversationHistory.map((conversation) => (
                    <button
                      type="button"
                      key={conversation.id}
                      className={conversation.id === conversationId ? "active" : ""}
                      onClick={() => openSavedConversation(conversation.id)}
                      disabled={historyBusy || busy || widgetRefreshBusy}
                    >
                      <span className="agent-chat-history-title">{conversation.title}</span>
                      <span className="agent-chat-history-meta">
                        <span>{formatHistoryDate(conversation.updatedAt)}</span>
                        <span>{conversation.messageCount} messages</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </aside>
          )}

          <div className="agent-chat-transcript" aria-live="polite" ref={transcriptRef}>
            {messages.length === 0 ? (
              <div className="agent-chat-welcome">
                <h1>Hi, {greetingDisplayName}</h1>
                <p>What can I take care of for you today?</p>
                <div className="agent-chat-suggestions" aria-label="Suggested actions">
                  {promptSuggestions.map((suggestion) => (
                    <button
                      type="button"
                      key={suggestion.title}
                      onClick={() => setDraft(suggestion.prompt)}
                      disabled={!authenticated || !selectedModelId}
                    >
                      <span className="agent-chat-suggestion-icon"><ChatIcon name={suggestion.icon} size={17} /></span>
                      <span className="agent-chat-suggestion-copy">
                        <strong>{suggestion.title}</strong>
                        <small>{suggestion.description}</small>
                      </span>
                      <ChatIcon name="arrow" size={14} />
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
                      <ChatIcon name="arrow" size={14} />
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="agent-chat-messages">
                {messages.map((message) => (
                  <article key={message.id} className={"agent-chat-message " + message.role}>
                    {message.role === "assistant" && (
                      <span className="agent-chat-message-mark"><ChatIcon name="spark" size={15} /></span>
                    )}
                    <div className="agent-chat-message-content">
                      {message.role === "user" ? (
                        <p className="agent-chat-user-text">{message.text}</p>
                      ) : (
                        <>
                          <div className="agent-chat-assistant-text"><AssistantText text={message.text} /></div>
                          <div className="agent-chat-message-tools">
                            <button type="button" onClick={() => copyAnswer(message)} aria-label="Copy response">
                              <ChatIcon name={copiedId === message.id ? "check" : "copy"} size={14} />
                              <span>{copiedId === message.id ? "Copied" : "Copy"}</span>
                            </button>
                          </div>
                        </>
                      )}
                      {message.role === "assistant" && message.widgets?.map((widget, index) => {
                        const stateKey = `${message.id}:${widget.type}`;
                        const refreshState = widgetRefreshState[stateKey] || {};
                        if (widget.type === "balance") {
                          const balance = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(Number(widget.data?.balanceCcd) || 0);
                          return (
                            <article className="agent-chat-response-widget agent-chat-balance-widget" key={stateKey + index} aria-label="Live CCD balance">
                              <div className="agent-chat-response-widget-heading">
                                <span className="agent-chat-response-widget-icon"><img src={concordiumBadge} alt="" /></span>
                                <div><small>LIVE WALLET BALANCE</small><strong>Concordium CCD · Testnet</strong></div>
                                <button type="button" onClick={() => refreshResponseWidget(message.id, "balance")} disabled={widgetRefreshBusy || busy || historyBusy} aria-label="Refresh CCD balance">
                                  <ChatIcon name="refresh" size={15} />
                                  <span>{refreshState.busy ? "Refreshing…" : "Refresh"}</span>
                                </button>
                              </div>
                              <div className="agent-chat-balance-value"><strong>{balance}</strong><span><img src={concordiumBadge} alt="" />CCD</span></div>
                              <time dateTime={widget.data?.checkedAt}>{`Updated ${formatWidgetDate(widget.data?.checkedAt)}`}</time>
                              {refreshState.error && <p className="agent-chat-response-widget-error" role="alert">{refreshState.error}</p>}
                            </article>
                          );
                        }
                        if (widget.type === "orders") {
                          const orders = Array.isArray(widget.data?.orders) ? widget.data.orders : [];
                          return (
                            <article className="agent-chat-response-widget agent-chat-orders-widget" key={stateKey + index} aria-label="Recent AgentVTU orders">
                              <div className="agent-chat-response-widget-heading">
                                <span className="agent-chat-response-widget-icon orders"><ChatIcon name="clock" size={16} /></span>
                                <div><small>ACCOUNT ACTIVITY</small><strong>Recent orders</strong></div>
                                <button type="button" onClick={() => refreshResponseWidget(message.id, "orders")} disabled={widgetRefreshBusy || busy || historyBusy} aria-label="Refresh recent orders">
                                  <ChatIcon name="refresh" size={15} />
                                  <span>{refreshState.busy ? "Refreshing…" : "Refresh"}</span>
                                </button>
                              </div>
                              {orders.length === 0 ? (
                                <p className="agent-chat-orders-empty">No AgentVTU service orders are recorded for this account yet.</p>
                              ) : (
                                <div className="agent-chat-orders-list">
                                  {orders.map((order, orderIndex) => {
                                    const orderState = orderStatusState[`${message.id}:${order.id}`] || {};
                                    const canRequery = order.paymentStatus === "SETTLED" && order.fulfillmentStatus !== "FULFILLED" && order.id;
                                    return (
                                      <div className="agent-chat-order-row" key={order.id || orderIndex}>
                                        <div className="agent-chat-order-main">
                                          <strong className="agent-chat-order-title">
                                            {MOBILE_NETWORK_BRANDS[order.provider] && <img src={MOBILE_NETWORK_BRANDS[order.provider].logo} alt="" />}
                                            {[order.service, mobileNetworkLabel(order.provider)].filter(Boolean).join(" · ") || "Service order"}
                                          </strong>
                                          <time dateTime={order.createdAt}>{formatWidgetDate(order.createdAt)}</time>
                                        </div>
                                        <strong className="agent-chat-order-amount"><img src={CNGN_LOGO} alt="" />₦{new Intl.NumberFormat("en-NG").format(Number(order.amountNgn) || 0)}</strong>
                                        <div className="agent-chat-order-statuses">
                                          <span>Payment: {formatOrderStatus(order.paymentStatus)}</span>
                                          <span>Fulfillment: {formatOrderStatus(order.fulfillmentStatus)}</span>
                                        </div>
                                        {(order.vtpassRequestId || order.explorerUrl) && (
                                          <div className="agent-chat-order-links">
                                            {order.vtpassRequestId && <a href="https://sandbox.vtpass.com/api-transactions" target="_blank" rel="noreferrer">VTpass request <code>{order.vtpassRequestId}</code></a>}
                                            {order.explorerUrl && <a href={order.explorerUrl} target="_blank" rel="noreferrer">View CCD settlement</a>}
                                          </div>
                                        )}
                                        {canRequery && (
                                          <div className="agent-chat-order-requery">
                                            <button type="button" onClick={() => checkStoredOrderStatus(message.id, order)} disabled={orderState.busy || widgetRefreshBusy || busy || historyBusy}>
                                              {orderState.busy ? "Checking VTpass…" : "Check VTpass status"}
                                            </button>
                                            <small>Status lookup only; it does not submit another purchase.</small>
                                          </div>
                                        )}
                                        {orderState.message && <small className="agent-chat-order-requery-result" role="status">{orderState.message}</small>}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                              <time className="agent-chat-orders-updated" dateTime={widget.data?.checkedAt}>{`Updated ${formatWidgetDate(widget.data?.checkedAt)}`}</time>
                              {refreshState.error && <p className="agent-chat-response-widget-error" role="alert">{refreshState.error}</p>}
                            </article>
                          );
                        }
                        return null;
                      })}
                      {message.toolErrors?.map((toolError, index) => (
                        <p className="agent-chat-tool-error" role="alert" key={toolError.code + "-" + index}>
                          {toolError.message}
                        </p>
                      ))}
                      {message.actionsExpired && (
                        <p className="agent-chat-action-footnote">
                          This saved action is inactive. Ask me to prepare a fresh draft before approving it.
                        </p>
                      )}
                      {message.actionDrafts?.map((actionDraft) => {
                        const state = draftState[actionDraft.id] || {};
                        const networkBrand = MOBILE_NETWORK_BRANDS[actionDraft.provider];
                        if (actionDraft.kind === "ccd_transfer") {
                          return (
                            <article className="agent-chat-action-card" key={actionDraft.id} aria-label="CCD transfer review">
                              <div className="agent-chat-action-card-top">
                                <span className="agent-chat-action-icon"><img src={concordiumBadge} alt="" /></span>
                                <div>
                                  <span className="agent-chat-draft-label">CONCORDIUM TESTNET</span>
                                  <h3>{actionDraft.recipientAgent?.name ? "Send CCD to " + actionDraft.recipientAgent.name : "Send CCD"}</h3>
                                </div>
                                <span className="agent-chat-review-state">Review</span>
                              </div>
                              <dl className="agent-chat-action-details">
                                <div><dt>Amount</dt><dd>{formatCcd(actionDraft.amountMicroCcd)} CCD</dd></div>
                                {actionDraft.agentName && <div><dt>Sending agent</dt><dd>{actionDraft.agentName}</dd></div>}
                                {actionDraft.recipientAgent?.name && <div><dt>Recipient agent</dt><dd>{actionDraft.recipientAgent.name}</dd></div>}
                                <div><dt>To account</dt><dd title={actionDraft.toAddress}><code>{shortAddress(actionDraft.toAddress)}</code></dd></div>
                                {actionDraft.recipientAgent?.verified && (
                                  <div>
                                    <dt>Verified badge</dt>
                                    <dd title={actionDraft.recipientAgent.badgeAddress}>
                                      <code>{shortAddress(actionDraft.recipientAgent.badgeAddress)}</code>
                                    </dd>
                                  </div>
                                )}
                              </dl>
                              {state.step && <p className="agent-chat-action-progress" role="status">{state.step}</p>}
                              {state.error && <p className="agent-chat-action-error" role="alert">{state.error}</p>}
                              {state.receipt ? (
                                <div className="agent-chat-transfer-receipt" role="status">
                                  <span>Transaction submitted to Concordium Testnet</span>
                                  <a className="agent-chat-action-link" href={state.receipt.explorerUrl} target="_blank" rel="noreferrer">
                                    View transaction <ChatIcon name="arrow" size={14} />
                                  </a>
                                </div>
                              ) : (
                                <>
                                  <button type="button" className="agent-chat-primary-action" onClick={() => sendCcdTransfer(actionDraft)} disabled={state.busy || widgetRefreshBusy || busy || historyBusy}>
                                    {state.busy ? "Waiting for wallet…" : "Review & send in Wallet"}
                                    {!state.busy && <ChatIcon name="arrow" size={15} />}
                                  </button>
                                  <p className="agent-chat-action-footnote">Nothing is sent until you approve the details in Concordium Wallet.</p>
                                </>
                              )}
                              {actionDraft.recipientAgent?.verified && !state.receipt && (
                                <p className="agent-chat-action-footnote">This transfers CCD from your connected wallet to the verified recipient agent owner account, not to the badge contract.</p>
                              )}
                            </article>
                          );
                        }
                        return (
                          <article className="agent-chat-action-card" key={actionDraft.id} aria-label="Checkout review">
                            <div className="agent-chat-action-card-top">
                              <span className="agent-chat-action-icon">
                                {networkBrand ? <img src={networkBrand.logo} alt="" /> : <ChatIcon name="phone" size={17} />}
                              </span>
                              <div>
                                <span className="agent-chat-draft-label">VTPASS SANDBOX CHECKOUT</span>
                                <h3>{mobileNetworkLabel(actionDraft.provider)} {actionDraft.serviceId}</h3>
                              </div>
                              <span className="agent-chat-review-state">Review</span>
                            </div>
                            <dl className="agent-chat-action-details">
                              <div><dt>Recipient</dt><dd>{actionDraft.recipient}</dd></div>
                              <div><dt>NGN quote</dt><dd><span className="agent-chat-currency-amount"><img src={CNGN_LOGO} alt="" />₦{new Intl.NumberFormat("en-NG").format(actionDraft.amountNgn)}</span></dd></div>
                              <div><dt>Sending agent</dt><dd>{actionDraft.agentName}</dd></div>
                              {actionDraft.recipientAgent && (
                                <div>
                                  <dt>Recipient agent</dt>
                                  <dd title={actionDraft.recipientAgent.badgeAddress}>
                                    {actionDraft.recipientAgent.name} · Registry verified
                                  </dd>
                                </div>
                              )}
                              {actionDraft.recipientAgent && (
                                <div>
                                  <dt>Registry badge</dt>
                                  <dd title={actionDraft.recipientAgent.badgeAddress}>
                                    <code>{shortAddress(actionDraft.recipientAgent.badgeAddress)}</code>
                                  </dd>
                                </div>
                              )}
                              {actionDraft.serviceDetails?.variationName && <div><dt>Plan</dt><dd>{actionDraft.serviceDetails.variationName}</dd></div>}
                              {actionDraft.serviceDetails?.meterType && <div><dt>Meter</dt><dd>{actionDraft.serviceDetails.meterType}</dd></div>}
                              {actionDraft.serviceDetails?.contactPhone && <div><dt>Contact phone</dt><dd>{actionDraft.serviceDetails.contactPhone}</dd></div>}
                              {actionDraft.serviceDetails?.verification?.customerName && <div><dt>Verified customer</dt><dd>{actionDraft.serviceDetails.verification.customerName}</dd></div>}
                              {actionDraft.serviceDetails?.accountName && <div><dt>Smile account</dt><dd>{actionDraft.serviceDetails.accountName}</dd></div>}
                              {state.quote && <div><dt>Quoted payment</dt><dd><span className="agent-chat-currency-amount"><img src={concordiumBadge} alt="" />{formatCcd(state.quote.amountMicroCcd)} CCD</span></dd></div>}
                              {state.quote && <div><dt>Pay to</dt><dd title={state.quote.payTo}><code>{shortAddress(state.quote.payTo)}</code></dd></div>}
                              {state.quote && <div><dt>Network fee</dt><dd>{state.quote.sponsored ? `Sponsored by ${shortAddress(state.quote.feePayer)}` : "Paid by sender"}</dd></div>}
                            </dl>
                            {actionDraft.recipientAgent && !state.quote && !state.payment && !state.receipt && (
                              <label className="agent-chat-recipient-confirm">
                                <input
                                  type="checkbox"
                                  checked={state.recipientAgentConfirmed === true}
                                  onChange={(event) => updateDraftState(actionDraft.id, {
                                    recipientAgentConfirmed: event.target.checked,
                                    error: "",
                                  })}
                                />
                                <span>
                                  I confirmed <strong>{actionDraft.recipient}</strong> with <strong>{actionDraft.recipientAgent.name}</strong> as the correct service recipient.
                                </span>
                              </label>
                            )}
                            {state.step && <p className="agent-chat-action-progress" role="status">{state.step}</p>}
                            {state.error && (
                              <div className="agent-chat-action-error" role="alert">
                                <p>{state.error}</p>
                                {state.errorDetails?.vtpassRequestId && <span>VTpass request ID: <code>{state.errorDetails.vtpassRequestId}</code> · <a href="https://sandbox.vtpass.com/api-transactions" target="_blank" rel="noreferrer">Open VTpass API Transactions</a></span>}
                                {state.errorDetails?.vtpassCode === "016" && state.errorDetails?.fulfillmentMode === "vtpass-sandbox" && state.errorDetails?.serviceId === "airtime" && state.errorDetails?.provider === "MTN" && (
                                  <span>For MTN Sandbox success testing, use its documented test number <code>08011111111</code>. This only simulates a sandbox success; it does not top up a real phone.</span>
                                )}
                                {state.errorDetails?.sponsorAccount && <span>Sponsored by <code>{shortAddress(state.errorDetails.sponsorAccount)}</code></span>}
                                {state.errorDetails?.settlementMode && <span>Settlement: {state.errorDetails.settlementMode}</span>}
                                {state.errorDetails?.ccdExplorerUrl && <a href={state.errorDetails.ccdExplorerUrl} target="_blank" rel="noreferrer">View settled CCD payment</a>}
                              </div>
                            )}
                            {state.receipt ? (
                              <div className="agent-chat-action-success" role="status">
                                <ChatIcon name={state.receipt.order?.fulfillment_status === "FULFILLED" ? "check" : "clock"} size={16} />
                                <span>{state.receipt.order?.fulfillment_status === "FULFILLED" ? "Service fulfilled" : "VTpass is still processing"}</span>
                                {state.receipt.fulfillment?.requestId && <small>VTpass request: <code>{state.receipt.fulfillment.requestId}</code></small>}
                                {state.receipt.fulfillment?.transactionId && <small>VTpass transaction: <code>{state.receipt.fulfillment.transactionId}</code></small>}
                                {state.receipt.fulfillment?.purchasedCode && <small>VTpass delivery detail: <code>{state.receipt.fulfillment.purchasedCode}</code></small>}
                                {state.payment && <small>{state.payment.sponsored ? `Sponsored by ${shortAddress(state.receipt.settlement?.sponsorAccount || state.payment.sponsorAccount)}` : "Network fee paid by the sender"}</small>}
                                {state.receipt.settlement?.settlementMode && <small>{state.receipt.settlement.settlementMode}</small>}
                                {state.receipt.settlement?.ccdExplorerUrl && (
                                  <a href={state.receipt.settlement.ccdExplorerUrl} target="_blank" rel="noreferrer">View settlement</a>
                                )}
                              </div>
                            ) : state.payment ? (
                              <button
                                type="button"
                                className="agent-chat-primary-action"
                                onClick={() => checkVtpassStatus(actionDraft, state.payment)}
                                disabled={state.busy || widgetRefreshBusy || busy || historyBusy}
                              >
                                {state.busy ? "Checking VTpass…" : "Check VTpass status"}
                                {!state.busy && <ChatIcon name="arrow" size={15} />}
                              </button>
                            ) : state.quote ? (
                              <>
                                <div className="agent-chat-signer-control">
                                  <div>
                                    <strong>Concordium payment signer</strong>
                                    <small>{agentSignerAddress === accountAddress ? `Ready · ${shortAddress(agentSignerAddress)}` : "Import the account export that matches your connected wallet."}</small>
                                  </div>
                                  {agentSignerAddress === accountAddress ? (
                                    <button type="button" className="agent-chat-signer-clear" onClick={() => { clearImportedSigner(); setAgentSignerAddress(""); setAgentSignerError(""); }} disabled={state.busy}>
                                      Clear signer
                                    </button>
                                  ) : (
                                    <label className="agent-chat-signer-file">
                                      <span>Import account JSON</span>
                                      <input ref={agentSignerInputRef} type="file" accept="application/json,.json" onChange={handleAgentSignerImport} disabled={!authenticated || state.busy} />
                                    </label>
                                  )}
                                  {agentSignerError && <p className="agent-chat-signer-error" role="alert">{agentSignerError}</p>}
                                  <p className="agent-chat-signer-note">The key stays in this tab's memory. The x402 facilitator submits the signed transaction and pays its network fee.</p>
                                </div>
                                <button type="button" className="agent-chat-primary-action" onClick={() => approveX402Purchase(actionDraft)} disabled={state.busy || widgetRefreshBusy || busy || historyBusy || agentSignerAddress !== accountAddress}>
                                  {state.busy ? "Signing and settling…" : "Sign & pay"}
                                  {!state.busy && <ChatIcon name="arrow" size={15} />}
                                </button>
                                <p className="agent-chat-action-footnote">Your imported account signs the exact CCD service payment. The facilitator sponsors network fees.</p>
                              </>
                            ) : (
                              <div className="agent-chat-action-buttons">
                                <button type="button" className="agent-chat-primary-action" onClick={() => prepareX402Quote(actionDraft)} disabled={state.busy || widgetRefreshBusy || busy || historyBusy || Boolean(actionDraft.recipientAgent && !state.recipientAgentConfirmed)}>
                                  {state.busy ? "Getting quote…" : "Get live CCD quote"}
                                  {!state.busy && <ChatIcon name="arrow" size={15} />}
                                </button>
                                {!actionDraft.recipientAgent && (
                                  <button
                                    type="button"
                                    className="agent-chat-secondary-action"
                                    onClick={() => onOpenService(actionDraft.serviceId, {
                                      provider: actionDraft.provider,
                                      recipient: actionDraft.recipient,
                                      amount: actionDraft.amountNgn,
                                      agentId: actionDraft.agentId,
                                      ...actionDraft.serviceDetails,
                                    })}
                                  >
                                    Edit details
                                  </button>
                                )}
                              </div>
                            )}
                            <p className="agent-chat-action-footnote">
                              {actionDraft.recipientAgent && !state.payment && !state.receipt
                                ? "Your Concordium Wallet pays only after you review the exact CCD amount and approve it."
                                : state.receipt?.order?.payment_status === "SETTLED" || state.payment
                                ? "Concordium payment is settled. Status checks only query VTpass; they never submit another purchase."
                                : "Review and approve the CCD payment in Concordium Wallet."}
                            </p>
                          </article>
                        );
                      })}
                    </div>
                  </article>
                ))}
                {busy && (
                  <div className="agent-chat-thinking" role="status" aria-label="Assistant is thinking">
                    <span /><span /><span />
                  </div>
                )}
              </div>
            )}
          </div>

          <form className="agent-chat-composer" onSubmit={sendMessage}>
            <label className="agent-chat-sr-only" htmlFor="agent-chat-prompt">Message the AgentVTU assistant</label>
            <textarea
              id="agent-chat-prompt"
              rows={1}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
              placeholder={authenticated ? "Ask about your agents, balance, or services…" : "Connect wallet to chat…"}
              disabled={!authenticated || !selectedModelId || busy || widgetRefreshBusy || historyBusy}
              maxLength={3000}
            />
            <div className="agent-chat-composer-footer">
              <div className="agent-chat-composer-controls">
                {availableModels.length > 1 ? (
                  <label className="agent-chat-composer-model">
                    <ChatIcon name="spark" size={13} />
                    <span className="agent-chat-sr-only">Choose an AI model</span>
                    <select
                      aria-label="Choose an AI model"
                      value={selectedModelId}
                      onChange={(event) => setSelectedModelId(event.target.value)}
                      disabled={busy || widgetRefreshBusy || historyBusy}
                    >
                      {availableModels.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
                    </select>
                  </label>
                ) : (
                  <span className="agent-chat-composer-model agent-chat-composer-model-static" title={activeModel?.name || "Selected chat model"}>
                    <ChatIcon name="spark" size={13} />
                    <span>{activeModel?.name || (modelsError ? "Model unavailable" : "Connecting…")}</span>
                  </span>
                )}
                <span className="agent-chat-composer-count">{draft.length}/3,000</span>
                <span className="agent-chat-enter-hint">Enter to send · Shift + Enter for a new line</span>
              </div>
              <button type="submit" disabled={!draft.trim() || !authenticated || !selectedModelId || busy || widgetRefreshBusy || historyBusy} aria-label="Send message">
                <ChatIcon name={busy ? "spark" : "send"} size={16} />
              </button>
            </div>
          </form>
        </div>

        <aside className="agent-chat-context" aria-label="Chat session and saved conversations">
          <div className="agent-chat-context-section">
            <span className="agent-chat-context-heading">SESSION</span>
            <div className="agent-chat-session-status">
              <span className={"agent-chat-status-dot" + (authenticated ? " ready" : "")} />
              <span>{authenticated ? "Wallet verified" : "Not connected"}</span>
            </div>
            {authenticated && <code className="agent-chat-context-account" title={accountAddress}>{shortAddress(accountAddress)}</code>}
            <span className="agent-chat-network-label">Concordium Testnet</span>
          </div>
          <div className="agent-chat-context-section agent-chat-context-history" aria-label="Saved conversations">
            <span className="agent-chat-context-heading">CHAT HISTORY</span>
            {historyError ? (
              <p className="agent-chat-history-error" role="alert">{historyError}</p>
            ) : historyBusy ? (
              <p className="agent-chat-context-history-empty" role="status">Loading saved chats…</p>
            ) : conversationHistory.length === 0 ? (
              <p className="agent-chat-context-history-empty">
                {authenticated ? "No saved conversations yet." : "Sign in to save and see your conversations."}
              </p>
            ) : (
              <div className="agent-chat-context-history-list">
                {conversationHistory.map((conversation) => (
                  <button
                    type="button"
                    key={conversation.id}
                    className={conversation.id === conversationId ? "active" : ""}
                    onClick={() => openSavedConversation(conversation.id)}
                    disabled={historyBusy || busy || widgetRefreshBusy}
                    title={conversation.title}
                  >
                    <span className="agent-chat-context-history-title">{conversation.title}</span>
                    <span className="agent-chat-context-history-meta">
                      <span>{formatHistoryDate(conversation.updatedAt)}</span>
                      <span>{conversation.messageCount} msgs</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="agent-chat-context-note">
            <ChatIcon name="shield" size={15} />
            <p>Payments need your account signature. The facilitator sponsors network fees.</p>
          </div>
          {activeAgent && (
            <div className="agent-chat-context-section">
              <span className="agent-chat-context-heading">ACTIVE AGENT</span>
              <strong className="agent-chat-context-agent">{activeAgent.name}</strong>
              <span className="agent-chat-agent-state">
                <span className={"agent-chat-status-dot" + (activeAgent.verificationStatus === "ACTIVE" ? " ready" : "")} />
                {activeAgent.verificationStatus === "ACTIVE" ? "Registry active" : "Setup required"}
              </span>
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { AccountAddress, ConcordiumGRPCWebClient } from "@concordium/web-sdk";
import concordiumBadge from "../concordiumbadge.svg";
import ConfettiBurst from "./CheckoutMotion.jsx";
import AgentsLeaderboard from "./AgentsLeaderboard.jsx";
import ConcordiumAgentBadge from "./ConcordiumAgentBadge.jsx";
import ConcordiumIdentityOnboarding from "./ConcordiumIdentityOnboarding.jsx";
import { detectConcordiumWallet } from "./concordium-wallet.js";
import {
  createConcordiumX402PaymentPayload,
  encodeX402PaymentPayload,
  submitSponsoredX402Transaction,
} from "./x402-concordium-client.js";
import { REGISTRY_UPDATE } from "./registry-update.js";
import { CNGN_LOGO, MOBILE_NETWORK_BRANDS } from "./service-brands.js";
import McpAuthorize from "./McpAuthorize.jsx";

const ChatPage = lazy(() => import("./ChatPage.jsx"));

const WALLET_SETUP_URL = "https://docs.concordium.com/en/mainnet/docs/browser-wallet/setup-browser-wallet.html";

const navigation = [
  { id: "chat", label: "Chat", icon: "chat" },
  { id: "recharge", label: "Services", icon: "phone" },
  { id: "agents", label: "Agents", icon: "award" },
  { id: "create-agent", label: "Create Agent", icon: "plus" },
  { id: "registry", label: "Agent Registry", icon: "shield" },
  { id: "profile", label: "Profile", icon: "user" },
];

const experiencePagesByPath = {
  "/chat": "chat",
  "/services": "recharge",
  "/agents": "agents",
  "/create-agent": "create-agent",
  "/registry": "registry",
  "/profile": "profile",
  "/mcp-authorize": "mcp-authorize",
};

export function getExperiencePageFromPath(pathname = window.location.pathname) {
  return experiencePagesByPath[pathname.toLowerCase()] || "chat";
}

const serviceOptions = {
  airtime: {
    label: "Airtime",
    description: "Top up a mobile number",
    providerLabel: "Mobile network",
    providers: ["MTN", "Airtel", "Glo", "9mobile"],
    recipientLabel: "Phone number",
    recipientPlaceholder: "0803 123 4567",
    amounts: [50, 100, 200, 500, 1000, 2000],
  },
  data: {
    label: "Data",
    description: "Choose a data bundle",
    providerLabel: "Mobile network",
    providers: ["MTN", "Airtel", "Glo", "9mobile"],
    recipientLabel: "Phone number",
    recipientPlaceholder: "0803 123 4567",
  },
  electricity: {
    label: "Electricity",
    description: "Pay a prepaid or postpaid bill",
    providerLabel: "Electricity provider",
    providers: ["AEDC", "Eko Electric", "Ikeja Electric", "IBEDC"],
    recipientLabel: "Meter number",
    recipientPlaceholder: "Enter meter number",
    amounts: [500, 1000, 2000, 5000, 10000],
  },
  bookings: {
    label: "Bookings",
    description: "Booking services will be available here soon.",
  },
  cable: {
    label: "Cable TV",
    description: "Renew a TV subscription",
    providerLabel: "TV provider",
    providers: ["DStv", "GOtv", "StarTimes"],
    recipientLabel: "Smartcard number",
    recipientPlaceholder: "Enter smartcard number",
    amounts: [1000, 2000, 5000, 10000],
  },
  internet: {
    label: "Internet",
    description: "Pay an internet subscription",
    providerLabel: "Internet provider",
    providers: ["Smile", "Spectranet"],
    recipientLabel: "Smile email or Spectranet account number",
    recipientPlaceholder: "Enter the account identifier",
  },
  giftcard: {
    label: "Giftcard",
    description: "Buy a digital gift card",
    providerLabel: "Gift card brand",
    providers: ["Amazon", "Apple", "Steam", "PlayStation", "Netflix"],
    recipientLabel: "Recipient email",
    recipientPlaceholder: "recipient@example.com",
    amounts: [5000, 10000, 25000, 50000],
  },
};

const serviceIconById = {
  airtime: "phone",
  data: "signal",
  electricity: "bolt",
  bookings: "calendar",
  cable: "tv",
  internet: "globe",
  giftcard: "gift",
};

const connectedServiceIds = new Set(["airtime", "data", "electricity", "cable", "internet"]);

const formatNaira = (amount) => new Intl.NumberFormat("en-NG", { maximumFractionDigits: 0 }).format(amount);

function Icon({ name, size = 18 }) {
  const paths = {
    grid: <><rect x="3" y="3" width="7" height="7" rx="2" /><rect x="14" y="3" width="7" height="7" rx="2" /><rect x="3" y="14" width="7" height="7" rx="2" /><rect x="14" y="14" width="7" height="7" rx="2" /></>,
    phone: <><rect x="6" y="2.5" width="12" height="19" rx="2.5" /><path d="M10 18.5h4" /></>,
    signal: <><path d="M3 20h18" /><path d="M5 20v-4M10 20v-8M15 20V8M20 20V4" /></>,
    bolt: <path d="m13 2-9 12h7l-1 8 10-13h-7l1-7Z" />,
    dice: <><rect x="3" y="3" width="18" height="18" rx="4" /><circle cx="8" cy="8" r=".8" /><circle cx="16" cy="8" r=".8" /><circle cx="12" cy="12" r=".8" /><circle cx="8" cy="16" r=".8" /><circle cx="16" cy="16" r=".8" /></>,
    calendar: <><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M16 2v4M8 2v4M3 10h18M8 14h3M8 17h8" /></>,
    tv: <><rect x="3" y="6" width="18" height="13" rx="2" /><path d="m8 2 4 4 4-4M12 19v3M8 22h8" /></>,
    globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" /></>,
    gift: <><rect x="3" y="9" width="18" height="12" rx="1" /><path d="M12 9v12M3 13h18M12 9H8.5a2.5 2.5 0 1 1 2.5-2.5V9ZM12 9h3.5A2.5 2.5 0 1 0 13 6.5V9Z" /></>,
    layers: <><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5M3 16l9 5 9-5" /></>,
    shield: <><path d="M12 3 20 6v5c0 5-3.4 8.4-8 10-4.6-1.6-8-5-8-10V6z" /><path d="m9 12 2 2 4-4" /></>,
    chat: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-6a7.5 7.5 0 1 1 17-3.5Z" /><path d="M8 11h8M8 14h5" /></>,
    user: <><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5" /></>,
    arrow: <><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    wallet: <><path d="M4 6.5h15a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2h13" /><path d="M16 13h5" /><circle cx="16" cy="13" r=".5" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>,
    award: <><circle cx="12" cy="8" r="5" /><path d="m8.5 12.5-1 8.5 4.5-2.5 4.5 2.5-1-8.5" /></>,
    plus: <><circle cx="12" cy="12" r="9" /><path d="M12 8v8M8 12h8" /></>,
  };
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {paths[name] || paths.grid}
    </svg>
  );
}

function NgnAmount({ amount, className = "" }) {
  return (
    <span className={`product-ngn-amount ${className}`.trim()} title="NGN amount">
      <img src={CNGN_LOGO} alt="" />
      <span>₦{formatNaira(amount)}</span>
    </span>
  );
}

function PageHeading({ eyebrow, title, description, action }) {
  return (
    <header className="product-page-heading">
      <div>
        <span className="product-eyebrow">{eyebrow}</span>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </header>
  );
}

function ConcordiumWalletButton({ wallet, onConnect, compact = false }) {
  if (wallet.account) {
    const shortAccount = `${wallet.account.slice(0, 8)}…${wallet.account.slice(-6)}`;
    return (
      <span className={`product-account-pill${compact ? " compact" : ""}`} title={wallet.account}>
        <img src={concordiumBadge} alt="" />
        <span><strong>Wallet connected</strong><small>{shortAccount}</small></span>
      </span>
    );
  }

  return (
    <button className="product-primary-button" type="button" onClick={onConnect} disabled={wallet.status === "checking" || wallet.status === "connecting"}>
      {wallet.status === "connecting" ? "Connecting…" : "Connect Concordium Wallet"}
    </button>
  );
}

function Dashboard({ wallet, onConnect, navigate, openService }) {
  const [orders, setOrders] = useState([]);
  const [topAgents, setTopAgents] = useState([]);
  const [balanceCcd, setBalanceCcd] = useState(null);

  useEffect(() => {
    const userId = (() => {
      try {
        return window.localStorage.getItem("agentvtu.userId") || "";
      } catch {
        return "";
      }
    })();
    if (userId) {
      fetch(`/api/vtu-purchase?userId=${encodeURIComponent(userId)}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : { orders: [] }))
        .then((d) => setOrders(Array.isArray(d.orders) ? d.orders : []))
        .catch(() => {});
    }
    fetch("/api/agents?scope=leaderboard", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { agents: [] }))
      .then((d) => setTopAgents(Array.isArray(d.agents) ? d.agents.slice(0, 3) : []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!wallet.account) {
      setBalanceCcd(null);
      return;
    }
    let active = true;
    const client = new ConcordiumGRPCWebClient("https://grpc.testnet.concordium.com", 20000);
    client.getAccountInfo(AccountAddress.fromBase58(wallet.account))
      .then((info) => {
        if (!active) return;
        const micro = Number(info?.accountAmount?.microCcdAmount ?? 0);
        setBalanceCcd(micro / 1_000_000);
      })
      .catch(() => {
        if (active) setBalanceCcd(null);
      });
    return () => {
      active = false;
    };
  }, [wallet.account]);

  const formattedBalance = balanceCcd !== null
    ? `${new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(balanceCcd)} CCD`
    : wallet.account
      ? "Loading…"
      : "0.00 CCD";

  return (
    <div className="bento-home">
      <section className="bento-wallet-strip" aria-label="Account summary">
        <div>
          <small>Concordium Wallet Balance</small>
          <strong className="product-wallet-balance"><img src={concordiumBadge} alt="Concordium Testnet" />{formattedBalance}</strong>
        </div>
        <div className="bento-wallet-strip-actions">
          {!wallet.account ? (
            <button type="button" className="product-wallet-secondary" onClick={onConnect}>Connect Wallet</button>
          ) : (
            <button type="button" className="product-wallet-secondary" onClick={() => navigate("create-agent")}>+ Create Agent</button>
          )}
          <button type="button" className="product-wallet-quiet" onClick={() => navigate("recharge")}>Recharge</button>
        </div>
      </section>

      <section className="bento-service-card" aria-label="Services">
        <div className="bento-service-grid">
          {["airtime", "data", "electricity", "giftcard", "bookings", "cable", "internet"].map((id) => {
            const service = serviceOptions[id];
            return (
              <button key={id} type="button" className="bento-service-item" onClick={() => openService(id)}>
                <span className="bento-service-circle">
                  <Icon name={serviceIconById[id]} size={18} />
                </span>
                <span>{service.label}</span>
              </button>
            );
          })}
          <button type="button" className="bento-service-item" onClick={() => navigate("agents")}>
            <span className="bento-service-circle"><Icon name="award" size={18} /></span>
            <span>Agents</span>
          </button>
        </div>
      </section>

      <section className="bento-lower-grid">
        <article className="bento-panel">
          <div className="bento-panel-head">
            <h3>Transaction History</h3>
            <button type="button" className="product-text-button" onClick={() => navigate("recharge")}>New order</button>
          </div>
          {orders.length === 0 ? (
            <div className="product-empty-state">
              <strong>No transactions yet</strong>
              <p>Settled x402 orders will appear here.</p>
            </div>
          ) : (
            <div className="bento-list">
              {orders.slice(0, 4).map((order) => (
                <div key={order.id} className="bento-list-row">
                  <div>
                    <strong>{order.provider} {order.service_id}</strong>
                    <div className="leaderboard-sub">
                      {order.recipient} · Payment {order.payment_status.toLowerCase().replaceAll("_", " ")} · Fulfillment {(order.fulfillment_status || "pending").toLowerCase().replaceAll("_", " ")}
                      {order.tx_hash && (
                        <> · <a href={`https://ccdexplorer.io/testnet/transaction/${order.tx_hash}`} target="_blank" rel="noreferrer">CCDExplorer</a></>
                      )}
                    </div>
                  </div>
                  <NgnAmount amount={order.amount_ngn} />
                </div>
              ))}
            </div>
          )}
        </article>

        <article className="bento-panel">
          <div className="bento-panel-head">
            <h3>Top Agents</h3>
            <button type="button" className="product-text-button" onClick={() => navigate("agents")}>View all</button>
          </div>
          <div className="bento-list">
            {topAgents.map((agent, idx) => (
              <div key={agent.id} className="bento-list-row">
                <div className="bento-list-left">
                  <span className={`leaderboard-rank ${idx === 0 ? "top-1" : idx === 1 ? "top-2" : "top-3"}`}>{idx + 1}</span>
                  <img src={`https://api.dicebear.com/9.x/bottts-neutral/svg?seed=${encodeURIComponent(agent.id || agent.name)}`} alt={agent.name} />
                  <div>
                    <div className="leaderboard-agent-name">
                      <strong>{agent.name}</strong>
                      {agent.verification_status === "ACTIVE" && <img src={concordiumBadge} alt="Verified" style={{ width: 15, height: 15 }} />}
                    </div>
                    <div className="leaderboard-sub">{agent.verification_status}</div>
                  </div>
                </div>
                <span className="onboarding-pill active">{agent.authorized_ops ?? 0} ops</span>
              </div>
            ))}
          </div>
        </article>
      </section>
    </div>
  );
}

function RechargeConsole({
  serviceId,
  setServiceId,
  provider,
  setProvider,
  recipient,
  setRecipient,
  amount,
  setAmount,
  wallet,
  providerRef,
  onConnect,
  navigate,
  preferredAgentId,
  preferredServiceDetails = {},
}) {
  const service = serviceOptions[serviceId] || serviceOptions.airtime;
  const [agents, setAgents] = useState([]);
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [busy, setBusy] = useState(false);
  const [statusStep, setStatusStep] = useState("");
  const [receipt, setReceipt] = useState(null);
  const [celebratedAt, setCelebratedAt] = useState(0);
  const [feeSponsor, setFeeSponsor] = useState("");
  const [pendingWalletPayment, setPendingWalletPayment] = useState(null);
  const [error, setError] = useState("");
  const [errorDetails, setErrorDetails] = useState(null);
  const [variationList, setVariationList] = useState([]);
  const [variationCode, setVariationCode] = useState(preferredServiceDetails.variationCode || "");
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [meterType, setMeterType] = useState(preferredServiceDetails.meterType || "prepaid");
  const [contactPhone, setContactPhone] = useState(preferredServiceDetails.contactPhone || "");
  const [accountId, setAccountId] = useState(preferredServiceDetails.accountId || "");
  const [verification, setVerification] = useState(null);
  const [verificationBusy, setVerificationBusy] = useState(false);
  const [verificationError, setVerificationError] = useState("");

  const [userId, setUserId] = useState(() => {
    try {
      return window.localStorage.getItem("agentvtu.userId") || "";
    } catch {
      return "";
    }
  });

  useEffect(() => {
    if (!userId && !wallet.account) return;
    const query = new URLSearchParams();
    if (userId) query.set("userId", userId);
    if (wallet.account) query.set("ownerAccount", wallet.account);
    let active = true;
    fetch(`/api/agents?${query.toString()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { agents: [] }))
      .then((d) => {
        if (!active) return;
        const list = Array.isArray(d.agents) ? d.agents : [];
        setAgents(list);
        if (d.userId && d.userId !== userId) {
          setUserId(d.userId);
          try {
            window.localStorage.setItem("agentvtu.userId", d.userId);
          } catch {}
        }
        const capability = serviceId === "airtime" || serviceId === "data" ? "airtime_recharge" : "bill_payments";
        const eligible = (agent) => agent.verification_status === "ACTIVE"
          && (agent.permissions_json?.allowedCapabilities || agent.allowedCapabilities || []).includes(capability);
        const preferred = list.find((a) => a.id === preferredAgentId && eligible(a));
        const firstActive = list.find(eligible);
        setSelectedAgentId((preferred || firstActive)?.id || "");
      })
      .catch(() => {});
    return () => { active = false; };
  }, [userId, wallet.account, preferredAgentId, serviceId]);

  const requiredCapability = serviceId === "airtime" || serviceId === "data" ? "airtime_recharge" : "bill_payments";
  const isAgentEligible = (agent) => agent.verification_status === "ACTIVE"
    && (agent.permissions_json?.allowedCapabilities || agent.allowedCapabilities || []).includes(requiredCapability);
  const activeAgents = agents.filter(isAgentEligible);
  const requiresCatalog = ["data", "cable", "internet"].includes(serviceId);
  const selectedVariation = variationList.find((item) => item.code === variationCode) || null;
  const charge = serviceId === "airtime" || serviceId === "electricity"
    ? Number(amount || 0)
    : Number(selectedVariation?.amountNgn || 0);
  const estimatedCcd = charge > 0 ? (charge / 100).toFixed(2) : "0.00";
  const requiresCustomerVerification = serviceId === "electricity" || serviceId === "cable" || (serviceId === "internet" && provider === "Smile");
  const verificationKey = `${serviceId}|${provider}|${recipient.trim()}|${meterType}`;
  const verifiedForCurrentRecipient = verification?.key === verificationKey;

  useEffect(() => {
    setVerification(null);
    setVerificationError("");
    setAccountId("");
  }, [serviceId, provider, meterType]);

  useEffect(() => {
    if (!requiresCatalog) {
      setVariationList([]);
      setVariationCode("");
      setCatalogError("");
      setCatalogBusy(false);
      return undefined;
    }
    let active = true;
    setCatalogBusy(true);
    setCatalogError("");
    setVariationList([]);
    setVariationCode("");
    fetch(`/api/vtu-purchase?action=catalog&serviceId=${encodeURIComponent(serviceId)}&provider=${encodeURIComponent(provider)}`, { cache: "no-store" })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "VTpass plan options could not be loaded.");
        return payload;
      })
      .then((payload) => {
        if (!active) return;
        const list = Array.isArray(payload.variations) ? payload.variations : [];
        setVariationList(list);
        const preferred = list.find((item) => item.code === preferredServiceDetails.variationCode) || list[0];
        setVariationCode(preferred?.code || "");
        if (preferred) setAmount(preferred.amountNgn);
        if (!list.length) setCatalogError("VTpass returned no plans for this provider.");
      })
      .catch((err) => {
        if (active) setCatalogError(err?.message || "VTpass plan options could not be loaded.");
      })
      .finally(() => { if (active) setCatalogBusy(false); });
    return () => { active = false; };
  }, [serviceId, provider, requiresCatalog, preferredServiceDetails.variationCode, setAmount]);

  const verifyCustomer = async () => {
    if (!userId || !selectedAgentId || !wallet.account || !recipient.trim()) {
      setVerificationError("Sign in, choose an active agent, and enter the recipient first.");
      return false;
    }
    setVerificationBusy(true);
    setVerificationError("");
    setVerification(null);
    setAccountId("");
    try {
      const response = await fetch("/api/vtu-purchase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verifyCustomer",
          userId,
          ownerAccount: wallet.account,
          agentId: selectedAgentId,
          serviceId,
          provider,
          recipient: recipient.trim(),
          meterType,
          amountNgn: 50,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "VTpass could not verify this recipient.");
      const result = { ...payload, key: verificationKey };
      setVerification(result);
      if (payload.accounts?.length === 1) setAccountId(payload.accounts[0].id);
      return true;
    } catch (err) {
      setVerificationError(err?.message || "VTpass could not verify this recipient.");
      return false;
    } finally {
      setVerificationBusy(false);
    }
  };

  const finalizeSponsoredWalletPayment = async (pendingPayment) => {
    setStatusStep("Confirming the Wallet transaction and completing VTpass fulfillment…");
    const paymentSignature = encodeX402PaymentPayload(pendingPayment.paymentPayload);
    const finalRes = await fetch("/api/vtu-purchase", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "PAYMENT-SIGNATURE": paymentSignature,
      },
      body: JSON.stringify(pendingPayment.body),
    });
    const finalPayload = await finalRes.json().catch(() => ({}));
    if (!finalRes.ok) {
      const failure = new Error(finalPayload.error || "Payment was submitted, but service fulfillment has not been confirmed yet.");
      failure.details = finalPayload.details || null;
      failure.code = finalPayload.code || "";
      throw failure;
    }
    setReceipt(finalPayload);
    setCelebratedAt(finalPayload.order?.fulfillment_status === "FULFILLED" ? Date.now() : 0);
    setStatusStep("");
    setPendingWalletPayment(null);
  };

  const requeryPendingWalletOrder = async () => {
    if (!pendingWalletPayment?.orderId || !userId || !wallet.account) return;
    setBusy(true);
    setError("");
    setStatusStep("Checking the existing VTpass request…");
    try {
      const response = await fetch("/api/vtu-purchase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "requeryFulfillment",
          userId,
          ownerAccount: wallet.account,
          orderId: pendingWalletPayment.orderId,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "VTpass status could not be checked.");
      setReceipt(payload);
      setCelebratedAt(payload.order?.fulfillment_status === "FULFILLED" ? Date.now() : 0);
      setPendingWalletPayment(null);
      setErrorDetails(null);
      setStatusStep("");
    } catch (err) {
      setError(err?.message || "VTpass status could not be checked.");
      setStatusStep("");
    } finally {
      setBusy(false);
    }
  };

  const payWithX402 = async () => {
    setBusy(true);
    setError("");
    setErrorDetails(null);
    if (pendingWalletPayment) {
      try {
        await finalizeSponsoredWalletPayment(pendingWalletPayment);
      } catch (err) {
        setError(err?.message || "The submitted wallet payment could not be confirmed.");
        setErrorDetails(err?.details || null);
        setStatusStep("");
      } finally {
        setBusy(false);
      }
      return;
    }
    setReceipt(null);
    setCelebratedAt(0);
    setFeeSponsor("");
    setStatusStep("Checking agent verification & requesting x402 quote…");
    try {
      if (!userId || !selectedAgentId) {
        throw new Error("Verify Concordium ID and activate an agent in Create Agent first.");
      }
      if (!wallet.account) {
        throw new Error("Connect your Concordium Browser Wallet first.");
      }
      if (!recipient.trim()) {
        throw new Error(`Enter a valid ${service.recipientLabel.toLowerCase()}.`);
      }
      if (catalogBusy || (requiresCatalog && !selectedVariation)) {
        throw new Error(catalogError || "Load and select a current VTpass plan before continuing.");
      }
      if (requiresCustomerVerification && !verifiedForCurrentRecipient) {
        throw new Error("Verify the recipient with VTpass and review the returned account details first.");
      }
      if (serviceId === "internet" && provider === "Smile" && !accountId) {
        throw new Error("Choose the Smile account to top up after verifying the email.");
      }
      if (["electricity", "cable", "internet"].includes(serviceId) && !contactPhone.trim()) {
        throw new Error("Enter a contact phone number for this service.");
      }

      const body = {
        userId,
        ownerAccount: wallet.account,
        agentId: selectedAgentId,
        serviceId,
        provider,
        recipient: recipient.trim(),
        amountNgn: charge,
        serviceDetails: {
          variationCode,
          meterType,
          contactPhone: ["airtime", "data"].includes(serviceId) ? recipient.trim() : contactPhone.trim(),
          accountId,
          subscriptionType: "change",
        },
      };

      const challengeRes = await fetch("/api/vtu-purchase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const challengePayload = await challengeRes.json().catch(() => ({}));
      if (challengeRes.status !== 402) {
        throw new Error(challengePayload.error || "Failed to obtain x402 payment challenge.");
      }

      const accept = challengePayload.x402?.accepts?.[0];
      if (challengePayload.x402?.x402Version !== 2 || !accept?.payTo || !/^\d+$/.test(String(accept.amount || ""))) {
        throw new Error("Invalid x402 Payment-Required payload.");
      }
      if (accept.payTo === wallet.account) {
        throw new Error("The checkout treasury is your own wallet, so this quote cannot be paid. Configure a separate AgentVTU treasury and request a new quote.");
      }
      if (typeof accept.extra?.feePayer !== "string" || !accept.extra.feePayer) {
        throw new Error("The x402 quote is missing its Concordium sponsor account.");
      }
      setFeeSponsor(accept.extra.feePayer);
      const provider = providerRef.current || await detectConcordiumWallet();
      if (typeof provider.sendSponsoredTransaction !== "function") {
        throw new Error("Update Concordium Wallet to a version that supports sponsored transactions, then try again.");
      }
      const accounts = await provider.requestAccounts();
      if (!Array.isArray(accounts) || !accounts.includes(wallet.account)) {
        throw new Error("Authorize the same Concordium Wallet account that is connected to AgentVTU.");
      }
      const chain = await provider.getSelectedChain?.();
      if (typeof chain !== "string" || chain.toLowerCase() !== REGISTRY_UPDATE.testnetGenesisHash) {
        throw new Error("Switch Concordium Wallet to Testnet before approving this service payment.");
      }

      setStatusStep("Preparing the sponsored x402 payment…");
      const preparationResponse = await fetch("/api/vtu-purchase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...body,
          action: "prepareSponsoredWalletPayment",
          orderId: challengePayload.orderId,
        }),
      });
      const prepared = await preparationResponse.json().catch(() => ({}));
      if (!preparationResponse.ok) {
        throw new Error(prepared.error || "The sponsored payment could not be prepared.");
      }
      if (
        prepared.orderId !== challengePayload.orderId
        || prepared.requirement?.scheme !== "exact"
        || prepared.requirement?.network !== accept.network
        || prepared.requirement?.asset !== accept.asset
        || prepared.requirement?.amount !== accept.amount
        || prepared.requirement?.payTo !== accept.payTo
        || prepared.requirement?.extra?.feePayer !== accept.extra.feePayer
        || prepared.requirement?.extra?.orderId !== challengePayload.orderId
      ) {
        throw new Error("The sponsored transaction does not match this checkout quote. Request a fresh quote.");
      }

      setStatusStep("Review the CCD amount and recipient in Concordium Wallet…");
      const txHash = await submitSponsoredX402Transaction({
        provider,
        sender: wallet.account,
        signableTransaction: prepared.signableTransaction,
      });
      const paymentPayload = await createConcordiumX402PaymentPayload({
        requirement: prepared.requirement,
        resource: prepared.resource,
        transactionHash: txHash,
      });
      const pendingPayment = {
        body,
        paymentPayload,
        txHash,
        orderId: challengePayload.orderId,
        sponsorAccount: accept.extra.feePayer,
        amountNgn: charge,
      };
      setPendingWalletPayment(pendingPayment);
      await finalizeSponsoredWalletPayment(pendingPayment);
    } catch (err) {
      setError(err?.message || "x402 payment failed.");
      setErrorDetails(err?.details || null);
      setStatusStep("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p className="product-service-availability" role="note">
        <strong>Airtime, Data, Electricity, Cable TV, and Internet checkouts use VTpass Sandbox.</strong> Bookings and Gift Cards are coming soon / unavailable.
      </p>
      <div className="product-service-tabs" role="group" aria-label="Select service">
        {Object.entries(serviceOptions).map(([id, item]) => (
          <button type="button" aria-pressed={serviceId === id} className={(serviceId === id ? "active " : "") + (!connectedServiceIds.has(id) ? "unavailable" : "")} key={id} title={connectedServiceIds.has(id) ? `${item.label} checkout is connected to VTpass Sandbox` : `${item.label} checkout is not integrated yet`} onClick={() => { setServiceId(id); setProvider(serviceOptions[id].providers?.[0] || ""); setAmount(serviceOptions[id].amounts?.[0] ?? 0); setRecipient(""); setVariationCode(""); setMeterType("prepaid"); setContactPhone(""); setAccountId(""); setVerification(null); }}>
            <span className={"product-tab-icon " + id}><Icon name={serviceIconById[id]} size={16} /></span>
            {item.label}
            {!connectedServiceIds.has(id) && <small>Soon</small>}
          </button>
        ))}
      </div>

      {!connectedServiceIds.has(serviceId) ? (
        <section className="product-panel product-booking-coming-soon">
          <span className={"product-form-icon " + serviceId}><Icon name={serviceIconById[serviceId]} size={21} /></span>
          <h2>{service.label} checkout is not connected yet</h2>
          <p>There is no live provider integration for this service in AgentVTU. No payment or service request can be submitted from this page.</p>
        </section>
      ) : (
      <div className="product-recharge-layout">
        <section className="product-panel product-recharge-panel">
          <div className="product-form-heading">
            <span className={"product-form-icon " + serviceId}><Icon name={serviceIconById[serviceId]} size={20} /></span>
            <div><h2>{service.label}</h2><p>{service.description}</p></div>
          </div>

          {serviceId === "electricity" && (
            <label className="product-field">
              <span>Meter type</span>
              <select value={meterType} onChange={(event) => setMeterType(event.target.value)}>
                <option value="prepaid">Prepaid</option>
                <option value="postpaid">Postpaid</option>
              </select>
            </label>
          )}

          {serviceId === "airtime" || serviceId === "data" ? (
            <div className="product-field product-network-field">
              <span>{service.providerLabel}</span>
              <div className="product-network-choices" role="group" aria-label={service.providerLabel}>
                {service.providers.map((option) => {
                  const brand = MOBILE_NETWORK_BRANDS[option];
                  return (
                    <button
                      type="button"
                      key={option}
                      className={provider === option ? "selected" : ""}
                      aria-pressed={provider === option}
                      aria-label={brand ? `${brand.name}${brand.detail ? `, ${brand.detail}` : ""}` : option}
                      onClick={() => setProvider(option)}
                    >
                      {brand ? <img src={brand.logo} alt="" /> : <span>{option}</span>}
                      <small>{brand?.name || option}</small>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <label className="product-field">
              <span>{service.providerLabel}</span>
              <select value={provider} onChange={(event) => setProvider(event.target.value)}>
                {service.providers.map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
            </label>
          )}

          <label className="product-field">
            <span>{service.recipientLabel}</span>
            <input
              type={serviceId === "internet" && provider === "Smile" ? "email" : serviceId === "airtime" || serviceId === "data" || serviceId === "cable" || serviceId === "internet" ? "tel" : "text"}
              inputMode={serviceId === "internet" && provider === "Smile" ? undefined : serviceId === "airtime" || serviceId === "data" || serviceId === "cable" || serviceId === "internet" ? "numeric" : undefined}
              maxLength={serviceId === "internet" && provider === "Smile" ? 100 : serviceId === "airtime" || serviceId === "data" ? 11 : 40}
              value={recipient}
              onChange={(event) => { setRecipient(serviceId === "internet" && provider === "Smile" ? event.target.value.slice(0, 100) : serviceId === "airtime" || serviceId === "data" ? event.target.value.replace(/\D/g, "").slice(0, 11) : serviceId === "cable" || serviceId === "internet" ? event.target.value.replace(/\D/g, "").slice(0, 40) : event.target.value.slice(0, 40)); setVerification(null); setVerificationError(""); }}
              placeholder={service.recipientPlaceholder}
            />
            {(serviceId === "airtime" || serviceId === "data") && <small className="product-field-hint">Enter the number you want to recharge.</small>}
          </label>

          {serviceId !== "airtime" && serviceId !== "data" && (
            <label className="product-field">
              <span>Contact phone</span>
              <input type="tel" inputMode="numeric" maxLength={14} value={contactPhone} onChange={(event) => setContactPhone(event.target.value.replace(/\D/g, "").slice(0, 14))} placeholder="0803 123 4567" />
              <small className="product-field-hint">Used by VTpass for transaction notifications.</small>
            </label>
          )}

          {requiresCustomerVerification && (
            <div className="product-field product-customer-verification">
              <button type="button" className="product-outline-button" onClick={verifyCustomer} disabled={verificationBusy || !recipient.trim() || !selectedAgentId}>
                {verificationBusy ? "Verifying with VTpass…" : verifiedForCurrentRecipient ? "Recipient verified" : "Verify recipient with VTpass"}
              </button>
              {verificationError && <div className="product-wallet-alert" role="alert">{verificationError}</div>}
              {verifiedForCurrentRecipient && verification?.customerName && <p role="status">Verified customer: <strong>{verification.customerName}</strong>{verification.address ? ` · ${verification.address}` : ""}</p>}
              {verifiedForCurrentRecipient && verification?.minPurchaseAmount && <p>Minimum purchase: ₦{formatNaira(verification.minPurchaseAmount)}</p>}
              {verifiedForCurrentRecipient && verification?.accounts?.length > 0 && (
                <label className="product-field">
                  <span>Verified Smile account</span>
                  <select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
                    <option value="">Choose an account</option>
                    {verification.accounts.map((account) => <option key={account.id} value={account.id}>{account.name || account.id} · {account.id}</option>)}
                  </select>
                </label>
              )}
            </div>
          )}

          {requiresCatalog ? (
            <label className="product-field">
              <span>{serviceId === "data" ? "VTpass data bundle" : serviceId === "cable" ? "VTpass bouquet" : "VTpass internet plan"}</span>
              <select value={variationCode} onChange={(event) => { const next = variationList.find((item) => item.code === event.target.value); setVariationCode(event.target.value); if (next) setAmount(next.amountNgn); }} disabled={catalogBusy || variationList.length === 0}>
                {catalogBusy && <option value="">Loading VTpass plans…</option>}
                {!catalogBusy && variationList.length === 0 && <option value="">No VTpass plans available</option>}
                {variationList.map((item) => <option key={item.code} value={item.code}>{item.name} · ₦{formatNaira(item.amountNgn)}</option>)}
              </select>
              {catalogError && <small className="product-field-hint" role="alert">{catalogError}</small>}
            </label>
          ) : (
            <div className="product-field">
              <span>Choose an amount</span>
              <div className="product-amount-grid">
                {service.amounts.map((value) => (
                  <button type="button" key={value} className={Number(amount) === value ? "selected" : ""} aria-pressed={Number(amount) === value} onClick={() => setAmount(value)}>
                    <NgnAmount amount={value} />
                  </button>
                ))}
              </div>
            </div>
          )}

          {!requiresCatalog && (
            <label className="product-field product-custom-amount">
              <span>Or enter a custom amount</span>
              <div><span className="product-currency-prefix"><img src={CNGN_LOGO} alt="" />₦</span><input type="number" min={serviceId === "electricity" ? verification?.minPurchaseAmount || 50 : 50} max="50000" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="Enter amount" /></div>
            </label>
          )}

          <div className="product-field">
            <span>Executing Agent (Verified Active Required)</span>
            {activeAgents.length > 0 ? (
              <select className="onboarding-input" value={selectedAgentId} onChange={(e) => setSelectedAgentId(e.target.value)}>
                {agents.map((a) => (
                  <option key={a.id} value={a.id} disabled={!isAgentEligible(a)}>
                    {a.name} ({isAgentEligible(a) ? "ready" : a.verification_status === "ACTIVE" ? "service permission required" : a.verification_status})
                  </option>
                ))}
              </select>
            ) : (
              <div className="onboarding-lock-banner">
                <span>No ACTIVE agent has permission for this service.</span>
                <button type="button" className="product-text-button" onClick={() => navigate("create-agent")}>
                  Onboard an agent <Icon name="arrow" size={14} />
                </button>
              </div>
            )}
          </div>

          {statusStep && (
            <div className="product-panel product-checkout-progress" role="status" aria-live="polite">
              <span className="checkout-loading-spinner" aria-hidden="true" />
              <span>{statusStep}</span>
            </div>
          )}
          {error && (
            <div className="product-wallet-alert" role="alert">
              <div>{error}</div>
              {pendingWalletPayment && errorDetails?.orderId && (
                <button type="button" className="product-text-button" onClick={requeryPendingWalletOrder} disabled={busy}>
                  Check VTpass status
                </button>
              )}
              {errorDetails?.vtpassRequestId && <div>VTpass request ID: <code>{errorDetails.vtpassRequestId}</code></div>}
              {errorDetails?.sponsorAccount && <div>Sponsored by <code>{errorDetails.sponsorAccount.slice(0, 9)}…{errorDetails.sponsorAccount.slice(-6)}</code></div>}
              {errorDetails?.settlementMode && <div>Settlement: {errorDetails.settlementMode}</div>}
              {errorDetails?.ccdExplorerUrl && <a href={errorDetails.ccdExplorerUrl} target="_blank" rel="noreferrer">View settled CCD payment →</a>}
            </div>
          )}
          {receipt && (
            <div className="product-checkout-success-wrap">
              {celebratedAt > 0 && <ConfettiBurst key={celebratedAt} />}
              <div className="product-panel product-checkout-success" role="status">
                <strong>{receipt.order?.fulfillment_status === "FULFILLED" ? "Order fulfilled" : "VTpass is processing this order"} ({receipt.fulfillment?.mode})</strong>
                <div>
                  <span>VTpass Request ID: <code>{receipt.fulfillment?.requestId}</code></span>
                  {receipt.fulfillment?.transactionId && <span>VTpass Transaction ID: <code>{receipt.fulfillment.transactionId}</code></span>}
                  {receipt.fulfillment?.purchasedCode && <span>VTpass token / delivery detail: <code>{receipt.fulfillment.purchasedCode}</code></span>}
                  {receipt.fulfillment?.voucherCode && (
                    <span>Voucher Code: <code>{receipt.fulfillment.voucherCode}</code></span>
                  )}
                  {(receipt.settlement?.sponsorAccount || feeSponsor) && (
                    <span title={receipt.settlement?.sponsorAccount || feeSponsor}>Sponsored by <code>{(receipt.settlement?.sponsorAccount || feeSponsor).slice(0, 8)}…{(receipt.settlement?.sponsorAccount || feeSponsor).slice(-6)}</code></span>
                  )}
                  {receipt.settlement?.settlementMode && <span>Settlement: <code>{receipt.settlement.settlementMode}</code></span>}
                  <a href={receipt.settlement?.ccdExplorerUrl} target="_blank" rel="noreferrer">
                    View transaction on CCDExplorer →
                  </a>
                </div>
              </div>
            </div>
          )}

          {wallet.account && !receipt && (charge > 0 || pendingWalletPayment) && (
            <div className="product-payment-signer">
              <small className="product-payment-signer-note">Sponsored network fee · {feeSponsor ? `${feeSponsor.slice(0, 9)}…${feeSponsor.slice(-6)}` : "AgentVTU"}</small>
              {pendingWalletPayment && <small className="product-payment-signer-note">Payment submitted. Check its status before retrying.</small>}
            </div>
          )}

          {!wallet.account ? (
            <button className="product-checkout-button" type="button" onClick={onConnect}>
              Connect Concordium Wallet to Pay
              <Icon name="arrow" size={16} />
            </button>
          ) : (
            <button
              className={`product-checkout-button${busy ? " is-busy" : ""}`}
              type="button"
              onClick={pendingWalletPayment && errorDetails?.orderId ? requeryPendingWalletOrder : payWithX402}
              aria-busy={busy}
              disabled={busy || (!pendingWalletPayment && (charge <= 0 || !selectedAgentId || !activeAgents.some((agent) => agent.id === selectedAgentId) || catalogBusy || (requiresCustomerVerification && !verifiedForCurrentRecipient) || (serviceId === "internet" && provider === "Smile" && !accountId)))}
            >
              {busy && <span className="checkout-loading-spinner" aria-hidden="true" />}
              {busy ? (pendingWalletPayment && errorDetails?.orderId ? "Checking VTpass…" : pendingWalletPayment ? "Confirming submitted payment…" : "Opening Concordium Wallet…") : pendingWalletPayment ? errorDetails?.orderId ? "Check VTpass status" : `Confirm submitted ₦${formatNaira(pendingWalletPayment.amountNgn)} payment` : charge > 0 ? (
                <span className="product-checkout-currencies">
                  <span><img src={concordiumBadge} alt="Concordium Testnet" />Review & pay {estimatedCcd} CCD</span>
                  <small><img src={CNGN_LOGO} alt="" />₦{formatNaira(charge)} NGN quote</small>
                </span>
              ) : "Enter an amount"}
              {!busy && <Icon name="arrow" size={16} />}
            </button>
          )}
        </section>

        <aside className="product-recharge-aside">
          <article className="product-panel product-order-summary">
            <span className="product-eyebrow">ORDER SUMMARY</span>
            <h3>Review your selection</h3>
            <div><span>Service</span><strong>{service.label}</strong></div>
            <div><span>Provider</span><strong className="product-order-provider">
              {MOBILE_NETWORK_BRANDS[provider] && <img src={MOBILE_NETWORK_BRANDS[provider].logo} alt="" />}
              {MOBILE_NETWORK_BRANDS[provider]?.detail ? `${MOBILE_NETWORK_BRANDS[provider].name} · ${MOBILE_NETWORK_BRANDS[provider].detail}` : MOBILE_NETWORK_BRANDS[provider]?.name || provider}
            </strong></div>
            <div><span>Recipient</span><strong>{recipient || "Not entered"}</strong></div>
            <div className="total"><span>NGN quote</span><NgnAmount amount={charge} /></div>
          </article>
          <article className="product-panel product-security-note">
            <span className="product-security-icon"><Icon name="shield" size={17} /></span>
            <strong>Concordium testnet mode</strong>
            <p>This calls the VTpass Sandbox API. Sandbox fulfillment does not deliver production services; review any CCD Testnet transfer in Concordium Wallet before approving it.</p>
            <span className="product-network-caption"><img src={concordiumBadge} alt="" /> Concordium Testnet</span>
          </article>
        </aside>
      </div>
      )}
    </>
  );
}

function ServiceCatalog({ openService }) {
  return (
    <>
      <PageHeading eyebrow="AGENTVTU SERVICES" title="Services" description="Airtime, data, electricity, cable TV, and internet checkouts use VTpass Sandbox. Bookings and gift cards are coming soon." />
      <div className="product-catalog-grid">
        {Object.entries(serviceOptions).map(([id, item]) => (
          <article className="product-catalog-card" key={id}>
            <span className={"product-catalog-icon " + id}><Icon name={serviceIconById[id]} size={20} /></span>
            <span className="product-catalog-status">{connectedServiceIds.has(id) ? "VTpass SANDBOX CONNECTED" : "NOT CONNECTED · COMING SOON"}</span>
            <h2>{item.label}</h2>
            <p>{item.description}</p>
            <button type="button" className="product-outline-button" onClick={() => openService(id)}>Open form <Icon name="arrow" size={15} /></button>
          </article>
        ))}
      </div>
    </>
  );
}

function Profile({ wallet, onConnect, onNavigate }) {
  const [displayName, setDisplayName] = useState(() => {
    try {
      return window.localStorage.getItem("agentvtu.profileName") || "Concordium Owner";
    } catch {
      return "Concordium Owner";
    }
  });
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(displayName);
  const [identityData, setIdentityData] = useState(null);
  const [mcpEndpointCopied, setMcpEndpointCopied] = useState(false);

  const userId = (() => {
    try {
      return window.localStorage.getItem("agentvtu.userId") || "";
    } catch {
      return "";
    }
  })();

  useEffect(() => {
    if (!userId) return;
    fetch(`/api/identity?userId=${encodeURIComponent(userId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setIdentityData(d))
      .catch(() => {});
  }, [userId]);

  const agents = identityData?.agents || [];
  const activeCount = agents.filter((a) => a.verification_status === "ACTIVE").length;
  const idStatus = identityData?.user?.concordium_identity_status || "UNVERIFIED";
  const shortAccount = wallet.account ? `${wallet.account.slice(0, 8)}…${wallet.account.slice(-6)}` : "Not connected";
  const avatarUrl = `https://api.dicebear.com/9.x/bottts-neutral/svg?seed=${encodeURIComponent(wallet.account || displayName)}`;

  const saveProfile = (e) => {
    e.preventDefault();
    const clean = draftName.trim() || "Concordium Owner";
    setDisplayName(clean);
    try {
      window.localStorage.setItem("agentvtu.profileName", clean);
    } catch {}
    window.dispatchEvent(new Event("agentvtu:profile-name-updated"));
    setEditing(false);
  };

  const copyMcpEndpoint = async () => {
    try {
      await navigator.clipboard.writeText("https://concordiumagentvtu.vercel.app/mcp");
      setMcpEndpointCopied(true);
      window.setTimeout(() => setMcpEndpointCopied(false), 1800);
    } catch {
      setMcpEndpointCopied(false);
    }
  };

  return (
    <div className="bento-profile-grid">
      <article className="bento-profile-card">
        <img className="bento-profile-avatar" src={avatarUrl} alt={displayName} />
        <div>
          <div className="profile-v2-name" style={{ justifyContent: "center" }}>
            <h2 style={{ margin: 0, fontSize: "1.18rem" }}>{displayName}</h2>
            {idStatus === "VERIFIED" && <img src={concordiumBadge} alt="Verified" width={17} height={17} />}
          </div>
          <p className="profile-v2-sub">{shortAccount}</p>
        </div>

        <div className="bento-profile-stats">
          <div className="bento-stat-box"><strong>{agents.length}</strong><small>Agents</small></div>
          <div className="bento-stat-box"><strong>{activeCount}</strong><small>Active</small></div>
          <div className="bento-stat-box"><strong>{idStatus === "VERIFIED" ? "Verified" : "Pending"}</strong><small>ID</small></div>
        </div>

        {editing ? (
          <form onSubmit={saveProfile} style={{ width: "100%", display: "grid", gap: "8px" }}>
            <input className="onboarding-input" value={draftName} onChange={(e) => setDraftName(e.target.value)} placeholder="Display name" />
            <div style={{ display: "flex", gap: "8px", justifyContent: "center" }}>
              <button type="submit" className="product-primary-button">Save</button>
              <button type="button" className="product-outline-button" onClick={() => setEditing(false)}>Cancel</button>
            </div>
          </form>
        ) : (
          <div style={{ width: "100%", display: "grid", gap: "8px" }}>
            {wallet.account && (
              <button type="button" className="product-primary-button" onClick={() => onNavigate("create-agent")}>+ Create Agent</button>
            )}
            <button type="button" className="product-outline-button" onClick={() => { setDraftName(displayName); setEditing(true); }}>
              Edit Profile
            </button>
          </div>
        )}
      </article>

      <div style={{ display: "grid", gap: "16px" }}>
        <article className="bento-panel bento-wallet-panel" aria-labelledby="profile-wallet-heading">
          <div className="bento-panel-head">
            <h3 id="profile-wallet-heading">Concordium Wallet</h3>
            <span className={`onboarding-pill ${wallet.account ? "active" : "pending"}`}>
              {wallet.account ? "CONNECTED" : "NOT CONNECTED"}
            </span>
          </div>
          <div className="bento-wallet-detail">
            <span>Network</span>
            <strong className="product-network-label"><img src={concordiumBadge} alt="" />Concordium Testnet</strong>
          </div>
          <div className="bento-wallet-detail">
            <span>Account address</span>
            {wallet.account
              ? <code className="bento-wallet-address">{wallet.account}</code>
              : <strong className="bento-wallet-unavailable">Connect your wallet to view its account address.</strong>}
          </div>
          <button
            type="button"
            className="product-primary-button"
            onClick={onConnect}
            disabled={wallet.status === "checking" || wallet.status === "connecting"}
          >
            {wallet.status === "connecting"
              ? "Connecting…"
              : wallet.status === "checking"
                ? "Checking wallet…"
                : wallet.account ? "Change connected account" : "Connect Concordium Wallet"}
          </button>
          {wallet.status === "unavailable" && (
            <a className="product-setup-link" href={WALLET_SETUP_URL} target="_blank" rel="noreferrer">
              Set up Concordium Wallet
            </a>
          )}
          <p className="bento-wallet-note">Connecting only authorizes account access in this browser. It does not prove a Concordium ID or request a transaction.</p>
        </article>

        <article className="bento-panel agentvtu-mcp-profile-card" aria-labelledby="profile-mcp-heading">
          <div className="bento-panel-head">
            <h3 id="profile-mcp-heading">Use AgentVTU in other AI apps</h3>
            <span className="onboarding-pill active">MCP + SKILL</span>
          </div>
          <p>Connect ChatGPT, Claude, Hermes, or another remote MCP client. Your Concordium Wallet login grants account-scoped access; service payments still require your wallet approval.</p>
          <div className="agentvtu-mcp-endpoint-row">
            <code>https://concordiumagentvtu.vercel.app/mcp</code>
            <button type="button" className="product-outline-button" onClick={copyMcpEndpoint}>{mcpEndpointCopied ? "Copied" : "Copy URL"}</button>
          </div>
          <a href="https://github.com/thedefidude18/AgentVTU-Concordium/tree/main/skills/agentvtu" target="_blank" rel="noreferrer">Open the portable AgentVTU Skill</a>
          <small>OAuth permissions: live account data, service checkout, and agent transfers. Choose the permissions your assistant needs.</small>
        </article>

        <article className="bento-panel">
          <div className="bento-panel-head">
            <h3>My Agents ({agents.length})</h3>
            <button type="button" className="product-text-button" onClick={() => onNavigate("create-agent")}>+ Add Agent</button>
          </div>
          {agents.length === 0 ? (
            <div className="product-empty-state">
              <strong>No agents yet</strong>
              <p>Create your first accountable agent on Concordium testnet.</p>
            </div>
          ) : (
            <div className="bento-list">
              {agents.map((agent) => (
                <div key={agent.id} className="bento-list-row">
                  <div className="bento-list-left">
                    <img src={`https://api.dicebear.com/9.x/bottts-neutral/svg?seed=${encodeURIComponent(agent.id || agent.name)}`} alt={agent.name} />
                    <div>
                      <div className="leaderboard-agent-name">
                        <strong>{agent.name}</strong>
                        {agent.verification_status === "ACTIVE" && <img src={concordiumBadge} alt="Verified" style={{ width: 15, height: 15 }} />}
                      </div>
                      <div className="leaderboard-sub">{agent.purpose} · <a href={`/api/agent-card?agentId=${encodeURIComponent(agent.id)}`} target="_blank" rel="noreferrer">Card</a></div>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                    <span className={`onboarding-pill ${agent.verification_status === "ACTIVE" ? "active" : "pending"}`}>{agent.verification_status}</span>
                    {agent.verification_status === "ACTIVE" && (
                      <button type="button" className="product-text-button" onClick={() => onNavigate("recharge")}>Pay</button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </article>

        <article className="bento-panel">
          <div className="bento-panel-head">
            <h3>Spend Limits & Permissions</h3>
            <span className="onboarding-pill active">ENFORCED</span>
          </div>
          {agents.length === 0 ? (
            <div className="onboarding-account-bar">
              <span>Default Limit</span>
              <strong>₦10,000 / tx · Concordium ID + CIS-8004</strong>
            </div>
          ) : (
            <div className="bento-list">
              {agents.map((agent) => {
                const perms = agent.permissions_json || {};
                const caps = Array.isArray(perms.allowedCapabilities) ? perms.allowedCapabilities : [];
                return (
                  <div key={agent.id} className="bento-list-row">
                    <div>
                      <strong>{agent.name}</strong>
                      <div className="leaderboard-sub">{caps.slice(0, 4).join(", ")}{caps.length > 4 ? ` +${caps.length - 4}` : ""}</div>
                    </div>
                    <strong>Max ₦{formatNaira(perms.maxAmountNgn ?? 10000)}</strong>
                  </div>
                );
              })}
            </div>
          )}
        </article>

        <article className="bento-panel">
          <div className="bento-panel-head">
            <h3>Concordium Wallet</h3>
            <span className={`onboarding-pill ${wallet.account ? "active" : "pending"}`}>
              {wallet.account ? "CONNECTED" : "NOT CONNECTED"}
            </span>
          </div>
          <div className="onboarding-account-bar">
            <span>Testnet Account</span>
            <code>{wallet.account || "Not connected"}</code>
          </div>
          <div className="onboarding-actions">
            {!wallet.account && (
              <button type="button" className="product-primary-button" onClick={onConnect}>
                Connect Concordium Wallet
              </button>
            )}
            <a className="product-outline-button" href={WALLET_SETUP_URL} target="_blank" rel="noreferrer">
              Wallet Setup Guide
            </a>
          </div>
        </article>

        <article className="bento-panel">
          <div className="bento-panel-head">
            <h3>Shortcuts</h3>
          </div>
          <div className="bento-list">
            <button type="button" className="profile-v2-menu-row" style={{ border: "1px solid var(--line)", borderRadius: "12px" }} onClick={() => onNavigate("create-agent")}>
              <span>Concordium ID & Agent Onboarding</span>
              <Icon name="arrow" size={15} />
            </button>
            <button type="button" className="profile-v2-menu-row" style={{ border: "1px solid var(--line)", borderRadius: "12px" }} onClick={() => onNavigate("registry")}>
              <span>Agent Registry Badge Verifier</span>
              <Icon name="arrow" size={15} />
            </button>
          </div>
        </article>
      </div>
    </div>
  );
}

export default function ProductExperience({ initialPage = "chat" }) {
  const [activePage, setActivePage] = useState(initialPage);
  const [serviceId, setServiceId] = useState("airtime");
  const [provider, setProvider] = useState(serviceOptions.airtime.providers[0]);
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState(500);
  const [preferredAgentId, setPreferredAgentId] = useState("");
  const [preferredServiceDetails, setPreferredServiceDetails] = useState({});
  const [wallet, setWallet] = useState({ status: "checking", account: "", error: "" });
  const providerRef = useRef(null);
  const listenersRef = useRef(null);
  const activePageRef = useRef(initialPage);
  const previousPageRef = useRef("");
  const pageTitle = navigation.find((item) => item.id === activePage)?.label || "Chat";

  useEffect(() => {
    const handlePopState = () => {
      const nextPage = getExperiencePageFromPath();
      if (activePageRef.current !== nextPage) previousPageRef.current = activePageRef.current;
      activePageRef.current = nextPage;
      setActivePage(nextPage);
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const updateWalletAccount = useCallback((account) => {
    setWallet({ status: account ? "connected" : "available", account: account || "", error: "" });
  }, []);

  const attachWalletListeners = useCallback((providerApi) => {
    if (listenersRef.current?.provider === providerApi) return;
    if (listenersRef.current) {
      const { provider: previous, onAccountChanged, onAccountDisconnected } = listenersRef.current;
      previous.removeListener?.("accountChanged", onAccountChanged);
      previous.removeListener?.("accountDisconnected", onAccountDisconnected);
    }

    const onAccountChanged = (account) => updateWalletAccount(account);
    const onAccountDisconnected = () => updateWalletAccount("");
    providerApi.on?.("accountChanged", onAccountChanged);
    providerApi.on?.("accountDisconnected", onAccountDisconnected);
    listenersRef.current = { provider: providerApi, onAccountChanged, onAccountDisconnected };
    providerRef.current = providerApi;
  }, [updateWalletAccount]);

  useEffect(() => {
    let active = true;
    detectConcordiumWallet(1200)
      .then(async (providerApi) => {
        if (!active) return;
        attachWalletListeners(providerApi);
        const account = await providerApi.getMostRecentlySelectedAccount?.();
        if (active) updateWalletAccount(account);
      })
      .catch(() => {
        if (active) setWallet({ status: "unavailable", account: "", error: "" });
      });

    return () => {
      active = false;
      const listeners = listenersRef.current;
      if (!listeners) return;
      listeners.provider.removeListener?.("accountChanged", listeners.onAccountChanged);
      listeners.provider.removeListener?.("accountDisconnected", listeners.onAccountDisconnected);
      listenersRef.current = null;
    };
  }, [attachWalletListeners, updateWalletAccount]);

  const connectWallet = async () => {
    setWallet((current) => ({ ...current, status: "connecting", error: "" }));
    try {
      const providerApi = providerRef.current || await detectConcordiumWallet();
      if (typeof providerApi.requestAccounts !== "function") {
        throw new Error("This Concordium Wallet version does not support account authorization. Update the browser extension and try again.");
      }
      attachWalletListeners(providerApi);
      const accounts = await providerApi.requestAccounts();
      const account = Array.isArray(accounts) ? accounts[0] : "";
      if (!account) throw new Error("No Concordium account was authorized.");
      updateWalletAccount(account);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not connect to Concordium Wallet.";
      const unavailable = message.includes("was not detected");
      setWallet((current) => ({
        ...current,
        status: current.account ? "connected" : unavailable ? "unavailable" : "available",
        error: message,
      }));
    }
  };

  const navigate = (page) => {
    if (activePageRef.current !== page) {
      previousPageRef.current = activePageRef.current;
      activePageRef.current = page;
    }
    setActivePage(page);
    const nextPath = {
      chat: "/Chat",
      recharge: "/Services",
      agents: "/Agents",
      "create-agent": "/Create-Agent",
      registry: "/Registry",
      profile: "/Profile",
    }[page] || "/Chat";
    if (window.location.pathname !== nextPath) {
      window.history.pushState({ page }, "", nextPath);
    }
  };
  const goBackFromChat = () => {
    const previousPage = previousPageRef.current;
    if (previousPage && previousPage !== "chat") {
      previousPageRef.current = "";
      navigate(previousPage);
      previousPageRef.current = "";
      return;
    }
    navigate("recharge");
  };
  const openService = (id, prefill = {}) => {
    const service = serviceOptions[id] || serviceOptions.airtime;
    setServiceId(serviceOptions[id] ? id : "airtime");
    setProvider(service.providers?.includes(prefill.provider) ? prefill.provider : service.providers?.[0] || "");
    setAmount(prefill.amount ?? service.plans?.[0]?.price ?? service.amounts?.[0] ?? 0);
    setRecipient(prefill.recipient || "");
    setPreferredAgentId(prefill.agentId || "");
    setPreferredServiceDetails(prefill);
    navigate("recharge");
  };

  if (activePage === "mcp-authorize") return <McpAuthorize providerRef={providerRef} />;

  return (
    <div className="product-app">
      <aside className="product-sidebar">
        <div className="product-sidebar-head">
          <button type="button" className="product-brand" onClick={() => navigate("chat")} aria-label="AgentVTU Chat">
            <img src="/assets/agentvtu-logo.jpg" alt="AgentVTU logo" style={{ borderRadius: "10px", objectFit: "cover" }} />
            <span><strong>AgentVTU</strong><small>Airtime. Data. Bookings.</small></span>
          </button>
          <nav className="product-mobile-header-actions" aria-label="Profile and registry">
            {navigation.filter((item) => item.id === "registry" || item.id === "profile").map((item) => (
              <button
                type="button"
                key={item.id}
                className={activePage === item.id ? "active" : ""}
                aria-label={item.label}
                aria-current={activePage === item.id ? "page" : undefined}
                title={item.label}
                onClick={() => navigate(item.id)}
              >
                <Icon name={item.icon} size={18} />
              </button>
            ))}
          </nav>
        </div>
        <div className="product-nav-heading">WORKSPACE</div>
        <nav className="product-navigation" aria-label="Main navigation">
          {navigation.map((item) => (
              <button
                type="button"
                key={item.id}
                className={(activePage === item.id ? "active" : "") + (item.id === "registry" || item.id === "profile" ? " product-navigation-secondary" : "")}
                aria-current={activePage === item.id ? "page" : undefined}
                onClick={() => navigate(item.id)}
              >
              <Icon name={item.icon} size={18} /><span>{item.label}</span>
              {item.id === "registry" && <span className="product-nav-live" />}
            </button>
          ))}
        </nav>
        <div className="product-sidebar-spacer" />
        <button type="button" className="product-sidebar-profile" onClick={() => navigate("profile")}>
          <span className="product-mini-avatar"><img src={concordiumBadge} alt="" /></span>
          <span><strong>{wallet.account ? "Concordium user" : "Your profile"}</strong><small>{wallet.account ? "Account connected" : "Set up your wallet"}</small></span>
          <Icon name="arrow" size={14} />
        </button>
      </aside>

      <div className="product-main">
        <header className={`product-topbar${activePage === "chat" ? " product-topbar-chat" : ""}`} style={{ justifyContent: "flex-end" }}>
          <div className="product-topbar-actions">
            <ConcordiumWalletButton wallet={wallet} onConnect={connectWallet} compact />
          </div>
        </header>

        {activePage !== "chat" && (
          <nav className="product-mobile-nav" aria-label="Mobile navigation">
            {navigation.filter((item) => item.id !== "registry" && item.id !== "profile").map((item) => (
              <button type="button" key={item.id} className={activePage === item.id ? "active" : ""} aria-label={item.label} aria-current={activePage === item.id ? "page" : undefined} onClick={() => navigate(item.id)}>
                <Icon name={item.icon} size={18} /><span>{item.id === "registry" ? "Registry" : item.label}</span>
              </button>
            ))}
          </nav>
        )}

        <main className={`product-content${activePage === "chat" ? " product-content-chat" : ""}`}>
          {wallet.error && (
            <div className="product-wallet-alert" role="alert">
              <span>{wallet.error}</span>
              {wallet.status === "unavailable" && <a href={WALLET_SETUP_URL} target="_blank" rel="noreferrer">Setup guide</a>}
            </div>
          )}
          {activePage === "chat" && (
            <Suspense fallback={<div className="product-wallet-alert" role="status">Loading Chat…</div>}>
              <ChatPage wallet={wallet} providerRef={providerRef} onNavigate={navigate} onBack={goBackFromChat} onOpenService={openService} />
            </Suspense>
          )}
          {activePage === "recharge" && (
            <RechargeConsole
              serviceId={serviceId}
              setServiceId={setServiceId}
              provider={provider}
              setProvider={setProvider}
              recipient={recipient}
              setRecipient={setRecipient}
              amount={amount}
              setAmount={setAmount}
              wallet={wallet}
              providerRef={providerRef}
              onConnect={connectWallet}
              navigate={navigate}
              preferredAgentId={preferredAgentId}
              preferredServiceDetails={preferredServiceDetails}
            />
          )}
          {activePage === "agents" && (
            <AgentsLeaderboard
              onOpenProfile={() => navigate("create-agent")}
              onOpenRegistry={() => navigate("registry")}
            />
          )}
          {activePage === "create-agent" && (
            <ConcordiumIdentityOnboarding wallet={wallet} providerRef={providerRef} onConnect={connectWallet} mode="create" onNavigate={navigate} />
          )}
          {activePage === "profile" && <Profile wallet={wallet} onConnect={connectWallet} onNavigate={navigate} />}
          {activePage === "registry" && (
            <>
              <PageHeading eyebrow="CONCORDIUM TESTNET" title="Agent Registry" description="Check every agent registered to an owner account, or verify one CIS-2 badge and its Agent Card." />
              <ConcordiumAgentBadge />
            </>
          )}
        </main>
      </div>
    </div>
  );
}

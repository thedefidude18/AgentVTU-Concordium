import { useCallback, useEffect, useRef, useState } from "react";
import { detectConcordiumProvider } from "@concordium/browser-wallet-api-helpers";
import { validateAnchorRegistryIdentity, validateCardAnchorResult, validateDynamicSetAgentUriPayload } from "./agent-card-anchor.js";
import { REGISTRY_UPDATE } from "./registry-update.js";
import "./registry-update.css";

const REGISTRY_MCP_URL = "https://agent-registry-mcp.concordium.com";

function bytesToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return window.btoa(binary);
}

async function fetchJson(url) {
  const response = await fetch(url, { cache: "no-store" });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}).`);
  return payload;
}

function RegistryUpdateHeader() {
  return (
    <header className="registry-update-header">
      <a className="registry-update-brand" href="/" aria-label="Return to AgentVTU">
        <img src="/assets/agentvtu-icon.png" alt="" />
        <span><strong>AgentVTU</strong><small>Concordium testnet</small></span>
      </a>
      <a className="registry-update-back" href="/">Back to platform</a>
    </header>
  );
}

export default function AgentCardAnchor({ agentId }) {
  const [agent, setAgent] = useState(null);
  const [ownerAccount, setOwnerAccount] = useState("");
  const [account, setAccount] = useState("");
  const [walletStatus, setWalletStatus] = useState("checking");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [transactionUrl, setTransactionUrl] = useState("");
  const providerRef = useRef(null);

  useEffect(() => {
    let active = true;
    async function loadAgent() {
      try {
        if (!agentId) throw new Error("The agent ID is missing from this update link.");
        const response = await fetch(`/api/agent-card?agentId=${encodeURIComponent(agentId)}`, { cache: "no-store" });
        const card = await response.json();
        if (!response.ok) throw new Error(card.error || "Could not load this agent's public card.");
        const badgeExtension = card.capabilities?.extensions?.find((extension) =>
          extension.uri === "https://docs.concordium.com/a2a-extensions/concordium-badge/v1",
        );
        const tokenAddressValue = badgeExtension?.params?.tokenAddress;
        const ownerValue = badgeExtension?.params?.owner?.account;
        if (typeof tokenAddressValue !== "string" || !tokenAddressValue.includes("/cis-2:")) {
          throw new Error("Link this agent's active CIS-2 badge in AgentVTU before anchoring its card.");
        }
        if (typeof ownerValue !== "string" || !ownerValue.includes(":")) {
          throw new Error("The public Agent Card does not identify a Concordium owner account.");
        }
        const tokenAddress = tokenAddressValue.split("/cis-2:").pop();
        const linkedOwner = ownerValue.split(":").pop();
        const cardUrl = new URL(card.url);
        if (
          !tokenAddress ||
          !linkedOwner ||
          cardUrl.origin !== window.location.origin ||
          cardUrl.pathname !== "/api/agent-card" ||
          cardUrl.searchParams.get("agentId") !== agentId
        ) {
          throw new Error("The public Agent Card does not match this agent's anchor link.");
        }
        if (active) {
          setAgent({
            id: agentId,
            name: card.name,
            concordium_registry_token: tokenAddress,
            agent_card_url: card.url,
          });
          setOwnerAccount(linkedOwner);
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Could not load this agent.");
      }
    }

    loadAgent();
    return () => {
      active = false;
    };
  }, [agentId]);

  useEffect(() => {
    let active = true;
    detectConcordiumProvider()
      .then(async (provider) => {
        if (!active) return;
        providerRef.current = provider;
        const selectedAccount = await provider.getMostRecentlySelectedAccount();
        if (active) {
          setAccount(selectedAccount || "");
          setWalletStatus("available");
        }
      })
      .catch(() => {
        if (active) setWalletStatus("unavailable");
      });
    return () => {
      active = false;
    };
  }, []);

  const connectWallet = useCallback(async () => {
    setError("");
    setMessage("");
    setWalletStatus("connecting");
    try {
      const provider = providerRef.current || await detectConcordiumProvider();
      const accounts = await provider.requestAccounts();
      const selectedAccount = Array.isArray(accounts) ? accounts[0] : "";
      if (!selectedAccount) throw new Error("No Concordium account was authorized.");
      providerRef.current = provider;
      setAccount(selectedAccount);
      setWalletStatus("available");
    } catch (reason) {
      setWalletStatus("available");
      setError(reason instanceof Error ? reason.message : "Could not connect Concordium Wallet.");
    }
  }, []);

  const submitUpdate = useCallback(async () => {
    if (!agent || !ownerAccount) return;
    setBusy(true);
    setError("");
    setMessage("");
    setTransactionUrl("");
    try {
      const provider = providerRef.current || await detectConcordiumProvider();
      providerRef.current = provider;
      let selectedAccount = account;
      if (!selectedAccount) {
        const accounts = await provider.requestAccounts();
        selectedAccount = Array.isArray(accounts) ? accounts[0] : "";
        setAccount(selectedAccount || "");
      }
      if (selectedAccount !== ownerAccount) {
        throw new Error("Connect the Concordium account that owns this agent's Registry badge.");
      }

      const selectedChain = await provider.getSelectedChain();
      if (selectedChain?.toLowerCase() !== REGISTRY_UPDATE.testnetGenesisHash) {
        throw new Error("Switch Concordium Wallet to Testnet, then reconnect before submitting.");
      }

      const agentUri = agent.agent_card_url;
      setMessage("Fetching the final Agent Card and checking its live hash…");
      const cardResponse = await fetch(agentUri, { cache: "no-store" });
      if (!cardResponse.ok) throw new Error(`Agent Card returned HTTP ${cardResponse.status}.`);
      const cardBytes = await cardResponse.arrayBuffer();
      const digest = await window.crypto.subtle.digest("SHA-256", cardBytes);
      const metadataHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const advertisedHash = cardResponse.headers.get("X-Agent-Card-SHA256");
      if (!advertisedHash || advertisedHash.toLowerCase() !== metadataHash) {
        throw new Error("The official card-builder hash does not match the live card bytes. Nothing was sent.");
      }

      const card = JSON.parse(new TextDecoder().decode(cardBytes));
      const badgeExtension = card.capabilities?.extensions?.find((extension) =>
        extension.uri === "https://docs.concordium.com/a2a-extensions/concordium-badge/v1",
      );
      if (
        card.url !== agentUri ||
        !badgeExtension?.params?.tokenAddress?.endsWith(`/cis-2:${agent.concordium_registry_token}`) ||
        !badgeExtension?.params?.owner?.account?.endsWith(`:${ownerAccount}`)
      ) {
        throw new Error("The final Agent Card does not identify this badge and its owner. Nothing was sent.");
      }

      const currentState = await fetchJson(`/api/concordium-badge?tokenAddress=${encodeURIComponent(agent.concordium_registry_token)}`);
      validateAnchorRegistryIdentity(currentState, {
        tokenAddress: agent.concordium_registry_token,
        ownerAccount,
      });
      const expected = {
        tokenAddress: agent.concordium_registry_token,
        tokenId: currentState.tokenId,
        ownerAccount,
        agentUri,
        metadataHash,
      };

      setMessage("Building and validating CIS-8004.setAgentURI…");
      const query = new URLSearchParams({
        network: "testnet",
        agent_uri: agentUri,
        metadata_hash_hex: metadataHash,
        sender: ownerAccount,
      });
      const transaction = validateDynamicSetAgentUriPayload(
        await fetchJson(`${REGISTRY_MCP_URL}/v1/build-set-agent-uri/${encodeURIComponent(agent.concordium_registry_token)}?${query}`),
        expected,
      );

      const {
        AccountAddress,
        AccountTransactionType,
        CcdAmount,
        ConcordiumGRPCClient,
        ContractAddress,
        ContractName,
        Energy,
        EntrypointName,
        ModuleReference,
        Parameter,
        ReceiveName,
        SchemaVersion,
        TransactionHash,
        serializeUpdateContractParameters,
      } = await import("@concordium/web-sdk");
      const grpc = new ConcordiumGRPCClient(provider.grpcTransport);
      const moduleReference = ModuleReference.fromHexString(REGISTRY_UPDATE.moduleReference);
      const moduleSchema = await grpc.getEmbeddedSchema(moduleReference);
      if (!moduleSchema) throw new Error("Could not retrieve the CIS-8004 contract schema from testnet.");

      const version = moduleSchema.type === "unversioned"
        ? moduleSchema.version === 0 ? SchemaVersion.V0 : SchemaVersion.V1
        : undefined;
      const schemaBytes = new Uint8Array(moduleSchema.buffer);
      const serialized = serializeUpdateContractParameters(
        ContractName.fromString(REGISTRY_UPDATE.contractName),
        EntrypointName.fromString(REGISTRY_UPDATE.entrypoint),
        transaction.parameter_json,
        schemaBytes.buffer,
        version,
      );
      if (Parameter.toHexString(serialized).toLowerCase() !== transaction.parameter_hex.toLowerCase()) {
        throw new Error("The wallet parameter did not match the Registry's serialized payload; nothing was sent.");
      }

      const contractAddress = ContractAddress.create(
        BigInt(REGISTRY_UPDATE.contractIndex),
        BigInt(REGISTRY_UPDATE.contractSubindex),
      );
      const receiveName = ReceiveName.fromString("CIS-8004.setAgentURI");
      const simulation = await grpc.invokeContract({
        contract: contractAddress,
        method: receiveName,
        invoker: AccountAddress.fromBase58(selectedAccount),
        parameter: serialized,
      });
      if (!simulation || simulation.tag === "failure") {
        throw new Error("Testnet rejected the setAgentURI preflight. No transaction was sent.");
      }

      setMessage(`Review the Concordium Wallet prompt. It should show only CIS-8004.setAgentURI for token ID ${currentState.tokenId}.`);
      const txHash = await provider.sendTransaction(
        selectedAccount,
        AccountTransactionType.Update,
        {
          amount: CcdAmount.fromMicroCcd(0n),
          address: contractAddress,
          receiveName,
          maxContractExecutionEnergy: Energy.create(BigInt(transaction.suggested_energy)),
        },
        transaction.parameter_json,
        { type: "module", value: bytesToBase64(moduleSchema.buffer) },
        version,
      );

      const explorerUrl = `https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${txHash}`;
      setTransactionUrl(explorerUrl);
      setMessage("Transaction submitted. Waiting for testnet finalization…");
      await grpc.waitForTransactionFinalization(TransactionHash.fromHexString(txHash));

      const updatedState = await fetchJson(`/api/concordium-badge?tokenAddress=${encodeURIComponent(agent.concordium_registry_token)}`);
      validateCardAnchorResult(updatedState, expected);
      setMessage(`Success: ${agent.name} is active, and its Agent Card hash now matches the on-chain hash.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The update failed. No success was assumed.");
    } finally {
      setBusy(false);
    }
  }, [account, agent, ownerAccount]);

  return (
    <div className="registry-update-page">
      <RegistryUpdateHeader />
      <main className="registry-update-main">
        <div className="registry-update-eyebrow">AGENT CARD ANCHOR</div>
        <h1>Update {agent?.name || "agent"} card anchor</h1>
        <p className="registry-update-intro">
          This step submits only the separate <code>CIS-8004.setAgentURI</code> update for the final Agent Card.
          Registration and badge minting are not repeated.
        </p>

        <section className="registry-update-summary" aria-label="Transaction details">
          <div><span>Network</span><strong>Concordium Testnet</strong></div>
          <div><span>Operation</span><strong>CIS-8004.setAgentURI</strong></div>
          <div><span>Agent</span><strong>{agent?.name || (error ? "Unavailable" : "Loading…")}</strong></div>
          <div><span>Badge token</span><code>{agent?.concordium_registry_token || (error ? "Unavailable" : "Loading…")}</code></div>
          <div className="registry-update-wide"><span>Owner account</span><code>{ownerAccount || (error ? "Unavailable" : "Loading…")}</code></div>
          <div className="registry-update-wide"><span>Agent Card URI</span><code>{agent?.agent_card_url || (error ? "Unavailable" : "Loading…")}</code></div>
        </section>

        <aside className="registry-update-notice">
          This will not register another agent, transfer ownership, or send CCD to a recipient.
          Your testnet account pays the transaction fee; review the wallet prompt before approving.
        </aside>

        <div className="registry-update-actions">
          {account === ownerAccount && ownerAccount ? (
            <div className="registry-update-connected" role="status">Connected to this agent&apos;s owner account.</div>
          ) : (
            <button type="button" className="registry-update-button secondary" onClick={connectWallet} disabled={!agent || walletStatus === "connecting" || walletStatus === "checking"}>
              {walletStatus === "connecting" ? "Connecting…" : "Connect owner wallet"}
            </button>
          )}
          <button type="button" className="registry-update-button" onClick={submitUpdate} disabled={busy || !agent || account !== ownerAccount}>
            {busy ? "Preparing / waiting…" : "Review and submit setAgentURI"}
          </button>
        </div>

        {walletStatus === "unavailable" && (
          <p className="registry-update-help" role="status">Concordium Wallet was not detected. Open this page in the browser where its extension is enabled.</p>
        )}
        {message && <p className="registry-update-status" role="status" aria-live="polite">{message}</p>}
        {error && <p className="registry-update-error" role="alert">{error}</p>}
        {transactionUrl && <a className="registry-update-transaction" href={transactionUrl} target="_blank" rel="noreferrer">View this transaction in CCDScan</a>}
      </main>
    </div>
  );
}

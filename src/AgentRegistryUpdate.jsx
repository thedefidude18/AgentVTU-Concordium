import React, { useCallback, useEffect, useRef, useState } from "react";
import { detectConcordiumProvider } from "@concordium/browser-wallet-api-helpers";
import { REGISTRY_UPDATE, validateRegistryState, validateSetAgentUriPayload } from "./registry-update.js";
import "./registry-update.css";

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
  if (!response.ok) throw new Error(`Request failed (${response.status}): ${url}`);
  return response.json();
}

async function fetchCardHash() {
  const response = await fetch(REGISTRY_UPDATE.agentUri, { cache: "no-store" });
  if (!response.ok) throw new Error(`Agent Card returned HTTP ${response.status}.`);
  const cardBytes = await response.arrayBuffer();
  const digest = await window.crypto.subtle.digest("SHA-256", cardBytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function getBuilderPayload() {
  const query = new URLSearchParams({
    network: REGISTRY_UPDATE.network,
    agent_uri: REGISTRY_UPDATE.agentUri,
    metadata_hash_hex: REGISTRY_UPDATE.metadataHash,
    sender: REGISTRY_UPDATE.ownerAccount,
  });
  const endpoint = `https://agent-registry-mcp.concordium.com/v1/build-set-agent-uri/${REGISTRY_UPDATE.tokenAddress}?${query}`;
  const payload = await fetchJson(endpoint);
  validateSetAgentUriPayload(payload);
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

export default function AgentRegistryUpdate() {
  const [account, setAccount] = useState("");
  const [walletStatus, setWalletStatus] = useState("checking");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [transactionUrl, setTransactionUrl] = useState("");
  const providerRef = useRef(null);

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
      if (selectedAccount !== REGISTRY_UPDATE.ownerAccount) {
        throw new Error("Connect the owner account that controls Agent #1956 before continuing.");
      }

      const selectedChain = await provider.getSelectedChain();
      if (selectedChain?.toLowerCase() !== REGISTRY_UPDATE.testnetGenesisHash) {
        throw new Error("Switch Concordium Wallet to Testnet, then reconnect before submitting.");
      }

      setMessage("Checking the published card and on-chain agent…");
      const actualCardHash = await fetchCardHash();
      if (actualCardHash !== REGISTRY_UPDATE.metadataHash) {
        throw new Error("The live Agent Card hash changed. Stop here and refresh before signing.");
      }

      const stateUrl = `https://agent-registry-mcp.concordium.com/v1/badge-check/${REGISTRY_UPDATE.tokenAddress}?network=testnet`;
      const currentState = await fetchJson(stateUrl);
      const alreadyUpdated = validateRegistryState(currentState);
      if (alreadyUpdated && currentState.badge_valid) {
        setMessage("Agent #1956 is already updated and verified. No transaction was sent.");
        return;
      }

      const transaction = await getBuilderPayload();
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
      const receiveName = ReceiveName.fromString(`${REGISTRY_UPDATE.contractName}.${REGISTRY_UPDATE.entrypoint}`);
      const simulation = await grpc.invokeContract({
        contract: contractAddress,
        method: receiveName,
        invoker: AccountAddress.fromBase58(selectedAccount),
        parameter: serialized,
      });
      if (!simulation || simulation.tag === "failure") {
        throw new Error("Testnet rejected the setAgentURI preflight. No transaction was sent.");
      }

      setMessage("Review the Concordium Wallet prompt. It should show CIS-8004.setAgentURI for Agent #1956.");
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

      const updatedState = await fetchJson(stateUrl);
      const nowVerified = validateRegistryState(updatedState);
      if (!nowVerified || !updatedState.badge_valid) {
        throw new Error("Transaction finalized, but the Registry has not confirmed the new hash yet. Check the transaction result and retry verification shortly.");
      }
      setMessage("Success: Agent #1956 is active, and the card hash now matches the on-chain hash.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The update failed. No success was assumed.");
    } finally {
      setBusy(false);
    }
  }, [account]);

  return (
    <div className="registry-update-page">
      <RegistryUpdateHeader />
      <main className="registry-update-main">
        <div className="registry-update-eyebrow">ONE-TIME TESTNET MAINTENANCE</div>
        <h1>Update Agent #1956 card anchor</h1>
        <p className="registry-update-intro">
          The earlier transaction called <code>register</code>. This page submits only the separate
          <code> CIS-8004.setAgentURI</code> update needed to anchor the current Agent Card hash.
        </p>

        <section className="registry-update-summary" aria-label="Transaction details">
          <div><span>Network</span><strong>Concordium Testnet</strong></div>
          <div><span>Operation</span><strong>CIS-8004.setAgentURI</strong></div>
          <div><span>Agent</span><strong>#1956 · {REGISTRY_UPDATE.tokenAddress}</strong></div>
          <div><span>Owner account</span><strong>{REGISTRY_UPDATE.ownerAccount}</strong></div>
          <div className="registry-update-wide"><span>Agent Card URI</span><code>{REGISTRY_UPDATE.agentUri}</code></div>
          <div className="registry-update-wide"><span>New SHA-256 metadata hash</span><code>{REGISTRY_UPDATE.metadataHash}</code></div>
        </section>

        <aside className="registry-update-notice">
          This will not register another agent, transfer ownership, or send CCD to a recipient.
          The transaction fee is paid by your testnet account; review the wallet prompt before approving.
        </aside>

        <div className="registry-update-actions">
          {account === REGISTRY_UPDATE.ownerAccount ? (
            <div className="registry-update-connected" role="status">Connected to the Agent #1956 owner account.</div>
          ) : (
            <button type="button" className="registry-update-button secondary" onClick={connectWallet} disabled={walletStatus === "connecting" || walletStatus === "checking"}>
              {walletStatus === "connecting" ? "Connecting…" : "Connect owner wallet"}
            </button>
          )}
          <button type="button" className="registry-update-button" onClick={submitUpdate} disabled={busy || account !== REGISTRY_UPDATE.ownerAccount}>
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

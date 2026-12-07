import { useState } from "react";
import concordiumBadge from "../concordiumbadge.svg";

const BADGE_STORAGE_KEY = "agentvtu.concordiumTestnetBadge";
const REGISTRY_URL = "https://testnet-agent-registry.concordium.com/";
const BADGE_DOCS_URL = "https://docs.concordium.com/en/mainnet/technical-reference/agent-registry/mcp-service.html";

function readSavedBadge() {
  try {
    return window.localStorage.getItem(BADGE_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

export default function ConcordiumAgentBadge() {
  const [badgeAddress, setBadgeAddress] = useState(readSavedBadge);
  const [verification, setVerification] = useState(null);
  const [error, setError] = useState("");
  const [storageWarning, setStorageWarning] = useState("");
  const [busy, setBusy] = useState(false);

  const verifyBadge = async (event) => {
    event.preventDefault();
    const tokenAddress = badgeAddress.trim();
    setBusy(true);
    setError("");
    setStorageWarning("");
    setVerification(null);
    try {
      const response = await fetch(`/api/concordium-badge?tokenAddress=${encodeURIComponent(tokenAddress)}`);
      let payload;
      try {
        payload = await response.json();
      } catch {
        throw new Error("The verification service returned an invalid response.");
      }
      if (!response.ok) throw new Error(payload.error || "Could not verify the Concordium badge.");
      const responseMatchesInput = payload.lookupType === "account"
        ? payload.accountAddress === tokenAddress && Array.isArray(payload.agents)
        : payload.lookupType === "badge" && payload.tokenAddress === tokenAddress;
      if (typeof payload.verified !== "boolean" || !responseMatchesInput) {
        throw new Error("The Concordium registry returned an invalid verification result.");
      }
      setVerification(payload);
      try {
        window.localStorage.setItem(BADGE_STORAGE_KEY, tokenAddress);
      } catch {
        setStorageWarning("This browser could not save the badge address for your next visit.");
      }
    } catch (verifyError) {
      setError(verifyError?.message || "Could not verify the Concordium badge.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="concordium-panel concordium-badge-card">
      <div className="concordium-badge-heading">
        <img className="concordium-badge-mark" src={concordiumBadge} alt="" />
        <div>
          <span className="concordium-kicker">CONCORDIUM TESTNET · AGENT REGISTRY</span>
          <h3>Verified by Concordium</h3>
          <p>Check a CIS-2 badge directly, or look up a Concordium owner account and verify every agent badge it holds.</p>
        </div>
        <a href={REGISTRY_URL} target="_blank" rel="noreferrer">Open Registry</a>
      </div>

      <form className="concordium-badge-form" onSubmit={verifyBadge}>
        <label htmlFor="concordium-badge-address">CIS-2 badge token or owner account</label>
        <div>
          <input
            id="concordium-badge-address"
            autoCapitalize="off"
            autoComplete="off"
            maxLength={64}
            placeholder="Paste a badge or Concordium account address"
            spellCheck={false}
            value={badgeAddress}
            onChange={(event) => {
              setBadgeAddress(event.target.value);
              setVerification(null);
              setError("");
            }}
          />
          <button type="submit" className="concordium-primary-button" disabled={busy || !badgeAddress.trim()}>
            {busy ? "Checking registry…" : "Verify on testnet"}
          </button>
        </div>
      </form>

      {error && <p className="concordium-badge-error" role="alert">{error}</p>}
      {storageWarning && <p className="concordium-badge-note" role="status">{storageWarning}</p>}

      {verification && verification.lookupType === "account" && (
        <div className={`concordium-badge-result${verification.verified ? " verified" : " unverified"}`} role="status" aria-live="polite">
          <strong>
            {verification.agentCount === 0
              ? "No agents registered to this account on Concordium testnet"
              : verification.verified
                ? `All ${verification.agentCount} registered agents passed testnet verification`
                : `${verification.summary.invalid} of ${verification.agentCount} registered agents need attention`}
          </strong>
          <dl>
            <div><dt>Registry network</dt><dd>{verification.network}</dd></div>
            <div><dt>Concordium owner account</dt><dd><code>{verification.accountAddress}</code></dd></div>
            <div><dt>Registered agents</dt><dd>{verification.agentCount}</dd></div>
            {verification.agentCount > 0 && <div><dt>Valid badges</dt><dd>{verification.summary.valid} valid · {verification.summary.invalid} invalid</dd></div>}
          </dl>
          {verification.agents.length > 0 && (
            <ul className="concordium-badge-checks">
              {verification.agents.map((agent) => (
                <li className={agent.verified ? "pass" : "fail"} key={agent.tokenAddress}>
                  {agent.verified ? "Verified" : "Not verified"} · {agent.tokenAddress} · {agent.status}
                </li>
              ))}
            </ul>
          )}
          {verification.agents.flatMap((agent) => agent.issues || []).length > 0 && (
            <ul className="concordium-badge-issues">
              {verification.agents.flatMap((agent) => agent.issues || []).map((issue, index) => <li key={`${issue.severity}-${index}`}>{issue.message}</li>)}
            </ul>
          )}
          <a
            href={`https://agent-registry-mcp.concordium.com/v1/check-badge/${encodeURIComponent(verification.accountAddress)}?network=testnet`}
            target="_blank"
            rel="noreferrer"
          >
            View registry account response
          </a>
        </div>
      )}

      {verification && verification.lookupType === "badge" && (
        <div className={`concordium-badge-result${verification.verified ? " verified" : " unverified"}`} role="status" aria-live="polite">
          <strong>{verification.verified ? "Active and verified on Concordium testnet" : "Not verified as an active Concordium testnet badge"}</strong>
          <dl>
            <div><dt>Registry network</dt><dd>{verification.network || "Unknown"}</dd></div>
            <div><dt>Agent status</dt><dd>{verification.status || "Unknown"}</dd></div>
            {verification.tokenId && <div><dt>Agent token ID</dt><dd>{verification.tokenId}</dd></div>}
            {verification.ownerAccount && <div><dt>Concordium owner account</dt><dd><code>{verification.ownerAccount}</code></dd></div>}
          </dl>
          <ul className="concordium-badge-checks">
            <li className={verification.checks?.active ? "pass" : "fail"}>Agent is active</li>
            <li className={verification.checks?.cardIntegrity ? "pass" : "fail"}>Agent Card hash matches the on-chain record</li>
            <li className={verification.checks?.badgeWellFormed ? "pass" : "fail"}>Badge is present and well formed</li>
            <li className={verification.checks?.testnetContracts ? "pass" : "fail"}>Badge is registered on Concordium testnet</li>
          </ul>
          {verification.issues?.length > 0 && (
            <ul className="concordium-badge-issues">
              {verification.issues.map((issue, index) => <li key={`${issue.severity}-${index}`}>{issue.message}</li>)}
            </ul>
          )}
          <a
            href={`https://agent-registry-mcp.concordium.com/v1/check-badge/${encodeURIComponent(verification.tokenAddress)}?network=testnet`}
            target="_blank"
            rel="noreferrer"
          >
            View registry verification response
          </a>
        </div>
      )}

      <p className="concordium-badge-note">
        Account lookup checks every agent badge registered to that owner. Badge lookup verifies the registry status and Agent Card integrity; neither lookup proves that the current browser user controls the Concordium owner account.
      </p>
      <a className="concordium-badge-docs" href={BADGE_DOCS_URL} target="_blank" rel="noreferrer">Badge verification specification</a>
    </article>
  );
}

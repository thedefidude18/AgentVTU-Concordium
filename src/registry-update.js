export const REGISTRY_UPDATE = Object.freeze({
  network: "testnet",
  tokenId: 1956,
  tokenAddress: "JyP9WyvuUqADHx4rPBHnd",
  ownerAccount: "4TB1nn7E2xQ5TiuyXYsFKdTpXjHhWsxhphjW5YR2Lzt77AARZS",
  agentUri: "https://concordiumagentvtu.vercel.app/.well-known/agent-card.json",
  metadataHash: "4168ee6ddc9f07b26e3187d5829022390f53510e47c071f94a581fc2024bc885",
  contractIndex: 12802,
  contractSubindex: 0,
  contractName: "CIS-8004",
  entrypoint: "setAgentURI",
  moduleReference: "0e57473715d1c2a364fa626b8783688db32b7fac9d0e2fc97043da91e1a7d3eb",
  testnetGenesisHash: "4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796",
});

export function validateRegistryState(state) {
  if (!state || state.network !== REGISTRY_UPDATE.network) {
    throw new Error("The Registry did not confirm this agent is on testnet.");
  }
  if (
    Number(state.token_id) !== REGISTRY_UPDATE.tokenId ||
    state.token_address !== REGISTRY_UPDATE.tokenAddress ||
    state.agent_uri !== REGISTRY_UPDATE.agentUri ||
    state.on_chain?.owner_account !== REGISTRY_UPDATE.ownerAccount ||
    state.on_chain?.status !== "Active" ||
    state.on_chain?.agent_uri !== REGISTRY_UPDATE.agentUri ||
    state.card_sha256?.toLowerCase() !== REGISTRY_UPDATE.metadataHash
  ) {
    throw new Error("The Registry details do not match the expected AgentVTU card and owner.");
  }

  const failedChecks = Object.entries(state.checks || {})
    .filter(([name, passed]) =>
      name !== "hash_matches_on_chain" &&
      name !== "badge_embedding" &&
      passed !== true
    )
    .map(([name]) => name);
  if (failedChecks.length > 0) {
    throw new Error(`Registry preflight failed: ${failedChecks.join(", ")}.`);
  }

  const unexpectedIssues = (state.issues || []).filter((issue) => issue.field !== "metadata_hash");
  if (unexpectedIssues.length > 0) {
    throw new Error(`Registry reports an unrelated issue: ${unexpectedIssues[0].message}`);
  }

  return state.on_chain.metadata_hash_hex?.toLowerCase() === REGISTRY_UPDATE.metadataHash;
}

export function validateSetAgentUriPayload(payload) {
  if (
    !payload ||
    payload.network !== REGISTRY_UPDATE.network ||
    payload.contract_address?.index !== REGISTRY_UPDATE.contractIndex ||
    payload.contract_address?.subindex !== REGISTRY_UPDATE.contractSubindex ||
    payload.receive_name !== `${REGISTRY_UPDATE.contractName}.${REGISTRY_UPDATE.entrypoint}` ||
    payload.sender !== REGISTRY_UPDATE.ownerAccount ||
    !/^[0-9a-f]+$/i.test(payload.parameter_hex || "") ||
    !payload.parameter_json ||
    !Number.isInteger(payload.suggested_energy) ||
    payload.suggested_energy <= 0
  ) {
    throw new Error("The Registry returned an unexpected setAgentURI transaction payload.");
  }
}

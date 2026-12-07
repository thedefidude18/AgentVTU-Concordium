# AgentVTU — Concordium Agent Platform

AgentVTU is a Concordium-first prototype for accountable agents. It includes a testnet Agent Registry badge verifier and a staged agent onboarding flow that uses the official Concordium Registry MCP card builder.

## Run locally

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. No wallet connection or server credentials are needed for the badge verifier.

## Concordium Agent Registry

On the Agent Registry page, enter either a Base58 CIS-2 badge token address or a Concordium owner account. The server requests testnet from the official Concordium Registry and verifies a badge's active on-chain status, card hash, owner, chain, and contract checks. Account lookups check every agent badge held by that account and explicitly report when no agents are registered.

The last queried address is saved in this browser's local storage. This lookup is read-only and does not prove that the current user controls the Concordium owner account.

## Agent onboarding and card anchoring

The app's onboarding is staged so the public card's final bytes can include the minted CIS-2 token before its hash is stored on-chain:

1. Verify the owner with Concordium ID and create a pending AgentVTU record.
2. Register the agent on the [Concordium Testnet Agent Registry](https://testnet-agent-registry.concordium.com/). Leave the optional Metadata URL empty during this initial registration.
3. Link the minted badge token in AgentVTU. The server checks that the badge is active on testnet and belongs to the verified owner.
4. Open **Anchor Agent Card**. AgentVTU asks the official Registry MCP `build_agent_card` tool for the final card and hash, then verifies them against the bytes served by the card URL.
5. Review and sign the separate `CIS-8004.setAgentURI` transaction in Concordium Wallet. AgentVTU waits for finality and Registry hash/owner confirmation before allowing activation.

The wallet step never submits `CIS-8004.register`, transfers ownership, or pays a recipient. The owner pays the testnet transaction fee. No registration or update is submitted without an explicit user action in Concordium Wallet.

This flow follows Concordium's [developer resources](https://www.concordium.com/build/developer), [AI agent technology overview](https://www.concordium.com/build/ai-agent-technology), [CIS-8004 specification](https://docs.concordium.com/en/mainnet/technical-reference/agent-registry/cis-8004.html), [Agent Card format](https://docs.concordium.com/en/mainnet/technical-reference/agent-registry/agent-card.html), and [Concordium badge extension](https://docs.concordium.com/en/mainnet/technical-reference/agent-registry/concordium-badge.html). The implementation uses the official [Concordium Agent Registry MCP](https://agent-registry-mcp.concordium.com/mcp); the card's canonical JSON bytes, not a locally reformatted object, are served so the anchored SHA-256 matches.

## Agent Registry MCP server

The public MCP endpoint is `https://concordiumagentvtu.vercel.app/api/mcp`. It uses the official Concordium testnet Registry and exposes two read-only tools:

- `verify_agent_badge` checks one CIS-2 agent badge.
- `verify_account_agents` checks all agent badges associated with an owner account.

The MCP endpoint does not connect to a wallet or sign, submit, or modify transactions. MCP clients that support Streamable HTTP can connect to the endpoint directly. The separate onboarding card anchor page uses the official Registry builder and requests wallet approval only for the explicit `CIS-8004.setAgentURI` operation.

## Concordium Wallet

Use **Connect Concordium Wallet** to authorize the Concordium Wallet for Web browser extension and select an account. AgentVTU uses Concordium's documented injected browser-wallet API and account-change events; it does not use WalletConnect. Install the wallet using the [official setup guide](https://docs.concordium.com/en/mainnet/docs/browser-wallet/setup-browser-wallet.html).

This authorizes account access in the browser only. The agent onboarding flow separately requests a Concordium ID presentation and verifies the returned proof server-side. Wallet connection by itself does not prove a Concordium ID attribute.

## Agentic Chat and OpenRouter

The **Agentic Chat** page is available at `/Chat` and in the platform menu. Chat sign-in requires a Concordium Testnet wallet to sign a short-lived, origin-bound challenge. The server issues an HttpOnly session cookie; wallet connection alone does not authenticate Chat.

Configure these server-side environment variables in Vercel:

- `OPENROUTER_API_KEY` — required; keep the key on the server and never expose it through a `VITE_` variable.
- `OPENROUTER_MODEL` — optional preferred model ID. Chat only offers models that OpenRouter reports as supporting tools; the UI also offers automatic and free-model selection.
- `DATABASE_URL` — use the existing PostgreSQL database for persistent wallet sessions, challenges, and request limits. The in-memory store is intended for local tests, not reliable serverless authentication.

Before sending a message, the user must opt in to sharing chat messages and relevant tool results with OpenRouter. Available tools read the signed-in owner's identity status, agents, Testnet balance, and recent order statuses, or verify a public badge. Commerce requests can only prepare a checkout draft after identity, ownership, active badge, capability, spending limit, and Registry card checks. A draft does not create an order or move funds; the owner must review the details in the existing checkout and approve the Concordium Wallet prompt.

The Chat integration does not provide agent creation, swaps, transfers, sponsored transactions, gift-card quotations, or autonomous payment/fulfillment. Local `npm run dev` starts Vite's frontend only; the `/api` endpoints require the project's serverless runtime.

## Payments and remaining integrations

The Recharge checkout has a Concordium Testnet x402 payment path and a VTpass sandbox fulfillment adapter. Agentic Chat does not invoke that flow automatically; it only hands a draft to Recharge for the owner to review and submit. Token swaps, sponsored transactions, and autonomous agent-to-agent settlement are not connected.

The workspace also includes a dashboard, service catalog, recharge forms, and profile/verification surfaces. No purchase is made from the Chat page itself.

## Checks

```sh
npm test
npm run build
```

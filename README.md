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

## AgentVTU MCP and Skill

The remote Streamable HTTP MCP server is `https://concordiumagentvtu.vercel.app/mcp`. It exposes public Testnet Registry verification and service catalog tools, plus OAuth-protected tools for a connected owner's Concordium ID status, agents, live CCD balance, recent orders, verified activity, service checkout, and agent-to-agent CCD transfers.

Private tools use OAuth authorization code with PKCE and dynamic client registration. Users sign in through the Concordium Wallet consent page and grant `vtu:read`, `vtu:checkout`, and/or `vtu:transfer`. Production OAuth tokens and activity require the existing PostgreSQL `DATABASE_URL`.

Checkout tools prepare real VTpass Sandbox orders and x402 quotes, then wait for a user-signed Concordium transaction. AgentVTU verifies the on-chain sender, destination, amount, and order before requesting VTpass fulfillment. A2A CCD transfer tools return a wallet draft; a separate tool verifies the submitted transaction and records an Explorer link in persistent activity. The server never signs or sends a user's wallet transaction. Bookings and Gift Cards are unavailable.

The portable Agent Skill package is [`skills/agentvtu/SKILL.md`](skills/agentvtu/SKILL.md). Client setup instructions are in [`docs/AGENTVTU_MCP.md`](docs/AGENTVTU_MCP.md). Supported clients include ChatGPT custom MCP connections, Claude remote MCP connectors, Hermes Agent, and compatible OAuth-enabled remote MCP clients.

## Concordium Wallet

Use **Connect Concordium Wallet** to authorize the Concordium Wallet for Web browser extension and select an account. AgentVTU uses Concordium's documented injected browser-wallet API and account-change events; it does not use WalletConnect. Install the wallet using the [official setup guide](https://docs.concordium.com/en/mainnet/docs/browser-wallet/setup-browser-wallet.html).

This authorizes account access in the browser only. The agent onboarding flow separately requests a Concordium ID presentation and verifies the returned proof server-side. Wallet connection by itself does not prove a Concordium ID attribute.

## Chat and OpenAI

The **Chat** page is available at `/Chat` and is the default landing page. Chat sign-in requires a Concordium Testnet wallet to sign a short-lived, origin-bound challenge. The server issues an HttpOnly session cookie; wallet connection alone does not authenticate Chat.

Configure these server-side environment variables locally or in Vercel:

- `OPENAI_API_KEY` — required; keep the key on the server and never expose it through a `VITE_` variable.
- `OPENAI_CHAT_MODEL` — optional; defaults to `gpt-4o-mini` when available.
- `OPENAI_CHAT_MODELS` — optional comma-separated allowlist of enabled chat models.
- `DATABASE_URL` — use the existing PostgreSQL database for persistent wallet sessions, challenges, request limits, and account-scoped Chat history. The in-memory store is intended for local tests, not reliable serverless persistence.

The server reads OpenAI's model catalog, offers supported GPT chat models in the composer, and defaults to GPT-4o mini when available. Chat messages and relevant tool results are processed by OpenAI. Saved conversations are stored in PostgreSQL and scoped to the signed-in Concordium wallet account. Available tools read the signed-in owner's identity status, agents, live Testnet CCD balance, and recent order statuses, or verify a public badge.

Chat responses can include live CCD balance and recent order widgets. Commerce requests prepare a draft only after identity, ownership, active badge, capability, spending-limit, and Registry-card checks. Checkout and CCD transfer drafts appear in the conversation for review; payment still waits for the owner to approve the exact Concordium Wallet transaction. The in-chat checkout widget first obtains a live CCD quote, then waits for approval before server settlement and VTpass sandbox fulfillment. CCD transfers can target a Concordium account or a verified active Agent Registry badge; a badge transfer is sent to the badge owner's account, not the badge contract. The assistant never submits a transfer or purchase based on model output alone.

Local `npm run dev` starts Vite with the project's `/api` handlers. Chat model access needs `OPENAI_API_KEY`; persistent wallet sessions, request limits, and chat history need `DATABASE_URL`.

## Payments and remaining integrations

The Services checkout has a Concordium Testnet x402 payment path and a VTpass sandbox fulfillment adapter, also available from the in-chat review widget. CCD transfers and x402 purchases require an explicit wallet approval. Token swaps, sponsored transactions, and autonomous payments are not connected.

The workspace also includes a service catalog, purchase forms, and profile/verification surfaces.

## Checks

```sh
npm test
npm run build
```

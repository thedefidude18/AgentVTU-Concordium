# AgentVTU — Concordium Agent Platform

AgentVTU is a Concordium-first prototype for accountable agents. The current live integration is a read-only verifier for Concordium testnet Agent Registry badges.

## Run locally

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. No wallet connection or server credentials are needed for the badge verifier.

## Concordium Agent Registry

On the Agent Registry page, enter either a Base58 CIS-2 badge token address or a Concordium owner account. The server calls only the official Concordium registry, requests testnet, and verifies a badge's resolved network, active on-chain status, badge shape, Agent Card hash, and owner/chain/contract checks. Account lookups check every agent badge held by that account and explicitly report when no agents are registered.

The last queried address is saved in this browser's local storage. The registry check is read-only and does not prove that the current user controls the Concordium owner account.

## Agent Registry MCP server

The public MCP endpoint is `https://concordiumagentvtu.vercel.app/api/mcp`. It uses the official Concordium testnet Registry and exposes two read-only tools:

- `verify_agent_badge` checks one CIS-2 agent badge.
- `verify_account_agents` checks all agent badges associated with an owner account.

The server does not connect to a wallet or sign, submit, or modify transactions. MCP clients that support Streamable HTTP can connect to the endpoint directly.

## Concordium Wallet

Use **Connect Concordium Wallet** to authorize the Concordium Wallet for Web browser extension and select an account. AgentVTU uses Concordium's documented injected browser-wallet API and account-change events; it does not use WalletConnect. Install the wallet using the [official setup guide](https://docs.concordium.com/en/mainnet/docs/browser-wallet/setup-browser-wallet.html).

This authorizes account access in the browser only. It does not yet create a server-side signed-in session or prove a Concordium ID attribute. No transaction or payment is requested.

## Integrations being built

Concordium ID / Verify & Access, CCD payments, sponsored transactions, agent checkout, and service fulfillment are not connected yet. Their interface surfaces are intentionally disabled; wallet connection only reads the account authorized by the browser wallet and never requests a transaction.

The workspace includes a dashboard, service catalog, recharge forms, and profile/verification surfaces. Service details can be entered for preview, but checkout is disabled until a Concordium testnet payment and fulfillment flow is implemented. No service request or payment is submitted by these forms.

## Checks

```sh
npm test
npm run build
```

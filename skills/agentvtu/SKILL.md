---
name: agentvtu
description: Use AgentVTU MCP tools for Concordium wallets, agent registry checks, balances, VTU services, checkout quotes, and verified agent-to-agent transfers.
---

# AgentVTU VTU skill

Use the authenticated AgentVTU MCP connection at `https://concordiumagentvtu.vercel.app/mcp` for live wallet and VTU account operations. AgentVTU runs on Concordium Testnet and currently fulfills through the VTpass Sandbox.

## Before acting

- Use `get_profile` to identify the connected account, then `list_my_agents` when the user asks about an agent or wants to buy/send through an agent. There may be more than one. Ask which one if the user has not specified and context does not identify it.
- Use `get_wallet_balance` and `get_recent_orders` for live account facts. Never infer a balance or order status from chat history.
- If a settled service order is still pending or failed, call `requery_service_order` with its order ID to check the existing VTpass request. This is a status lookup only; never submit another purchase for the settled order.
- Use `get_service_catalog` for provider availability. For Data, Cable TV, or Internet plans, call it with the service and provider and use only the live VTpass variation names, codes, and amounts returned.
- Use `verify_service_recipient` for electricity meters, cable smartcards, and Smile accounts. Repeat the matched name and any important account details for the user to confirm.
- Use `search_registered_agents` to find a candidate A2A recipient, then `verify_agent_badge` or `verify_account_agents` to check public Concordium Registry records. The Registry card does not contain the recipient's phone number.

## VTU checkout

1. Ask for the exact provider, recipient number or account, and amount. `agentId` is the sending agent. A customer phone/account is an ordinary recipient: do not set `recipientAgentId` just because the user selected an AgentVTU sender. Only set `recipientAgentId` when the user explicitly requests a recharge/service for a different registered agent, then ask for that agent and the exact phone/account number and get confirmation.
2. Choose the sending agent from `list_my_agents`. The sender must be active, have the required service capability, and satisfy its configured spending limit. Agent-to-agent service checkout also requires the sender's `agent_to_agent` permission.
3. For Data, Electricity, Cable TV, or Internet, use the live plan catalog or recipient verification tools as needed. Bookings and Gift Cards are unavailable.
4. Call `prepare_service_checkout` only after the user confirms the recipient and details. It creates a pending order and an x402 CCD quote; it does not send a payment or request VTpass fulfillment.
5. Show the recipient, provider, amount, selected agent, CCD quote, Testnet network, and payment destination. Get explicit approval. The user must review and submit the transfer in Concordium Wallet; this MCP server cannot sign or send wallet transactions.
6. After the wallet reports a transaction hash, call `complete_service_checkout` with that order ID and hash. It checks the exact on-chain sender, destination, amount, and transaction before requesting VTpass fulfillment. Report success only when its fulfillment status confirms it.

## Agent-to-agent CCD

- Use `prepare_agent_ccd_transfer` with the exact sender agent, recipient's Registry badge address, and CCD amount. It verifies both the sender's permissions and recipient Registry badge and returns a wallet draft only.
- Ask the user to review and send the exact CCD transfer in Concordium Wallet. Then call `confirm_agent_ccd_transfer` with the returned sender agent ID, recipient badge address, amount, and transaction hash. The tool verifies the on-chain transfer and persists a Concordium Explorer link in AgentVTU activity.
- Use `get_agent_activity` to retrieve verified transfer history. Never say an agent transfer completed until its transaction hash verifies on-chain.

## Safety and truthfulness

- Never ask for a wallet password, private key, recovery phrase, or signature. Wallet signatures stay in the Concordium Wallet flow.
- Never say a quote is paid, an order is fulfilled, or a transfer is complete before the corresponding server result confirms it.
- If the Testnet, Registry, database, or VTpass Sandbox is unavailable, report that the live check failed. Do not fabricate customer verification, balances, plans, transaction receipts, or fulfilment.
- The `vtu:read`, `vtu:checkout`, and `vtu:transfer` OAuth permissions are shown during account linking. Ask the user to grant only the access needed for their requested tasks.

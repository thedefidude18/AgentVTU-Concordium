# AgentVTU MCP

AgentVTU exposes a hosted Streamable HTTP MCP server at:

```text
https://concordiumagentvtu.vercel.app/mcp
```

User-specific tools use OAuth 2.1 authorization code with PKCE. Link an account with Concordium Wallet; access tokens are audience-bound to AgentVTU, stored hashed in PostgreSQL, expire after one hour, and rotate through refresh tokens. OAuth clients register dynamically. AgentVTU does not accept a wallet secret or sign transactions.

## Connect a client

### ChatGPT

1. In ChatGPT, open **Plugins** and choose **Add custom MCP server**.
2. Enter `https://concordiumagentvtu.vercel.app/mcp` as the server URL.
3. Choose OAuth authentication and dynamic client registration when asked how ChatGPT should identify itself.
4. Connect and sign in with Concordium Wallet on Testnet. Review the requested scopes before granting access.
5. Install the connection and enable it in a conversation.

Custom MCP connection availability depends on the ChatGPT plan and workspace permissions. See [OpenAI's custom MCP setup](https://developers.openai.com/api/docs/guides/custom-mcp-server) and [OAuth requirements](https://developers.openai.com/plugins/build/auth).

### Claude

1. Open **Customize → Connectors → Add → Custom connector**.
2. Enter `https://concordiumagentvtu.vercel.app/mcp`.
3. Select OAuth, then choose **Automatic registration (DCR)** for the OAuth client mode.
4. Complete the Concordium Wallet Testnet sign-in and review the permissions.
5. Enable the connector in a chat.

For team-managed connectors, an organization owner may need to add the connector first. See [Claude remote MCP setup](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

### Hermes Agent

Run:

```sh
hermes mcp add agentvtu --url https://concordiumagentvtu.vercel.app/mcp --auth oauth
```

Complete browser OAuth with Concordium Wallet, then choose which AgentVTU tools Hermes may use. If you added the server from a running session, start a new session or run `/reload mcp`. See [Hermes MCP setup](https://hermesagent.com/docs/user-guide/features/mcp).

### Other MCP clients

Configure a remote Streamable HTTP server using the endpoint above. Clients must support OAuth 2.1 authorization code with PKCE, dynamic client registration, refresh tokens, and the `resource` parameter. The OAuth authorization server is the same origin and publishes standard protected-resource and authorization-server metadata.

## Tool groups and permissions

| Scope | Tools | What they access |
| --- | --- | --- |
| `vtu:read` | `get_profile`, `get_identity_status`, `list_my_agents`, `get_wallet_balance`, `get_recent_orders`, `get_agent_activity` | The signed-in Concordium account, real AgentVTU agent records, live Testnet balance, and persisted order/activity history. |
| `vtu:checkout` | `verify_service_recipient`, `prepare_service_checkout`, `complete_service_checkout`, `requery_service_order` | VTpass recipient verification, live service-plan catalog checks, unpaid x402 quotes, fulfillment after payment, and safe status requery of an existing VTpass request. |
| `vtu:transfer` | `prepare_agent_ccd_transfer`, `confirm_agent_ccd_transfer` | Verified A2A CCD transfer drafts and persistent confirmation of the exact wallet transaction. |
| Public | `get_service_catalog`, `search_registered_agents`, `verify_agent_badge`, `verify_account_agents` | Service/provider availability, live plan catalog, AgentVTU's public agent directory, and public Concordium Testnet Registry data. |

## Real service availability

Current VTpass Sandbox services are Airtime and Data for MTN, Airtel, Glo, and 9mobile; Electricity for AEDC, Eko Electric, Ikeja Electric, and IBEDC; Cable TV for DStv, GOtv, and StarTimes; and Internet for Smile and Spectranet. Dynamic plans and recipient checks come from VTpass when configured. Bookings and Gift Cards are unavailable.

## Payment and A2A behavior

- `prepare_service_checkout` checks the owner, active sending agent, agent permissions, current VTpass product details, then creates an unpaid order and CCD x402 quote. It never sends payment or requests a VTpass purchase.
- `requery_service_order` checks the existing VTpass request ID for an already-settled order. It never calls the purchase endpoint or submits another vend.
- `agentId` identifies the sending agent. A phone number or service account is normally the customer recipient; leave `recipientAgentId` empty for ordinary purchases. Use `recipientAgentId` only when the user explicitly requests service for a different registered agent and confirms the exact phone/account number. Only those A2A service purchases require the sender's `agent_to_agent` permission.
- Show the exact checkout details and get the user's approval. The user signs and submits the CCD transfer using Concordium Wallet. The assistant then passes the transaction hash to `complete_service_checkout`; AgentVTU checks the sender, treasury destination, amount, and order on-chain before requesting VTpass fulfillment.
- `prepare_agent_ccd_transfer` validates the sender agent and the recipient's active Registry badge, then returns a draft. The user submits it in Concordium Wallet. `confirm_agent_ccd_transfer` rechecks the provided sender, recipient badge, and amount against the on-chain transfer, then records its hash and Concordium Explorer URL in persistent activity.
- For A2A recharge, the user selects the recipient agent and provides the exact mobile/account number. The number is not available in the Agent Registry and must be repeated and confirmed before checkout.
- Never call a checkout-completion or transfer-confirmation tool before the wallet transaction exists. A quote, draft, or submitted transaction is not proof of successful service fulfillment.

## Portable Agent Skill

The compatible Agent Skill package is in [`skills/agentvtu/SKILL.md`](../skills/agentvtu/SKILL.md). It tells an assistant how to discover services, choose agents, require the user to confirm exact recipient details, handle x402 quotes, and report only verified payment/fulfillment outcomes. Install that skill in addition to connecting the MCP server when the client supports Agent Skills.

The implementation uses PostgreSQL (`DATABASE_URL`) in production. Without that persistent database, account OAuth, user-scoped tools, and history are unavailable; AgentVTU will not fall back to fake account data.

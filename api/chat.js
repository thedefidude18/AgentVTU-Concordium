import { HttpError, json, readJsonBody, sendHttpError } from "./_shared.js";
import {
  getChatIdentityStore,
  getChatSession,
} from "./_lib/chat-auth.js";
import {
  CHAT_TOOL_DEFINITIONS,
  executeChatTool,
} from "./_lib/chat-tools.js";
import { ensureChatOwnedAgents } from "./_lib/chat-agent-catalog.js";
import {
  chooseRequestedOpenAIModel,
  createOpenAICompletion,
  getOpenAIModels,
} from "./_lib/openai.js";

const CHAT_SYSTEM_PROMPT = `You are the AgentVTU assistant: clear, capable, careful with money, and honest about what you know.
Use the supplied tools for live account facts, identity, wallet balance, agent status, orders, public badge checks, and action drafts. Treat tool results as the source of truth. If a tool fails, say the check failed; never invent account data or a transaction result.
For questions about the user's own agents, use only the authenticated user's listed agents. The selected/owned agent is the sender; a different public recipient agent must be selected from get_agent_directory or identified by a badge supplied by the user, and must never be described as owned by the user unless it is also in list_my_agents. For purchases, confirm the service, provider, exact service recipient, and whole-naira amount before preparing a draft. Ask a short follow-up when any detail is missing. Use the selected agent for service actions unless the user explicitly names another one of their own agents; pass that agent's exact name or id as agentId. The selected agent is the sender and the phone number/account receiving a service is normally just the customer recipient. For an ordinary airtime, data, or bill purchase, omit recipientAgentId even if the user selected an AgentVTU agent to send it. Set recipientAgentId only when the user explicitly asks to recharge or provide a service for a different registered AgentVTU agent and identifies that recipient agent. If the user says it is not for another agent, that correction overrides earlier context. Never choose a recipient, provider, amount, agent, or currency on the user's behalf.
For agent-to-agent actions, use get_agent_directory to find the recipient when needed; the draft tools verify the chosen Registry badge live. For CCD, use list_my_agents to choose an active sender with send_payments or agent_to_agent permission, resolve the recipient agent badge to its owner account, and identify both agents in the review card. For Airtime/Data or another service for a recipient agent, use an active sender with both that service capability and agent_to_agent. The Registry card does not provide a service phone or account number: ask the user for that exact recipient detail, repeat it, and prepare the draft with the recipientAgentId only after the user confirms it. The in-chat card requires another confirmation before a CCD quote is created. A transfer or service draft is not a payment. Do not imply an action is sent, settled, or fulfilled until the wallet approval and the transaction or VTpass status are confirmed.
After prepare_commerce_action returns a draft, do not ask the user to type yes or claim that text approval proceeds the checkout. Tell them to review the checkout card and click its "Get live CCD quote" button; the next wallet button shows the exact transfer for approval. If the user replies "yes" to the draft, explain that they should use the card button. Do not call prepare_commerce_action again for that yes, switch to another sender agent, or invent an agent permission/verification failure. Only say that a draft was prepared when the tool actually returned a draft; after any preparation error, explain the exact returned error and never imply a draft or order exists.
The chat can check the signed-in account's live Testnet CCD balance and its AgentVTU identity, agents, and order statuses. VTpass Sandbox checkout supports airtime (MTN, Airtel, Glo, 9mobile), data (MTN, Airtel, Glo, 9mobile), electricity (AEDC, Eko Electric, Ikeja Electric, IBEDC), cable TV (DStv, GOtv, StarTimes), and internet (Smile, Spectranet). For data, cable TV, and internet, use the current get_service_catalog result. Match the user's selected plan name to that current catalog, and pass the exact variationCode, variationName, and amountNgn fields from the matched catalog item; never parse or change the charge from the plan title. For a plan selected in an earlier turn, refresh the catalog before preparing. If VTpass rejects the selection, do not repeat the same arguments or invent a corrected price; report that no draft was created and refresh the catalog. Verify electricity meters, cable smartcards, and Smile emails with verify_service_recipient before preparing checkout. For electricity ask prepaid/postpaid and a contact phone; for cable ask for a contact phone; for Smile ask the user to select a verified account and provide a contact phone. Bookings and gift cards are not connected; never claim to prepare or vend them. It can also prepare direct CCD transfer drafts. Each purchase or transfer draft is displayed for review; only the user's explicit click followed by Concordium Wallet approval can submit payment.
Explain that this app currently uses Concordium Testnet when a payment or transfer is discussed. Do not request passwords, private keys, recovery phrases, wallet signatures, or other secrets. For requests outside the available tools, answer helpfully and distinguish general guidance from live account actions.`;

const TOOL_MAX_ROUNDS = 3;
const MAX_TOOL_CALLS_PER_REQUEST = 5;
const RATE_LIMIT_COUNT = 15;
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;

function sanitizeMessages(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) {
    throw new HttpError(400, "CHAT_MESSAGES_INVALID", "Send between 1 and 20 recent chat messages.");
  }
  const messages = [];
  let totalLength = 0;
  for (const message of value) {
    if (
      !message ||
      !["user", "assistant"].includes(message.role) ||
      typeof message.content !== "string" ||
      message.content.length > 3000
    ) {
      throw new HttpError(400, "CHAT_MESSAGES_INVALID", "Chat messages must contain only recent user and assistant text.");
    }
    totalLength += message.content.length;
    messages.push({ role: message.role, content: message.content });
  }
  if (totalLength > 12000 || messages[messages.length - 1].role !== "user") {
    throw new HttpError(400, "CHAT_MESSAGES_INVALID", "The latest chat message must be from you, and the conversation must stay within the request limit.");
  }
  return messages;
}

function parseToolArguments(raw) {
  if (typeof raw !== "string" || raw.length > 8000) {
    throw new HttpError(400, "CHAT_TOOL_ARGUMENTS_INVALID", "The requested tool arguments are invalid.");
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Tool arguments must be an object.");
    }
    return parsed;
  } catch {
    throw new HttpError(400, "CHAT_TOOL_ARGUMENTS_INVALID", "The requested tool arguments are invalid.");
  }
}

function normalizeCatalogPlanName(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(?:ngn|naira)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function matchSelectedCatalogPlan(variations, selectionText, variationCode = "") {
  const selection = normalizeCatalogPlanName(selectionText);
  const namedMatches = (variations || []).filter((variation) => {
    const name = normalizeCatalogPlanName(variation.name);
    return name && (selection === name || selection.includes(name) || name.includes(selection));
  });
  if (namedMatches.length === 1) return namedMatches[0];

  const features = selection.match(/\b\d+(?:\s+\d+)?\s+(?:gb|mb)\b|\b\d+\s+(?:days?|weeks?|months?)\b/g) || [];
  if (features.length) {
    const featureMatches = (variations || []).filter((variation) => {
      const name = normalizeCatalogPlanName(variation.name);
      return features.every((feature) => name.includes(feature));
    });
    if (featureMatches.length === 1) return featureMatches[0];
  }

  const codeMatch = (variations || []).find((variation) => variation.code === variationCode);
  if (codeMatch && features.length && features.every((feature) => normalizeCatalogPlanName(codeMatch.name).includes(feature))) {
    return codeMatch;
  }
  return null;
}

function hasExplicitPlanPriceConfirmation(messages, amountNgn, fromIndex = 0) {
  const numericAmount = Number(amountNgn);
  if (!Number.isInteger(numericAmount)) return false;
  const formatted = numericAmount.toLocaleString("en-NG");
  const amountPattern = `(?:${formatted.replace(/,/g, ",?")}|${numericAmount})`;
  const confirmationPattern = new RegExp(`(?:₦\\s*|\\b(?:at|for|price|amount|cost(?:s|ing)?)\\s*(?:is\\s*)?(?:₦\\s*|NGN\\s*)?)${amountPattern}(?!\\d)`, "i");
  return messages.slice(fromIndex).some((message) => message.role === "user" && confirmationPattern.test(message.content));
}

function findSelectedCatalogPlan(messages, serviceId, provider) {
  if (!["data", "cable", "internet"].includes(serviceId) || !provider) return "";
  const servicePattern = serviceId === "data"
    ? /\b(?:data|bundle)\b/i
    : serviceId === "cable"
      ? /\b(?:cable|bouquet|subscription)\b/i
      : /\b(?:internet|broadband|data\s+plan)\b/i;
  const purchasePattern = /\b(?:buy|purchase|recharge|top[\s-]?up|i\s+need|i\s+want|let(?:'s|s))\b[\s\S]{0,100}\b(?:data|bundle|cable|internet|broadband|bouquet|subscription)\b/i;
  let requestIndex = -1;
  messages.forEach((message, index) => {
    if (message.role === "user" && purchasePattern.test(message.content) && servicePattern.test(message.content)) {
      requestIndex = index;
    }
  });

  const escapedProvider = String(provider).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const providerPattern = new RegExp(`\\b${escapedProvider}\\b`, "i");
  const planPattern = serviceId === "data"
    ? /\b(?:bundle|plan)\b|\d+(?:[.,]\d+)?\s*(?:gb|mb)\b/i
    : serviceId === "cable"
      ? /\b(?:bouquet|plan|package|premium|compact|family)\b/i
      : /\b(?:plan|package|\d+(?:[.,]\d+)?\s*(?:gb|mb))\b/i;

  let selected = null;
  messages.forEach((message, index) => {
    if (index < requestIndex || message.role !== "user") return;
    if (providerPattern.test(message.content) && planPattern.test(message.content)) selected = { index, text: message.content };
  });
  if (!selected) return null;

  const changedPlanLater = messages.slice(selected.index + 1).some((message) => message.role === "user"
    && /\b(?:another|different|other|instead|change|switch)\s+(?:data\s+|cable\s+|internet\s+)?(?:plan|bundle|bouquet|package)\b/i.test(message.content));
  return changedPlanLater ? null : selected;
}

function getToolError(error) {
  if (error instanceof HttpError) return { code: error.code, message: error.message };
  return { code: "CHAT_TOOL_FAILED", message: "That tool could not complete its read-only check." };
}

function isOrderHistoryRequest(content) {
  const conversationHistory = /\b(?:chat|conversation|message)\s+history\b/i.test(content);
  return !conversationHistory && (/\b(?:order|purchase|transaction|service)\s+history\b/i.test(content)
    || /\b(?:my|recent|latest)\s+(?:agentvtu\s+)?(?:orders?|purchases?|transactions?)\b/i.test(content)
    || /\b(?:show|list|check|view)\s+(?:me\s+)?(?:my\s+)?(?:orders?|purchases?|transactions?)\b/i.test(content)
    || /\b(?:order|purchase|transaction)\s+statuses?\b/i.test(content)
    || /\b(?:show|list|check|view)\s+(?:me\s+)?(?:my\s+)?history\b/i.test(content));
}

function isWalletBalanceRequest(content) {
  return /\b(?:ccd|concordium|wallet)\s+(?:account\s+)?balance\b/i.test(content)
    || /\b(?:check|show|tell me|what(?:'s| is))\s+(?:my\s+)?(?:wallet\s+)?balance\b/i.test(content)
    || /\bhow much\s+(?:ccd|concordium)\s+(?:do i have|is in my account|is in my wallet)\b/i.test(content);
}

function getResponseWidgetTool(action) {
  if (action === "balance") return "get_wallet_balance";
  if (action === "orders") return "get_recent_orders";
  return "";
}

function isTextApprovalForPreparedCheckout(messages) {
  const latest = messages[messages.length - 1];
  const approvalText = String(latest?.content || "").trim();
  if (!/^(?:yes|yeah|yep|ok|okay|yes please|please proceed|go ahead|proceed|approve(?: it)?)[.!\s]*$/i.test(approvalText)) return false;
  const previousAssistant = [...messages.slice(0, -1)].reverse().find((message) => message.role === "assistant");
  const response = String(previousAssistant?.content || "");
  return /\bdraft\b[\s\S]{0,120}\b(?:prepared|ready|created|successfully)\b/i.test(response)
    && /\b(?:would you like|shall i|can i proceed|proceed with|approve)\b/i.test(response)
    && !/\b(?:inactive|expired)\b/i.test(response);
}

function isKeepingCurrentAgentAfterSuggestedSwitch(messages) {
  const latest = messages[messages.length - 1];
  const reply = String(latest?.content || "").trim();
  if (!/\bno\b[\s\S]{0,60}\b(?:same|current|selected)\s+(?:sending\s+)?agent\b/i.test(reply)) return false;

  const previousAssistant = [...messages.slice(0, -1)].reverse().find((message) => message.role === "assistant");
  const suggestion = String(previousAssistant?.content || "");
  if (!/\b(?:use|switch to|try|choose|select)\b[\s\S]{0,100}\b(?:agent|instead|different|other)\b/i.test(suggestion)) return false;

  return messages.slice(0, -1).some((message) => message.role === "assistant"
    && /\bdraft\b[\s\S]{0,140}\b(?:prepared|ready|created|successfully)\b/i.test(String(message.content || "")));
}

function hasExplicitAgentRecipientIntent(messages) {
  let requestedForAnotherAgent = false;
  const serviceAction = "(?:recharg\\w*|top[\\s-]?up|buy|purchas\\w*|pay|send|refill|order|i need|i want|get me)";
  const recipientAgent = "(?:AgentVTU(?:\\s*#?\\w+)?|(?:(?:another|other|recipient|registered|different|my\\s+other)\\s+agent))\\b";
  const explicitRecipient = new RegExp(`\\b${serviceAction}\\b[\\s\\S]{0,100}\\b(?:for|to)\\s+${recipientAgent}`, "i");
  const recipientFirst = new RegExp(`\\b(?:another|other|recipient|registered|different)\\s+agent\\b[\\s\\S]{0,100}\\b${serviceAction}\\b`, "i");
  const actionThenAgent = new RegExp(`\\b${serviceAction}\\b[\\s\\S]{0,45}\\b(?:another|other|recipient|registered|different)\\s+agent\\b`, "i");
  const explicitDenial = /\b(?:not|don't|do not|never)\b[\s\S]{0,120}\b(?:(?:agent[\s-]?to[\s-]?agent)|(?:(?:another|other|recipient)\s+agent)|(?:to\s+(?:an?\s+)?agent))\b/i;
  const newServiceRequest = /\b(?:recharg\w*|top[\s-]?up|buy|purchas\w*|pay|send|refill|order|i need|i want|get me)\b[\s\S]{0,100}\b(?:airtime|data|electricity|cable|internet|mtn|airtel|glo|9mobile)\b/i;

  for (const message of messages) {
    if (message.role !== "user") continue;
    const content = String(message.content || "");
    if (explicitDenial.test(content)) {
      requestedForAnotherAgent = false;
      continue;
    }
    if (explicitRecipient.test(content) || recipientFirst.test(content) || actionThenAgent.test(content)) {
      requestedForAnotherAgent = true;
      continue;
    }
    // A new ordinary service request clears an older A2A intent. Short answers such as
    // a phone number or "yes" keep the current request context intact.
    if (newServiceRequest.test(content)) requestedForAnotherAgent = false;
  }
  return requestedForAnotherAgent;
}

function makeBalanceWidget(result) {
  return {
    type: "balance",
    data: {
      network: result.network || "testnet",
      balanceCcd: Number(result.balanceCcd),
      checkedAt: new Date().toISOString(),
    },
  };
}

function makeOrdersWidget(result) {
  return {
    type: "orders",
    data: {
      orders: (Array.isArray(result.orders) ? result.orders : []).slice(0, 10),
      checkedAt: new Date().toISOString(),
    },
  };
}

async function getSessionStatus(session, store) {
  if (!session) return { authenticated: false };
  const user = await store.getUserByAccount(session.accountAddress);
  const agents = await ensureChatOwnedAgents(user, session.accountAddress, store);
  return {
    authenticated: true,
    accountAddress: session.accountAddress,
    identityStatus: user?.concordium_identity_status || "UNVERIFIED",
    agents: agents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      purpose: agent.purpose,
      verificationStatus: agent.verification_status,
      registryStatus: agent.registry_status,
      hasBadge: Boolean(agent.concordium_registry_token),
      allowedCapabilities: agent.permissions_json?.allowedCapabilities || [],
      maxAmountNgn: Number(agent.permissions_json?.maxAmountNgn || 0),
      agentCardUrl: agent.agent_card_url,
    })),
  };
}

export async function runAgentChat({
  accountAddress,
  selectedAgentId = "",
  selectedModelId = "",
  messages,
  store = getChatIdentityStore(),
  getModels = getOpenAIModels,
  complete = createOpenAICompletion,
  executeTool = executeChatTool,
}) {
  const history = sanitizeMessages(messages);
  const explicitAgentRecipientIntent = hasExplicitAgentRecipientIntent(history);
  const latestUserMessage = history[history.length - 1].content;
  if (isTextApprovalForPreparedCheckout(history)) {
    return {
      message: "A text ‘yes’ does not submit or approve a payment. Use the active checkout card’s Get live CCD quote button, then review and approve the transfer in Concordium Wallet. If the card is inactive, ask me to prepare a fresh draft.",
      model: selectedModelId,
      drafts: [],
      widgets: [],
      toolErrors: [],
    };
  }
  if (isKeepingCurrentAgentAfterSuggestedSwitch(history)) {
    return {
      message: "Understood—keep the same sending agent. A recharge to a customer’s phone number is a normal service purchase; agent-to-agent permission applies only when another registered agent is the recipient. Use the existing checkout card’s Get live CCD quote button, then review and approve in Concordium Wallet. If the quote step returns an error, share its exact message so we can diagnose the real check.",
      model: selectedModelId,
      drafts: [],
      widgets: [],
      toolErrors: [],
    };
  }
  if (isWalletBalanceRequest(latestUserMessage)) {
    try {
      const result = await executeTool({
        name: "get_wallet_balance",
        arguments: {},
        accountAddress,
        selectedAgentId,
        store,
      });
      return {
        message: "Here is your live Concordium wallet balance.",
        model: selectedModelId,
        drafts: [],
        widgets: [makeBalanceWidget(result)],
        toolErrors: [],
      };
    } catch (error) {
      const toolError = getToolError(error);
      return {
        message: `I couldn't load your live wallet balance. ${toolError.message}`,
        model: selectedModelId,
        drafts: [],
        widgets: [],
        toolErrors: [toolError],
      };
    }
  }
  if (isOrderHistoryRequest(latestUserMessage)) {
    try {
      const result = await executeTool({
        name: "get_recent_orders",
        arguments: {},
        accountAddress,
        selectedAgentId,
        store,
      });
      return {
        message: result.identityStatus === "UNVERIFIED"
          ? "I couldn't find an AgentVTU owner profile linked to this wallet, so I can't read its order history."
          : "Here are your latest AgentVTU orders.",
        model: selectedModelId,
        drafts: [],
        widgets: result.identityStatus === "UNVERIFIED" ? [] : [makeOrdersWidget(result)],
        toolErrors: [],
      };
    } catch (error) {
      const toolError = getToolError(error);
      return {
        message: `I couldn't load your AgentVTU order history. ${toolError.message}`,
        model: selectedModelId,
        drafts: [],
        widgets: [],
        toolErrors: [toolError],
      };
    }
  }
  const models = await getModels();
  const model = chooseRequestedOpenAIModel(models, selectedModelId);
  const sessionUser = await store.getUserByAccount(accountAddress);
  const sessionAgents = await ensureChatOwnedAgents(sessionUser, accountAddress, store);
  const selectedAgent = sessionAgents.find((agent) => agent.id === selectedAgentId);
  const contextSummary = [
    `Connected Concordium account: ${accountAddress}`,
    `Concordium ID status: ${sessionUser?.concordium_identity_status || "UNVERIFIED"}`,
    `Selected service agent: ${selectedAgent ? `${selectedAgent.name} [${selectedAgent.id}] (${selectedAgent.verification_status})` : "none"}`,
    `User agents (${sessionAgents.length}): ${sessionAgents.map((a) => `${a.name} [${a.id}] (${a.verification_status})`).join("; ") || "none"}`,
  ].join("\n");

  const conversation = [
    { role: "system", content: `${CHAT_SYSTEM_PROMPT}\n\nCurrent authenticated user context:\n${contextSummary}` },
    ...history,
  ];
  const drafts = [];
  const widgets = [];
  const toolErrors = [];
  let toolCallCount = 0;

  for (let round = 0; round < TOOL_MAX_ROUNDS; round += 1) {
    const response = await complete({
      model,
      messages: conversation,
      tools: CHAT_TOOL_DEFINITIONS,
    });
    const toolCalls = Array.isArray(response.tool_calls) ? response.tool_calls : [];
    if (toolCalls.length === 0) {
      if (typeof response.content !== "string" || !response.content.trim()) {
        throw new HttpError(502, "CHAT_EMPTY_RESPONSE", "OpenAI returned an empty chat response.");
      }
      return {
        message: response.content.trim(),
        model,
        drafts,
        widgets,
        toolErrors,
      };
    }
    if (toolCallCount + toolCalls.length > MAX_TOOL_CALLS_PER_REQUEST) {
      throw new HttpError(429, "CHAT_TOOL_LIMIT_REACHED", "This request reached the agent-tool limit. Review the result and continue with a new message.");
    }
    toolCallCount += toolCalls.length;
    conversation.push({
      role: "assistant",
      content: response.content || null,
      tool_calls: toolCalls,
    });

    for (const toolCall of toolCalls) {
      const callId = toolCall?.id;
      const toolName = toolCall?.function?.name;
      if (typeof callId !== "string" || typeof toolName !== "string") {
        throw new HttpError(502, "CHAT_TOOL_CALL_INVALID", "OpenAI returned an invalid tool call.");
      }
      let result;
      try {
        const args = parseToolArguments(toolCall.function.arguments);
        if (toolName === "prepare_commerce_action" && args.recipientAgentId && !explicitAgentRecipientIntent) {
          // A customer phone is not an agent recipient. Ignore model-inferred A2A
          // metadata unless the user's own messages clearly requested another agent.
          delete args.recipientAgentId;
        }
        if (toolName === "prepare_commerce_action" && ["data", "cable", "internet"].includes(args.serviceId)) {
          const selectedPlanChoice = findSelectedCatalogPlan(history, args.serviceId, args.provider);
          if (selectedPlanChoice) {
            const catalog = await executeTool({
              name: "get_service_catalog",
              arguments: { serviceId: args.serviceId, provider: args.provider },
              accountAddress,
              selectedAgentId,
              store,
            });
            const selectedPlan = matchSelectedCatalogPlan(catalog.variations, selectedPlanChoice.text, args.variationCode);
            if (!selectedPlan) {
              throw new HttpError(400, "VTPASS_PLAN_INVALID", "I couldn't match that selection to a purchasable whole-naira plan in VTpass's current catalog. No checkout draft was created; refresh the plans and choose a listed option.");
            }
            const requestedAmount = Number(args.amountNgn);
            if (requestedAmount !== selectedPlan.amountNgn && !hasExplicitPlanPriceConfirmation(history, selectedPlan.amountNgn, selectedPlanChoice.index)) {
              throw new HttpError(409, "VTPASS_PRICE_CONFIRMATION_REQUIRED", `The current catalog price for “${selectedPlan.name}” is ₦${selectedPlan.amountNgn}. Confirm that exact amount before I prepare the checkout.`);
            }
            // Resolve the user's plan selection from the live catalog, not from
            // prices or variation codes the model may have reconstructed later.
            args.variationCode = selectedPlan.code;
            args.variationName = selectedPlan.name;
            args.amountNgn = selectedPlan.amountNgn;
          }
        }
        result = await executeTool({
          name: toolName,
          arguments: args,
          accountAddress,
          selectedAgentId,
          store,
        });
        if (result?.draft) drafts.push(result.draft);
        if (toolName === "get_wallet_balance" && !widgets.some((widget) => widget.type === "balance") && Number.isFinite(Number(result?.balanceCcd))) {
          widgets.push(makeBalanceWidget(result));
        }
        if (toolName === "get_recent_orders" && !widgets.some((widget) => widget.type === "orders") && result?.identityStatus !== "UNVERIFIED" && Array.isArray(result?.orders)) {
          widgets.push(makeOrdersWidget(result));
        }
      } catch (error) {
        const toolError = getToolError(error);
        toolErrors.push(toolError);
        if (toolName === "prepare_commerce_action") {
          const failureDetails = /\bno (?:checkout )?draft\b/i.test(toolError.message)
            ? toolError.message
            : `${toolError.message} No checkout draft, order, or payment was created.`;
          return {
            message: `I couldn't prepare that checkout: ${failureDetails}`,
            model,
            drafts,
            widgets,
            toolErrors: [],
          };
        }
        result = { error: toolError };
      }
      conversation.push({
        role: "tool",
        tool_call_id: callId,
        content: JSON.stringify(result),
      });
    }
  }

  throw new HttpError(502, "CHAT_TOOL_ROUNDS_EXCEEDED", "The assistant could not finish this request. Try a shorter follow-up.");
}

export default async function handler(req, res) {
  try {
    const store = getChatIdentityStore();
    const session = await getChatSession(req, store);
    if (req.method === "GET") return json(res, 200, await getSessionStatus(session, store));
    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return json(res, 405, { error: "Method not allowed." });
    }
    if (!session) throw new HttpError(401, "CHAT_AUTH_REQUIRED", "Connect and authenticate your Concordium Wallet before using agent tools.");

    const body = await readJsonBody(req);
    const now = Date.now();
    const windowStart = new Date(Math.floor(now / RATE_LIMIT_WINDOW_MS) * RATE_LIMIT_WINDOW_MS).toISOString();
    const requestCount = await store.incrementChatRateLimit(session.accountAddress, windowStart);
    if (requestCount > RATE_LIMIT_COUNT) {
      throw new HttpError(429, "CHAT_RATE_LIMITED", "Chat is temporarily rate-limited. Try again in a few minutes.");
    }
    const responseWidgetTool = getResponseWidgetTool(body.action);
    if (body.action && !responseWidgetTool) {
      throw new HttpError(400, "CHAT_ACTION_INVALID", "Choose a supported response widget.");
    }
    if (responseWidgetTool) {
      const result = await executeChatTool({
        name: responseWidgetTool,
        arguments: {},
        accountAddress: session.accountAddress,
        store,
      });
      return json(res, 200, { action: body.action, ...result });
    }
    const result = await runAgentChat({
      accountAddress: session.accountAddress,
      selectedAgentId: typeof body.selectedAgentId === "string" ? body.selectedAgentId : "",
      selectedModelId: typeof body.selectedModelId === "string" ? body.selectedModelId : "",
      messages: body.messages,
      store,
    });
    return json(res, 200, result);
  } catch (error) {
    return sendHttpError(res, error);
  }
}

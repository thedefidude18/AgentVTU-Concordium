import crypto from "node:crypto";
import { HttpError, json, queryValue, readJsonBody, sendHttpError } from "./_shared.js";
import { getChatIdentityStore, getChatSession } from "./_lib/chat-auth.js";

const MAX_MESSAGES = 1000;
const MAX_MESSAGE_LENGTH = 12_000;
const MAX_CONVERSATION_LENGTH = 2_000_000;

function normalizeMessages(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MESSAGES) {
      throw new HttpError(400, "CHAT_HISTORY_MESSAGES_INVALID", "A saved chat must contain between 1 and 1,000 messages.");
  }

  let totalLength = 0;
  return value.map((message) => {
    if (
      !message ||
      typeof message.id !== "string" ||
      message.id.length < 1 || message.id.length > 100 ||
      !["user", "assistant"].includes(message.role) ||
      typeof message.text !== "string" ||
      message.text.length > MAX_MESSAGE_LENGTH
    ) {
      throw new HttpError(400, "CHAT_HISTORY_MESSAGE_INVALID", "Saved chat messages must contain valid user or assistant text.");
    }
    totalLength += message.text.length;
    if (totalLength > MAX_CONVERSATION_LENGTH) {
      throw new HttpError(413, "CHAT_HISTORY_TOO_LARGE", "This conversation is too large to save.");
    }

    const toolErrors = Array.isArray(message.toolErrors)
      ? message.toolErrors.slice(0, 10).map((error) => ({
        code: String(error?.code || "CHAT_TOOL_FAILED").slice(0, 80),
        message: String(error?.message || "The requested check failed.").slice(0, 500),
      }))
      : [];

    const widgets = message.role === "assistant" && Array.isArray(message.widgets) ? message.widgets.slice(0, 3).flatMap((widget) => {
      if (widget?.type === "balance") {
        const balanceCcd = Number(widget.data?.balanceCcd);
        if (!Number.isFinite(balanceCcd) || balanceCcd < 0) return [];
        return [{
          type: "balance",
          data: {
            network: "testnet",
            balanceCcd,
            checkedAt: typeof widget.data?.checkedAt === "string" ? widget.data.checkedAt.slice(0, 40) : new Date().toISOString(),
          },
        }];
      }
      if (widget?.type === "orders" && Array.isArray(widget.data?.orders)) {
        return [{
          type: "orders",
          data: {
            orders: widget.data.orders.slice(0, 10).map((order) => ({
              id: String(order?.id || "").slice(0, 100),
              service: String(order?.service || "Service").slice(0, 40),
              provider: String(order?.provider || "").slice(0, 40),
              amountNgn: Number.isFinite(Number(order?.amountNgn)) ? Number(order.amountNgn) : 0,
              paymentStatus: String(order?.paymentStatus || "unknown").slice(0, 50),
              fulfillmentStatus: String(order?.fulfillmentStatus || "unknown").slice(0, 50),
              createdAt: typeof order?.createdAt === "string" ? order.createdAt.slice(0, 40) : "",
            })),
            checkedAt: typeof widget.data?.checkedAt === "string" ? widget.data.checkedAt.slice(0, 40) : new Date().toISOString(),
          },
        }];
      }
      return [];
    }) : [];
    totalLength += JSON.stringify(widgets).length;
    if (totalLength > MAX_CONVERSATION_LENGTH) {
      throw new HttpError(413, "CHAT_HISTORY_TOO_LARGE", "This conversation is too large to save.");
    }

    return {
      id: message.id,
      role: message.role,
      text: message.text,
      toolErrors,
      widgets,
      hadActions: Boolean(message.hadActions || (Array.isArray(message.actionDrafts) && message.actionDrafts.length > 0)),
      createdAt: typeof message.createdAt === "string" ? message.createdAt.slice(0, 40) : new Date().toISOString(),
    };
  });
}

function conversationTitle(title, messages) {
  const firstUserMessage = messages.find((message) => message.role === "user")?.text || "New chat";
  const cleanTitle = String(title || firstUserMessage).replace(/\s+/g, " ").trim().slice(0, 72);
  return cleanTitle || "New chat";
}

function presentConversation(conversation, includeMessages = false) {
  const messages = conversation.messages_json || [];
  return {
    id: conversation.id,
    title: conversation.title,
    createdAt: conversation.created_at,
    updatedAt: conversation.updated_at,
    messageCount: conversation.message_count ?? messages.length,
    ...(includeMessages ? { messages } : {}),
  };
}

export default async function handler(req, res) {
  try {
    const store = getChatIdentityStore();
    const session = await getChatSession(req, store);
    if (!session) throw new HttpError(401, "CHAT_AUTH_REQUIRED", "Sign in to access your saved Chat history.");

    if (req.method === "GET") {
      const id = queryValue(req, "id");
      if (id) {
        const conversation = await store.getChatConversation(String(id), session.accountAddress);
        if (!conversation) throw new HttpError(404, "CHAT_HISTORY_NOT_FOUND", "That saved conversation was not found.");
        return json(res, 200, { conversation: presentConversation(conversation, true) });
      }
      const conversations = await store.listChatConversations(session.accountAddress);
      return json(res, 200, { conversations: conversations.map((conversation) => presentConversation(conversation)) });
    }

    if (req.method === "POST") {
      const body = await readJsonBody(req);
      const id = typeof body.id === "string" && body.id ? body.id : crypto.randomUUID();
      if (id.length > 100) throw new HttpError(400, "CHAT_HISTORY_ID_INVALID", "The conversation id is invalid.");
      const messages = normalizeMessages(body.messages);
      const title = conversationTitle(body.title, messages);
      const conversation = await store.saveChatConversation({
        id,
        accountAddress: session.accountAddress,
        title,
        messages,
      });
      if (!conversation) throw new HttpError(404, "CHAT_HISTORY_NOT_FOUND", "That saved conversation was not found.");
      return json(res, 200, { conversation: presentConversation(conversation) });
    }

    if (req.method === "DELETE") {
      const id = queryValue(req, "id");
      if (typeof id !== "string" || !id) throw new HttpError(400, "CHAT_HISTORY_ID_REQUIRED", "Choose a saved conversation to delete.");
      const deleted = await store.deleteChatConversation(id, session.accountAddress);
      if (!deleted) throw new HttpError(404, "CHAT_HISTORY_NOT_FOUND", "That saved conversation was not found.");
      return json(res, 200, { deleted: true });
    }

    res.setHeader("Allow", "GET, POST, DELETE");
    return json(res, 405, { error: "Method not allowed." });
  } catch (error) {
    return sendHttpError(res, error);
  }
}

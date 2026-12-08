import { defineConfig, loadEnv } from "vite";
import agentCardHandler from "./api/agent-card.js";
import agentExecuteHandler from "./api/agent-execute.js";
import agentsHandler from "./api/agents.js";
import chatAuthHandler from "./api/chat-auth.js";
import chatHandler from "./api/chat.js";
import chatHistoryHandler from "./api/chat-history.js";
import chatModelsHandler from "./api/chat-models.js";
import mcpHandler from "./api/mcp.js";
import concordiumBadgeHandler from "./api/concordium-badge.js";
import identityHandler from "./api/identity.js";
import sponsorHandler from "./api/sponsor.js";
import vtuPurchaseHandler from "./api/vtu-purchase.js";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  for (const [key, value] of Object.entries(env)) {
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }

  return {
    plugins: [{
      name: "concordium-agent-registry-api",
      configureServer(server) {
        const mcpRoutes = new Map([
          ["/.well-known/oauth-protected-resource", "resource-metadata"],
          ["/.well-known/oauth-authorization-server", "authorization-metadata"],
          ["/oauth/register", "register"],
          ["/oauth/authorize", "authorize"],
          ["/oauth/token", "token"],
          ["/oauth/revoke", "revoke"],
        ]);
        server.middlewares.use((req, res, next) => {
          const url = new URL(req.url || "/", "http://localhost");
          const route = mcpRoutes.get(url.pathname);
          if (url.pathname !== "/api/mcp" && url.pathname !== "/mcp" && !route) return next();
          if (route) {
            const query = new URLSearchParams(url.searchParams);
            query.set("route", route);
            req.url = `/api/mcp?${query.toString()}`;
          } else if (url.pathname === "/mcp") {
            req.url = `/api/mcp${url.search}`;
          }
          mcpHandler(req, res).catch(next);
        });
        server.middlewares.use("/api/concordium-badge", (req, res, next) => {
          concordiumBadgeHandler(req, res).catch(next);
        });
        server.middlewares.use("/api/identity", (req, res, next) => {
          identityHandler(req, res).catch(next);
        });
        server.middlewares.use("/api/agents", (req, res, next) => {
          agentsHandler(req, res).catch(next);
        });
        server.middlewares.use("/api/agent-card", (req, res, next) => {
          agentCardHandler(req, res).catch(next);
        });
        server.middlewares.use("/api/agent-execute", (req, res, next) => {
          agentExecuteHandler(req, res).catch(next);
        });
        server.middlewares.use("/api/vtu-purchase", (req, res, next) => {
          vtuPurchaseHandler(req, res).catch(next);
        });
        server.middlewares.use("/api/sponsor", (req, res, next) => {
          sponsorHandler(req, res).catch(next);
        });
        server.middlewares.use("/api/chat-models", (req, res, next) => {
          chatModelsHandler(req, res).catch(next);
        });
        server.middlewares.use("/api/chat-auth", (req, res, next) => {
          chatAuthHandler(req, res).catch(next);
        });
        server.middlewares.use("/api/chat-history", (req, res, next) => {
          chatHistoryHandler(req, res).catch(next);
        });
        server.middlewares.use("/api/chat", (req, res, next) => {
          chatHandler(req, res).catch(next);
        });
      },
    }],
  };
});

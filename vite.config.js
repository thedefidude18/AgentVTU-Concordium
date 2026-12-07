import { defineConfig } from "vite";
import agentCardHandler from "./api/agent-card.js";
import agentExecuteHandler from "./api/agent-execute.js";
import agentsHandler from "./api/agents.js";
import concordiumBadgeHandler from "./api/concordium-badge.js";
import identityHandler from "./api/identity.js";

export default defineConfig({
  plugins: [{
    name: "concordium-agent-registry-api",
    configureServer(server) {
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
    },
  }],
});

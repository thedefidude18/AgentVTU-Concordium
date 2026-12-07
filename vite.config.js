import { defineConfig } from "vite";
import concordiumBadgeHandler from "./api/concordium-badge.js";

export default defineConfig({
  plugins: [{
    name: "concordium-agent-registry-api",
    configureServer(server) {
      server.middlewares.use("/api/concordium-badge", (req, res, next) => {
        concordiumBadgeHandler(req, res).catch(next);
      });
    },
  }],
});

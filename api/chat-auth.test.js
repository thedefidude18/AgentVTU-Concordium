import assert from "node:assert/strict";
import test from "node:test";
import { createInMemoryStore } from "./_lib/identity-store.js";
import {
  createChatAuthService,
  getChatSession,
  getChatSessionCookie,
} from "./_lib/chat-auth.js";

const accountAddress = "4TB1nn7E2xQ5TiuyXYsFKdTpXjHhWsxhphjW5YR2Lzt77AARZS";
const origin = "https://concordiumagentvtu.vercel.app";

test("wallet chat challenges authenticate once and issue an HttpOnly session", async () => {
  const store = createInMemoryStore();
  const messages = [];
  const auth = createChatAuthService({
    store,
    grpcClientFactory: () => ({ getAccountInfo: async () => ({ accountAddress }) }),
    verifySignature: async (message, signature) => {
      messages.push(message);
      return signature.valid === true;
    },
  });
  const challenge = await auth.createChallenge({ accountAddress, origin });
  assert.match(challenge.message, /Network: Concordium Testnet/);
  assert.match(challenge.message, new RegExp(`Account: ${accountAddress}`));

  const session = await auth.verifyChallenge({
    accountAddress,
    nonce: challenge.nonce,
    signature: { valid: true },
    origin,
  });
  assert.equal(messages[0], challenge.message);

  const cookie = getChatSessionCookie(session.token, 60, false);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  const loaded = await getChatSession({ headers: { cookie } }, store);
  assert.equal(loaded.accountAddress, accountAddress);

  await assert.rejects(
    auth.verifyChallenge({ accountAddress, nonce: challenge.nonce, signature: { valid: true }, origin }),
    (error) => error.code === "CHAT_CHALLENGE_EXPIRED",
  );
});

test("invalid wallet signatures do not create authenticated sessions", async () => {
  const store = createInMemoryStore();
  const auth = createChatAuthService({
    store,
    grpcClientFactory: () => ({ getAccountInfo: async () => ({ accountAddress }) }),
    verifySignature: async () => false,
  });
  const challenge = await auth.createChallenge({ accountAddress, origin });

  await assert.rejects(
    auth.verifyChallenge({ accountAddress, nonce: challenge.nonce, signature: { invalid: true }, origin }),
    (error) => error.code === "CHAT_SIGNATURE_INVALID",
  );
});

test("wallet challenges cannot be verified from a different allowed origin", async () => {
  const store = createInMemoryStore();
  const auth = createChatAuthService({
    store,
    grpcClientFactory: () => ({ getAccountInfo: async () => ({ accountAddress }) }),
    verifySignature: async () => true,
  });
  const challenge = await auth.createChallenge({ accountAddress, origin });

  await assert.rejects(
    auth.verifyChallenge({
      accountAddress,
      nonce: challenge.nonce,
      signature: { valid: true },
      origin: "https://another-trusted-origin.example",
    }),
    (error) => error.code === "CHAT_ORIGIN_MISMATCH",
  );
});

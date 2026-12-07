import test from "node:test";
import assert from "node:assert/strict";
import { detectConcordiumWallet } from "./concordium-wallet.js";

function createMockWindow() {
  const listeners = new Map();
  return {
    concordium: undefined,
    addEventListener(name, listener) {
      listeners.set(name, listener);
    },
    removeEventListener(name, listener) {
      if (listeners.get(name) === listener) listeners.delete(name);
    },
    setTimeout,
    clearTimeout,
    dispatch(name) {
      listeners.get(name)?.();
    },
    hasListener(name) {
      return listeners.has(name);
    },
  };
}

test("returns an already-injected Concordium browser wallet", async () => {
  const previousWindow = globalThis.window;
  const wallet = { requestAccounts: async () => [] };
  globalThis.window = { concordium: wallet };
  try {
    assert.equal(await detectConcordiumWallet(), wallet);
  } finally {
    globalThis.window = previousWindow;
  }
});

test("waits for the Concordium wallet initialization event", async () => {
  const previousWindow = globalThis.window;
  const mockWindow = createMockWindow();
  const wallet = { requestAccounts: async () => [] };
  globalThis.window = mockWindow;
  try {
    const detection = detectConcordiumWallet(1000);
    mockWindow.concordium = wallet;
    mockWindow.dispatch("concordium#initialized");
    assert.equal(await detection, wallet);
    assert.equal(mockWindow.hasListener("concordium#initialized"), false);
  } finally {
    globalThis.window = previousWindow;
  }
});

test("reports a missing wallet and removes its initialization listener", async () => {
  const previousWindow = globalThis.window;
  const mockWindow = createMockWindow();
  globalThis.window = mockWindow;
  try {
    await assert.rejects(detectConcordiumWallet(5), /Concordium Wallet was not detected/);
    assert.equal(mockWindow.hasListener("concordium#initialized"), false);
  } finally {
    globalThis.window = previousWindow;
  }
});

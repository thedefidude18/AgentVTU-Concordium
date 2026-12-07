const INITIALIZED_EVENT = "concordium#initialized";

export function detectConcordiumWallet(timeoutMs = 5000) {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Concordium Wallet is only available in a browser."));
  }
  if (window.concordium) return Promise.resolve(window.concordium);

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      window.clearTimeout(timeout);
      window.removeEventListener(INITIALIZED_EVENT, onInitialized);
    };
    const onInitialized = () => {
      if (!window.concordium) return;
      cleanup();
      resolve(window.concordium);
    };
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error("Concordium Wallet was not detected. Install or enable the browser extension, then try again."));
    }, timeoutMs);

    window.addEventListener(INITIALIZED_EVENT, onInitialized);
    if (window.concordium) onInitialized();
  });
}

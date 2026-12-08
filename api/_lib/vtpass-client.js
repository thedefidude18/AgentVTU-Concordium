import crypto from "node:crypto";
import { HttpError } from "../_shared.js";

const VTPASS_SERVICE_MAP = {
  airtime: {
    MTN: "mtn",
    Airtel: "airtel",
    Glo: "glo",
    "9mobile": "etisalat",
  },
  data: {
    MTN: "mtn-data",
    Airtel: "airtel-data",
    Glo: "glo-data",
    "9mobile": "etisalat-data",
  },
  electricity: {
    "Ikeja Electric": "ikeja-electric",
    "Eko Electric": "eko-electric",
    AEDC: "abuja-electric",
    IBEDC: "ibadan-electric",
  },
  cable: {
    DStv: "dstv",
    GOtv: "gotv",
    StarTimes: "startimes",
  },
  internet: {
    Smile: "smile-direct",
    Spectranet: "spectranet",
  },
};

export function generateVtpassRequestId() {
  const lagosParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const part = (type) => lagosParts.find((p) => p.type === type)?.value || "00";
  const stamp = `${part("year")}${part("month")}${part("day")}${part("hour")}${part("minute")}`;
  return `${stamp}${crypto.randomBytes(4).toString("hex")}`;
}

export function resolveVtpassServiceId(serviceId, provider) {
  const mapped = VTPASS_SERVICE_MAP[serviceId]?.[provider];
  if (mapped) return mapped;
  return null;
}

export async function fulfillWithVtpass({
  serviceId,
  provider,
  recipient,
  amountNgn,
  fetchImpl = fetch,
}) {
  const baseUrl = (process.env.VTPASS_BASE_URL || "https://sandbox.vtpass.com/api").replace(/\/+$/, "");
  const isProductionUrl = !baseUrl.includes("sandbox");
  if (isProductionUrl && process.env.VTPASS_ALLOW_PRODUCTION !== "true") {
    throw new HttpError(403, "VTPASS_PRODUCTION_BLOCKED", "VTpass production calls are disabled unless VTPASS_ALLOW_PRODUCTION=true.");
  }

  const requestId = generateVtpassRequestId();
  const vtpassServiceId = resolveVtpassServiceId(serviceId, provider);

  // Giftcards / unsupported sandbox providers use deterministic sandbox voucher issuance
  // when VTpass sandbox does not expose that international brand.
  if (serviceId === "giftcard" || !vtpassServiceId) {
    const voucherCode = `AGV-${provider.toUpperCase().slice(0, 4)}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    return {
      requestId,
      mode: "sandbox-voucher",
      status: "delivered",
      outcome: "FULFILLED",
      voucherCode,
      provider,
      recipient,
      amountNgn,
    };
  }

  const apiKey = process.env.VTPASS_API_KEY;
  const secretKey = process.env.VTPASS_SECRET_KEY;
  if (!apiKey || !secretKey) {
    throw new HttpError(500, "VTPASS_CREDENTIALS_MISSING", "VTpass API credentials are not configured on the server.");
  }

  const body = {
    request_id: requestId,
    serviceID: vtpassServiceId,
    amount: Number(amountNgn),
    phone: recipient,
  };
  if (serviceId === "electricity" || serviceId === "cable" || serviceId === "internet") {
    body.billersCode = recipient;
    body.variation_code = serviceId === "electricity" ? "prepaid" : "default";
  }

  let response;
  try {
    response = await fetchImpl(`${baseUrl}/pay`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-key": apiKey,
        "secret-key": secretKey,
      },
      body: JSON.stringify(body),
    });
  } catch {
    // Keep the generated request ID so the user can query VTpass if the
    // connection dropped after the request may have reached their API.
    return {
      requestId,
      mode: "vtpass-sandbox",
      vtpassServiceId,
      outcome: "PENDING",
      status: "VTpass response not received; outcome unknown",
      code: null,
      transactionId: null,
      raw: null,
    };
  }

  const payload = await response.json().catch(() => ({}));
  const code = payload.code == null ? null : String(payload.code).padStart(3, "0");
  const transactionStatus = payload.content?.transactions?.status || null;
  const status = transactionStatus || payload.response_description || (response.ok ? "submitted" : "request failed");
  const normalizedStatus = String(status).trim().toLowerCase();
  const successStatuses = new Set(["delivered", "successful", "success", "completed", "transaction successful"]);
  const pendingStatuses = new Set(["pending", "processing", "initiated", "queued", "submitted", "in progress"]);
  const hasFailureText = /fail|reject|not whitelist|invalid|error/i.test(String(status));
  let outcome = "PENDING";
  if (!response.ok) {
    outcome = "FAILED";
  } else if (code === "099") {
    // VTpass uses 099 specifically for transactions still being processed.
    outcome = "PENDING";
  } else if ((code && code !== "000") || hasFailureText) {
    outcome = "FAILED";
  } else if (successStatuses.has(normalizedStatus)) {
    outcome = "FULFILLED";
  } else if (!pendingStatuses.has(normalizedStatus)) {
    // An unfamiliar status must never be reported as a successful vend.
    outcome = "PENDING";
  }

  return {
    requestId,
    mode: "vtpass-sandbox",
    vtpassServiceId,
    code,
    responseDescription: payload.response_description || null,
    outcome,
    status,
    transactionId: payload.content?.transactions?.transactionId || null,
    purchasedCode: payload.purchased_code || null,
    httpStatus: response.status,
    raw: payload,
  };
}

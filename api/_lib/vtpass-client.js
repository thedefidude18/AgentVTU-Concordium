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

const variationCache = new Map();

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

function getVtpassBaseUrl() {
  return (process.env.VTPASS_BASE_URL || "https://sandbox.vtpass.com/api").replace(/\/+$/, "");
}

function getVtpassMode() {
  return getVtpassBaseUrl().includes("sandbox") ? "vtpass-sandbox" : "vtpass-production";
}

function assertVtpassEnvironment() {
  const baseUrl = getVtpassBaseUrl();
  if (!baseUrl.includes("sandbox") && process.env.VTPASS_ALLOW_PRODUCTION !== "true") {
    throw new HttpError(403, "VTPASS_PRODUCTION_BLOCKED", "VTpass production calls are disabled unless VTPASS_ALLOW_PRODUCTION=true.");
  }
  return baseUrl;
}

function getVtpassHeaders(method = "GET") {
  const apiKey = process.env.VTPASS_API_KEY;
  const key = method === "GET" ? process.env.VTPASS_PUBLIC_KEY : process.env.VTPASS_SECRET_KEY;
  const keyName = method === "GET" ? "public-key" : "secret-key";
  if (!apiKey || !key) {
    throw new HttpError(500, "VTPASS_CREDENTIALS_MISSING", `VTpass ${method} API credentials are not configured on the server.`);
  }
  return { "Content-Type": "application/json", "api-key": apiKey, [keyName]: key };
}

function getVtpassCode(payload) {
  const value = payload?.code ?? payload?.response_description;
  return value == null ? null : String(value).padStart(3, "0");
}

export async function getVtpassVariations({ serviceId, provider, fetchImpl = fetch }) {
  const baseUrl = assertVtpassEnvironment();
  const vtpassServiceId = resolveVtpassServiceId(serviceId, provider);
  if (!vtpassServiceId || !["data", "cable", "internet"].includes(serviceId)) {
    throw new HttpError(400, "VTPASS_VARIATIONS_UNAVAILABLE", "This provider does not have a VTpass plan catalog.");
  }

  const cacheKey = `${baseUrl}:${vtpassServiceId}`;
  const cached = variationCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  let response;
  try {
    const url = new URL(`${baseUrl}/service-variations`);
    url.searchParams.set("serviceID", vtpassServiceId);
    response = await fetchImpl(url, { headers: getVtpassHeaders("GET") });
  } catch {
    throw new HttpError(502, "VTPASS_CATALOG_UNAVAILABLE", "VTpass plan options could not be loaded. No checkout was created.");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || getVtpassCode(payload) !== "000") {
    throw new HttpError(502, "VTPASS_CATALOG_UNAVAILABLE", payload.response_description || "VTpass did not return a valid plan catalog.");
  }

  const variationRows = (payload.content?.variations || payload.content?.varations || [])
    .map((item) => ({
      code: String(item.variation_code || "").trim(),
      name: String(item.name || "").trim(),
      amountNgn: Number(item.variation_amount),
    }))
    .filter((item) => item.code && item.name && Number.isFinite(item.amountNgn) && item.amountNgn >= 50 && item.amountNgn <= 50000);
  const uniqueVariations = Array.from(new Map(variationRows.map((item) => [item.code, item])).values());
  const variations = uniqueVariations.filter((item) => Number.isInteger(item.amountNgn));
  const fractionalPriceCount = uniqueVariations.length - variations.length;
  if (!variations.length) {
    throw new HttpError(502, "VTPASS_CATALOG_EMPTY", "VTpass has no purchasable whole-naira plans under AgentVTU's current checkout limit.");
  }
  const value = {
    serviceName: payload.content?.ServiceName || provider,
    variations,
    ...(fractionalPriceCount ? { note: `${fractionalPriceCount} VTpass plan(s) with fractional-naira prices are omitted because checkout currently supports whole-naira amounts only.` } : {}),
  };
  variationCache.set(cacheKey, { value, expiresAt: Date.now() + 5 * 60 * 1000 });
  return value;
}

export async function verifyVtpassCustomer({ serviceId, provider, recipient, meterType, fetchImpl = fetch }) {
  const baseUrl = assertVtpassEnvironment();
  const vtpassServiceId = resolveVtpassServiceId(serviceId, provider);
  if (!vtpassServiceId || !recipient) {
    throw new HttpError(400, "VTPASS_CUSTOMER_INVALID", "A supported VTpass provider and recipient are required.");
  }
  const endpoint = serviceId === "internet" && provider === "Smile"
    ? `${baseUrl}/merchant-verify/smile/email`
    : `${baseUrl}/merchant-verify`;
  const body = { serviceID: vtpassServiceId, billersCode: recipient };
  if (serviceId === "electricity") {
    if (!["prepaid", "postpaid"].includes(meterType)) {
      throw new HttpError(400, "METER_TYPE_REQUIRED", "Choose prepaid or postpaid before verifying this meter.");
    }
    body.type = meterType;
  }

  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: getVtpassHeaders("POST"),
      body: JSON.stringify(body),
    });
  } catch {
    throw new HttpError(502, "VTPASS_CUSTOMER_VERIFY_FAILED", "VTpass could not verify this recipient. No checkout was created.");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || getVtpassCode(payload) !== "000") {
    throw new HttpError(422, "VTPASS_CUSTOMER_VERIFY_FAILED", payload.response_description || "VTpass could not verify this recipient.");
  }
  const content = payload.content || {};
  if (content.WrongBillersCode === true || (serviceId === "cable" && content.Status && String(content.Status).toLowerCase() !== "active")) {
    throw new HttpError(422, "VTPASS_CUSTOMER_INACTIVE", "VTpass verified the recipient but reports that the account is not active.");
  }
  if (serviceId === "electricity" && String(content.Can_Vend || "yes").toLowerCase() === "no") {
    throw new HttpError(422, "VTPASS_METER_CANNOT_VEND", "VTpass verified this meter but reports that it cannot vend right now.");
  }
  const rawAccounts = content.AccountList?.Account;
  const accounts = provider === "Smile"
    ? (Array.isArray(rawAccounts) ? rawAccounts : rawAccounts ? [rawAccounts] : []).map((account) => ({
      id: String(account.AccountId || "").trim(),
      name: String(account.FriendlyName || "").trim(),
    })).filter((account) => account.id)
    : [];
  return {
    customerName: content.Customer_Name || content.customerName || content.name || null,
    address: content.Address || null,
    meterType: content.Meter_Type || meterType || null,
    minPurchaseAmount: Number(content.Min_Purchase_Amount || content.Minimum_Amount) || null,
    canVend: content.Can_Vend == null ? null : String(content.Can_Vend).toLowerCase() === "yes",
    accounts,
    raw: payload,
  };
}

export async function prepareVtpassCheckout({
  serviceId, provider, recipient, amountNgn, serviceDetails = {}, fetchImpl = fetch,
}) {
  const vtpassServiceId = resolveVtpassServiceId(serviceId, provider);
  if (!vtpassServiceId) {
    throw new HttpError(400, "VTPASS_PRODUCT_UNSUPPORTED", "This product has no connected VTpass fulfillment route yet. No VTpass request was sent.");
  }
  const details = { ...serviceDetails, vtpassServiceId };
  const cleanRecipient = String(recipient || "").trim();
  const recipientForApi = serviceId === "internet" && provider === "Smile"
    ? cleanRecipient
    : cleanRecipient.replace(/\D/g, "");
  if (serviceId === "internet" && provider === "Smile") {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanRecipient)) {
      throw new HttpError(400, "SMILE_EMAIL_INVALID", "Enter the Smile account email address.");
    }
  } else if (["airtime", "data", "internet"].includes(serviceId)) {
    const digits = cleanRecipient.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 14) {
      throw new HttpError(400, "RECIPIENT_PHONE_INVALID", "Enter a valid recipient phone number.");
    }
  } else if (!/^\d{6,40}$/.test(cleanRecipient.replace(/\s/g, ""))) {
    throw new HttpError(400, "RECIPIENT_ID_INVALID", "Enter a valid meter or smartcard number.");
  }
  if (!Number.isInteger(Number(amountNgn)) || Number(amountNgn) < 50 || Number(amountNgn) > 50000) {
    throw new HttpError(400, "INVALID_AMOUNT", "Amount must be a whole-naira value between ₦50 and ₦50,000.");
  }
  if (["data", "cable", "internet"].includes(serviceId)) {
    const catalog = await getVtpassVariations({ serviceId, provider, fetchImpl });
    const variationByCode = catalog.variations.find((item) => item.code === String(details.variationCode || ""));
    const normalizePlanName = (value) => String(value || "")
      .toLowerCase()
      .replace(/([a-z])(\d)/g, "$1 $2")
      .replace(/(\d)([a-z])/g, "$1 $2")
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\b(?:ngn|naira)\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const requestedPlanName = normalizePlanName(details.variationName);
    const variationByName = requestedPlanName
      ? catalog.variations.find((item) => normalizePlanName(item.name) === requestedPlanName)
      : null;
    const variation = variationByName || variationByCode;
    if (!variation) {
      throw new HttpError(400, "VTPASS_PLAN_INVALID", "That plan is not in VTpass's current purchasable catalog. Refresh the current plans and choose one of those exact options.");
    }
    if (Number(amountNgn) !== variation.amountNgn) {
      throw new HttpError(400, "VTPASS_PLAN_INVALID", `The current VTpass catalog lists “${variation.name}” at ₦${variation.amountNgn}. No checkout draft was created; confirm that exact catalog price before trying again.`);
    }
    details.variationCode = variation.code;
    details.variationName = variation.name;
    details.amountNgn = variation.amountNgn;
  }
  if (["electricity", "cable"].includes(serviceId) || (serviceId === "internet" && provider === "Smile")) {
    const verified = await verifyVtpassCustomer({
      serviceId,
      provider,
      recipient: recipientForApi,
      meterType: details.meterType,
      fetchImpl,
    });
    details.verification = {
      customerName: verified.customerName,
      meterType: verified.meterType,
      minPurchaseAmount: verified.minPurchaseAmount,
      canVend: verified.canVend,
    };
    if (verified.minPurchaseAmount && serviceId === "electricity" && Number(amountNgn) < verified.minPurchaseAmount) {
      throw new HttpError(400, "VTPASS_AMOUNT_BELOW_MINIMUM", `This meter's minimum purchase is ₦${verified.minPurchaseAmount}.`);
    }
    if (serviceId === "internet" && provider === "Smile") {
      const account = verified.accounts.find((item) => item.id === String(details.accountId || ""));
      if (!account) {
        throw new HttpError(400, "VTPASS_SMILE_ACCOUNT_REQUIRED", "Verify the Smile email and select one of its returned accounts before checkout.", {
          accounts: verified.accounts,
          customerName: verified.customerName,
        });
      }
      details.accountId = account.id;
      details.accountName = account.name;
      details.verifiedCustomerName = verified.customerName;
    }
  }
  if (serviceId === "electricity" && !["prepaid", "postpaid"].includes(details.meterType)) {
    throw new HttpError(400, "METER_TYPE_REQUIRED", "Choose prepaid or postpaid before checkout.");
  }
  if (["electricity", "cable", "internet"].includes(serviceId)) {
    const phone = String(details.contactPhone || "").replace(/\D/g, "");
    if (phone.length < 10 || phone.length > 14) {
      throw new HttpError(400, "CONTACT_PHONE_REQUIRED", "Enter a valid contact phone number for this service.");
    }
    details.contactPhone = phone;
  }
  if (serviceId === "cable") details.subscriptionType = "change";
  return details;
}

export async function fulfillWithVtpass({
  serviceId,
  provider,
  recipient,
  amountNgn,
  serviceDetails = {},
  fetchImpl = fetch,
}) {
  const baseUrl = assertVtpassEnvironment();

  const vtpassServiceId = resolveVtpassServiceId(serviceId, provider);
  if (!vtpassServiceId) {
    throw new HttpError(400, "VTPASS_PRODUCT_UNSUPPORTED", "This product has no connected VTpass fulfillment route yet. No VTpass request was sent.");
  }
  const requestId = generateVtpassRequestId();

  const apiKey = process.env.VTPASS_API_KEY;
  const secretKey = process.env.VTPASS_SECRET_KEY;
  if (!apiKey || !secretKey) {
    throw new HttpError(500, "VTPASS_CREDENTIALS_MISSING", "VTpass API credentials are not configured on the server.");
  }

  const phone = serviceDetails.contactPhone || recipient;
  const body = {
    request_id: requestId,
    serviceID: vtpassServiceId,
    amount: Number(amountNgn),
    phone,
  };
  if (serviceId === "data") {
    body.billersCode = recipient;
    body.variation_code = serviceDetails.variationCode;
  } else if (serviceId === "electricity") {
    body.billersCode = recipient;
    body.variation_code = serviceDetails.meterType;
  } else if (serviceId === "cable") {
    body.billersCode = recipient;
    body.variation_code = serviceDetails.variationCode;
    body.subscription_type = serviceDetails.subscriptionType || "change";
  } else if (serviceId === "internet") {
    body.billersCode = provider === "Smile" ? serviceDetails.accountId : recipient;
    body.variation_code = serviceDetails.variationCode;
    if (provider === "Spectranet") body.quantity = 1;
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
      mode: getVtpassMode(),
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
    mode: getVtpassMode(),
    vtpassServiceId,
    code,
    responseDescription: payload.response_description || null,
    outcome,
    status,
    transactionId: payload.content?.transactions?.transactionId || null,
    purchasedCode: payload.purchased_code || payload.token || payload.content?.transactions?.token || null,
    httpStatus: response.status,
    raw: payload,
  };
}

export async function requeryVtpassTransaction({ requestId, fetchImpl = fetch }) {
  const baseUrl = assertVtpassEnvironment();
  const normalizedRequestId = String(requestId || "").trim();
  if (!/^[A-Za-z0-9_-]{10,80}$/.test(normalizedRequestId)) {
    throw new HttpError(400, "VTPASS_REQUEST_ID_INVALID", "A valid VTpass request ID is required to check fulfillment status.");
  }

  let response;
  try {
    response = await fetchImpl(`${baseUrl}/requery`, {
      method: "POST",
      headers: getVtpassHeaders("POST"),
      body: JSON.stringify({ request_id: normalizedRequestId }),
    });
  } catch {
    throw new HttpError(502, "VTPASS_REQUERY_UNAVAILABLE", "VTpass status could not be checked. No new purchase request was sent.");
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new HttpError(502, "VTPASS_REQUERY_FAILED", payload.response_description || "VTpass could not return the transaction status.");
  }

  const code = payload.code == null ? null : String(payload.code).padStart(3, "0");
  const transaction = payload.content?.transactions || {};
  const status = transaction.status || payload.response_description || "Status not yet available";
  const normalizedStatus = String(status).trim().toLowerCase();
  const successStatuses = new Set(["delivered", "successful", "success", "completed", "transaction successful"]);
  const pendingStatuses = new Set(["pending", "processing", "initiated", "queued", "submitted", "in progress"]);
  const failedCodes = new Set(["010", "011", "012", "013", "016", "017", "018", "019", "021", "022", "023", "024", "027", "028", "030", "034", "035", "040", "091"]);
  let outcome = "PENDING";
  if (successStatuses.has(normalizedStatus)) outcome = "FULFILLED";
  else if (failedCodes.has(code) || /fail|reject|reversal|not processed/i.test(String(status))) outcome = "FAILED";
  else if (pendingStatuses.has(normalizedStatus) || code === "000" || code === "001" || code === "099" || code === "089") outcome = "PENDING";

  return {
    requestId: payload.requestId || normalizedRequestId,
    mode: getVtpassMode(),
    code,
    responseDescription: payload.response_description || null,
    outcome,
    status,
    transactionId: transaction.transactionId || null,
    purchasedCode: payload.purchased_code || payload.token || transaction.token || null,
    httpStatus: response.status,
    checkedAt: new Date().toISOString(),
    raw: payload,
  };
}

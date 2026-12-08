import {
  AccountAddress,
  ConcordiumGRPCWebClient,
  Transaction,
  buildAccountSigner,
  buildBasicAccountSigner,
  parseWallet,
} from "@concordium/web-sdk";
import { HttpError, json, readJsonBody, sendHttpError } from "./_shared.js";
import { createAgentVerificationMiddleware } from "./_lib/agent-verification-middleware.js";

const TESTNET_GRPC_URL = "https://grpc.testnet.concordium.com";
const TESTNET_GRPC_PORT = 20000;

export function getSponsorCredentialsFromEnv() {
  if (process.env.CONCORDIUM_SPONSOR_WALLET_JSON) {
    const parsed = parseWallet(JSON.parse(process.env.CONCORDIUM_SPONSOR_WALLET_JSON));
    return {
      sponsorAccount: parsed.accountAddress,
      sponsorSigner: buildAccountSigner(parsed),
    };
  }
  if (process.env.CONCORDIUM_SPONSOR_ACCOUNT && process.env.CONCORDIUM_SPONSOR_PRIVATE_KEY) {
    return {
      sponsorAccount: AccountAddress.fromBase58(process.env.CONCORDIUM_SPONSOR_ACCOUNT.trim()),
      sponsorSigner: buildBasicAccountSigner(process.env.CONCORDIUM_SPONSOR_PRIVATE_KEY.trim()),
    };
  }
  return null;
}

export function createSponsorService({
  enforceAgentVerification = createAgentVerificationMiddleware(),
  getCredentials = getSponsorCredentialsFromEnv,
  grpcClient = new ConcordiumGRPCWebClient(TESTNET_GRPC_URL, TESTNET_GRPC_PORT),
} = {}) {
  return {
    async sponsor({ userId, agentId, sender, transaction }) {
      const creds = getCredentials();
      if (!creds) {
        throw new HttpError(503, "SPONSOR_NOT_CONFIGURED", "Concordium sponsor wallet is not configured on the server.");
      }
      if (!transaction) {
        throw new HttpError(400, "TRANSACTION_REQUIRED", "A serialized Concordium transaction is required.");
      }

      await enforceAgentVerification({
        authenticatedUserId: userId,
        authenticatedOwnerAccount: sender,
        agentId,
        capability: "sponsored_transactions",
        amountNgn: 0,
      });

      const tx = Transaction.fromJSON(transaction);
      const sponsoredTx = await Transaction.sponsor(
        tx,
        creds.sponsorAccount,
        creds.sponsorSigner,
        grpcClient,
      );

      return {
        sponsoredTransaction: Transaction.toJSON(sponsoredTx),
        sponsorAccount: typeof creds.sponsorAccount === "string"
          ? AccountAddress.toBase58(AccountAddress.fromBase58(creds.sponsorAccount))
          : AccountAddress.toBase58(creds.sponsorAccount),
      };
    },
  };
}

export default async function handler(req, res) {
  const service = createSponsorService();
  try {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return json(res, 405, { error: "Method not allowed." });
    }
    const body = await readJsonBody(req);
    const result = await service.sponsor({
      userId: body.userId,
      agentId: body.agentId,
      sender: body.sender,
      transaction: body.transaction,
    });
    return json(res, 200, result);
  } catch (error) {
    return sendHttpError(res, error);
  }
}

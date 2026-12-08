import { json, queryValue, sendHttpError } from "./_shared.js";
import { getVtpassVariations } from "./_lib/vtpass-client.js";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return json(res, 405, { error: "Method not allowed." });
  }
  try {
    const serviceId = queryValue(req, "serviceId");
    const provider = queryValue(req, "provider");
    const catalog = await getVtpassVariations({ serviceId, provider });
    return json(res, 200, { serviceId, provider, ...catalog });
  } catch (error) {
    return sendHttpError(res, error);
  }
}

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function json(res, status, payload, headers = {}) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  res.end(JSON.stringify(payload));
}

export function queryValue(req, key) {
  if (req.query && req.query[key] != null) return req.query[key];
  try {
    return new URL(req.url, "http://localhost").searchParams.get(key);
  } catch {
    return null;
  }
}

export function sendHttpError(res, error) {
  if (error instanceof HttpError) {
    return json(res, error.status, { error: error.message, code: error.code });
  }
  return json(res, 500, {
    error: "The request could not be completed.",
    code: "INTERNAL_ERROR",
  });
}

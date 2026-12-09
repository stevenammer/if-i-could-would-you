// A provider answered with an HTTP error, or never answered (status 0 = timeout or network; may have been billed).
export class ProviderError extends Error {
  constructor(status, message, { sent = true } = {}) { super(message); this.status = status; this.sent = sent; }
}

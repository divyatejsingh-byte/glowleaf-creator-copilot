/** Delivery outcome could not be determined (timeout, 5xx, unparsable reply). The email MAY have been sent. */
export class DeliveryUncertainError extends Error {
  readonly uncertain = true;
}

/** Missing/invalid deployment configuration (surfaced to the client as HTTP 503 with an actionable message). */
export class ConfigError extends Error {}

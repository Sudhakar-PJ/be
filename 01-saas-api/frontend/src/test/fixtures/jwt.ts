let serial = 0;

/** An unsigned JWT with an `exp` claim: the client only reads it for timing. */
export function makeJwt({ expInSeconds = 900 }: { expInSeconds?: number } = {}): string {
  const encode = (value: object) =>
    btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  serial += 1;
  const payload = {
    sub: "user-1",
    jti: `t${serial}`,
    exp: Math.floor(Date.now() / 1000) + expInSeconds,
  };
  return `${encode({ alg: "RS256", typ: "JWT" })}.${encode(payload)}.sig`;
}

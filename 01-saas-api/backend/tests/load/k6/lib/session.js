import exec from "k6/execution";
import { Api } from "./client.js";
import { journeyFailures } from "./metrics.js";
import { assignUser, seed } from "./seed.js";

// Per-VU state (each VU has its own JS runtime). Keyed by scenario because k6 may reuse a VU
// for a later scenario.
const sessions = {};

/**
 * The signed-in client for this VU in the current scenario: logs in on first use (spread
 * over the ramp-up, like users arriving), then keeps the access token fresh via /refresh.
 * Returns null if sign-in failed (counted in journey_failures).
 */
export function session(roles) {
  const key = exec.scenario.name;
  let s = sessions[key];
  if (!s) {
    const { tenant, user } = assignUser(roles);
    const api = new Api({ ipSeed: exec.vu.idInTest, userAgent: `k6-${key}/${exec.vu.idInTest}` });
    api.tenantId = tenant.id;
    api.plan = tenant.plan;
    s = { api, tenant, user, ok: api.login(user.email, seed.password) };
    sessions[key] = s;
  } else if (s.ok) {
    s.ok = s.api.ensureFresh();
  }
  if (!s.ok) {
    journeyFailures.add(1, { reason: "login" });
    delete sessions[key]; // retry from scratch next iteration
    return null;
  }
  return s;
}

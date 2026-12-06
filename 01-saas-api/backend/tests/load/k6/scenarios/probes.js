import { check } from "k6";
import { Api } from "../lib/client.js";

const probe = new Api({ ipSeed: 65000, userAgent: "uptime-monitor/1.0" });
let n = 0;

/** Load balancer / uptime checks and public discovery documents, at a steady trickle. */
export function probes() {
  n++;
  const ready = probe.get("/api/v1/ready", { name: "GET /ready", auth: false, tenant: false, expect: [200, 503] });
  check(ready, { "ready probe is up": (r) => r.status === 200 });
  probe.get("/api/v1/health/live", { name: "GET /health/live", auth: false, tenant: false });
  if (n % 5 === 0) probe.get("/.well-known/jwks.json", { name: "GET /.well-known/jwks.json", auth: false, tenant: false });
  if (n % 30 === 0) probe.get("/openapi.json", { name: "GET /openapi.json", auth: false, tenant: false });
}

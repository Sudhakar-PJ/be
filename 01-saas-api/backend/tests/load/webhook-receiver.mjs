// Tiny webhook sink for load tests: npm run loadtest:receiver
// Point the load test at it with WEBHOOK_URL=http://<host-reachable-by-the-API>:8099/hook
//   RECEIVER_PORT=8099  RECEIVER_FAIL_RATE=0.1 (share answered 500, to exercise retries)
//   RECEIVER_DELAY_MS=0 (slow consumer simulation)
import http from "node:http";

const port = Number(process.env.RECEIVER_PORT || 8099);
const failRate = Number(process.env.RECEIVER_FAIL_RATE || 0);
const delayMs = Number(process.env.RECEIVER_DELAY_MS || 0);
const stats = { received: 0, failedOnPurpose: 0, signed: 0, byEvent: {} };

http
  .createServer((req, res) => {
    if (req.method === "GET" && req.url === "/stats") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(stats));
      return;
    }
    let size = 0;
    req.on("data", (c) => (size += c.length));
    req.on("end", () => {
      stats.received++;
      if (req.headers["x-webhook-signature"]) stats.signed++;
      const event = req.headers["x-webhook-event"] || "unknown";
      stats.byEvent[event] = (stats.byEvent[event] || 0) + 1;
      setTimeout(() => {
        if (Math.random() < failRate) {
          stats.failedOnPurpose++;
          res.writeHead(500).end("simulated failure");
        } else {
          res.writeHead(204).end();
        }
      }, delayMs);
    });
  })
  .listen(port, "0.0.0.0", () => console.log(`webhook receiver on :${port} (fail ${failRate * 100}%, delay ${delayMs}ms). GET /stats`));

setInterval(() => {
  if (stats.received) console.log(`received ${stats.received} (signed ${stats.signed}, failed on purpose ${stats.failedOnPurpose})`, stats.byEvent);
}, 10000).unref();

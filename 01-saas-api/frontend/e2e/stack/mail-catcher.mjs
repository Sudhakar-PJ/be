// A stand-in for the Resend API that keeps every email in memory, so E2E tests can read the
// links in them. The backend's real Resend transport sends here when RESEND_BASE_URL points
// at it. Local only: binds to 127.0.0.1.
//
//   POST   /emails              Resend's send-email call; answers { id }
//   GET    /messages?to=<addr>  messages for an address, newest first
//   DELETE /messages            forget everything
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const port = Number(process.env.MAIL_CATCHER_PORT ?? 4199);
const messages = [];

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return JSON.parse(raw);
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${port}`);
  try {
    if (req.method === "POST" && url.pathname === "/emails") {
      if (!req.headers.authorization?.startsWith("Bearer ")) {
        return send(res, 401, { name: "missing_api_key", message: "Missing API key" });
      }
      const body = await readJson(req);
      const id = randomUUID();
      for (const to of body.to ?? []) {
        messages.unshift({
          id,
          to: String(to).toLowerCase(),
          from: body.from,
          subject: body.subject,
          text: body.text,
          html: body.html,
          template: body.tags?.find((t) => t.name === "template")?.value ?? null,
          receivedAt: new Date().toISOString(),
        });
      }
      return send(res, 200, { id });
    }
    if (req.method === "GET" && url.pathname === "/messages") {
      const to = url.searchParams.get("to")?.toLowerCase();
      return send(res, 200, to ? messages.filter((m) => m.to === to) : messages);
    }
    if (req.method === "DELETE" && url.pathname === "/messages") {
      messages.length = 0;
      return send(res, 204, {});
    }
    if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true });
    send(res, 404, { name: "not_found", message: "Not found" });
  } catch (error) {
    send(res, 400, { name: "bad_request", message: String(error) });
  }
}).listen(port, "127.0.0.1", () => {
  console.log(`mail catcher on http://127.0.0.1:${port}`);
});

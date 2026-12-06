import { readFileSync, readdirSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { buildOpenApiDocument } from "../../src/docs/openapi";

const SRC = path.resolve(__dirname, "../../src");

/** Every Express route, found by reading the router files and their mount points in app.ts. */
function collectRoutes(): string[] {
  const appSource = readFileSync(path.join(SRC, "app.ts"), "utf8");

  // app.use("/api/v1/projects", projectRouter)
  const mounts = new Map<string, string[]>();
  for (const m of appSource.matchAll(/app\.use\(\s*"([^"]+)"\s*,\s*(\w+Router)\s*\)/g)) {
    const [, prefix, router] = m;
    mounts.set(router!, [...(mounts.get(router!) ?? []), prefix!]);
  }

  const routes: string[] = [];
  // app.get("/openapi.json", ...): routes defined directly on the app
  for (const m of appSource.matchAll(/app\.(get|post|put|patch|delete)\(\s*"([^"]+)"/g)) {
    routes.push(`${m[1]!.toUpperCase()} ${m[2]}`);
  }

  const moduleDir = path.join(SRC, "modules");
  for (const mod of readdirSync(moduleDir)) {
    for (const file of readdirSync(path.join(moduleDir, mod))) {
      if (!file.endsWith(".routes.ts")) continue;
      const source = readFileSync(path.join(moduleDir, mod, file), "utf8");
      for (const m of source.matchAll(/(\w+Router)\.(get|post|put|patch|delete)\(\s*"([^"]*)"/g)) {
        const [, router, method, routePath] = m;
        for (const prefix of mounts.get(router!) ?? []) {
          const full = (prefix + (routePath === "/" ? "" : routePath!)).replace(/:(\w+)/g, "{$1}");
          routes.push(`${method!.toUpperCase()} ${full}`);
        }
      }
    }
  }
  return routes;
}

// Unversioned probe aliases (/health/*, /ready) duplicate /api/v1/health/* and /api/v1/ready for
// load balancers; only the versioned paths are documented.
const UNDOCUMENTED_ALIASES = /^GET \/(health(\/|$)|ready$)/;

describe("OpenAPI document", () => {
  const doc = buildOpenApiDocument();
  const documented = new Set(
    Object.entries(doc.paths ?? {}).flatMap(([p, item]) =>
      Object.keys(item as object).map((method) => `${method.toUpperCase()} ${p}`),
    ),
  );

  it("documents every Express route", () => {
    const routes = collectRoutes().filter((r) => !UNDOCUMENTED_ALIASES.test(r));
    expect(routes.length).toBeGreaterThan(60); // sanity check: the route scan found the routers
    const missing = routes.filter((r) => !documented.has(r));
    expect(missing, `Routes missing from src/docs/openapi.ts:\n${missing.join("\n")}`).toEqual([]);
  });

  it("documents no routes that do not exist", () => {
    const routes = new Set(collectRoutes());
    const stale = [...documented].filter((r) => !routes.has(r));
    expect(stale, `Documented routes that no longer exist:\n${stale.join("\n")}`).toEqual([]);
  });

  it("describes validation failures as 422 problem details", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- walking untyped generated JSON
    const signup = (doc.paths?.["/api/v1/auth/signup"] as Record<string, any>).post;
    expect(signup.responses["422"].content["application/problem+json"]).toBeDefined();
    expect(signup.requestBody.content["application/json"].schema).toBeDefined();
  });
});

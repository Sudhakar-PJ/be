import { type Response } from "supertest";
import { documentedResponses } from "../../src/docs/openapi";

/** Routes this test file has checked so far. */
export const checkedRoutes = new Set<string>();

/**
 * Fails unless the response is the documented success for this route: the same status, and
 * a body the OpenAPI document's schema accepts (strict: no undocumented fields).
 * `route` is the document's key, e.g. "GET /tasks/{id}" (no /api/v1).
 */
export function expectDocumented(route: string, res: Response): void {
  const doc = documentedResponses.get(route);
  if (!doc) throw new Error(`No documented route "${route}"`);
  checkedRoutes.add(route);
  if (res.status !== doc.status) {
    throw new Error(
      `${route}: expected ${doc.status}, got ${res.status}: ${JSON.stringify(res.body).slice(0, 500)}`,
    );
  }
  if (!doc.body) return;
  const parsed = doc.body.safeParse(res.body);
  if (!parsed.success) {
    throw new Error(
      `${route}: the body doesn't match the document:\n${parsed.error.issues
        .map((i) => `  ${i.path.join(".")}: ${i.message}`)
        .join("\n")}\n${JSON.stringify(res.body).slice(0, 800)}`,
    );
  }
}

/** Every documented route, to check the contract tests reached them all. */
export function allDocumentedRoutes(): string[] {
  return [...documentedResponses.keys()];
}

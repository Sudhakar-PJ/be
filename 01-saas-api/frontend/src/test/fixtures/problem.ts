import { HttpResponse } from "msw";

import type { components } from "@/lib/api/schema";

type ProblemBody = components["schemas"]["ProblemDetails"];

/** An RFC 9457 error response in the backend's exact wire format. */
export function problem(
  status: number,
  code: string,
  extra: Partial<ProblemBody> & { headers?: Record<string, string> } = {},
) {
  const { headers, ...body } = extra;
  return HttpResponse.json(
    {
      type: "about:blank",
      title: code,
      status,
      code,
      correlationId: "0190c7e0-0000-7000-8000-000000000000",
      instance: "/test",
      ...body,
    } satisfies ProblemBody,
    { status, headers: { "Content-Type": "application/problem+json", ...headers } },
  );
}

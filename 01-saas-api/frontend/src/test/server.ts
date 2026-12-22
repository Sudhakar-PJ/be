import { setupServer } from "msw/node";

import { ssoProvidersHandler } from "./handlers/auth";

// Each test declares the API behaviour it depends on, and an unmocked request fails the test
// (setup.ts). One default: the deployment's SSO providers (none), which the sign-in and
// sign-up pages read on every load. server.use() overrides it; resetHandlers() keeps it.
export const server = setupServer(ssoProvidersHandler());

import { setupServer } from "msw/node";

// No default handlers: each test declares the API behaviour it depends on, and an unmocked
// request fails the test (setup.ts).
export const server = setupServer();

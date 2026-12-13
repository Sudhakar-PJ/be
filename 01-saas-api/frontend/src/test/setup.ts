import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { toast } from "sonner";
import { afterAll, afterEach, beforeAll } from "vitest";

import { installBrowserFakes } from "./browser-fakes";
import { server } from "./server";

installBrowserFakes();

// Whole-app renders (router, session, several requests) can pass 1 s when the suite runs in
// parallel; findBy* waits up to 3 s before failing.
configure({ asyncUtilTimeout: 3000 });

// An unmocked request fails the test instead of silently hitting the network.
beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});
afterEach(() => {
  // Sonner keeps toasts in module state: one test's toasts must not show up in the next.
  toast.dismiss();
  cleanup();
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

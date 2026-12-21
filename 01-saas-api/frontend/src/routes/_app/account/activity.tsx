import { createFileRoute } from "@tanstack/react-router";

import { SecurityLog } from "@/features/account/security-log";

export const Route = createFileRoute("/_app/account/activity")({
  staticData: { title: "Activity" },
  component: SecurityLog,
});

import { createFileRoute, notFound } from "@tanstack/react-router";

import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setThemePreference, useTheme, type ThemePreference } from "@/lib/theme";

import { Controls } from "./-ui/controls";
import { Data } from "./-ui/data";
import { Feedback } from "./-ui/feedback";
import { Foundations } from "./-ui/foundations";
import { Overlays } from "./-ui/overlays";

// Dev-only catalogue of every base component and state (M1). Not reachable in builds.
export const Route = createFileRoute("/dev/ui")({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound();
  },
  component: DevUi,
});

const THEMES: { value: ThemePreference; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

function DevUi() {
  const { preference } = useTheme();
  return (
    <TooltipProvider>
      <main className="mx-auto flex max-w-6xl flex-col px-4 py-8 sm:px-8">
        <header className="flex flex-wrap items-center gap-4 pb-6">
          <div className="flex flex-col gap-1">
            <h1 className="text-lg font-semibold tracking-tight">Docket UI</h1>
            <p className="text-sm text-muted-foreground">
              Every base component and state, in the Ledger direction. Values live in src/index.css.
            </p>
          </div>
          <div role="group" aria-label="Theme" className="ml-auto flex gap-1">
            {THEMES.map((t) => (
              <Button
                key={t.value}
                variant={preference === t.value ? "secondary" : "ghost"}
                aria-pressed={preference === t.value}
                onClick={() => {
                  setThemePreference(t.value);
                }}
              >
                {t.label}
              </Button>
            ))}
          </div>
        </header>
        <Foundations />
        <Controls />
        <Feedback />
        <Overlays />
        <Data />
      </main>
    </TooltipProvider>
  );
}

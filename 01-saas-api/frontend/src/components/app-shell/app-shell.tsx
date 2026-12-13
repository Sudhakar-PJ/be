import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, type ReactNode } from "react";

import { Separator } from "@/components/ui/separator";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { VerifyEmailBanner } from "@/features/auth/verify-email-banner";

import { AppSidebar } from "./app-sidebar";

export function AppShell({ children }: { children: ReactNode }) {
  const title = useRouterState({
    select: (s) => s.matches.findLast((m) => m.staticData.title)?.staticData.title,
  });
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);

  // After client-side navigation, move focus to the new page's heading so screen reader and
  // keyboard users start at the top of the new page, as a full page load would.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [pathname]);

  return (
    <TooltipProvider>
      <SidebarProvider>
        <a
          href="#main"
          className="sr-only z-50 rounded-md bg-background px-3 py-2 text-sm focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:ring-3 focus:ring-ring"
        >
          Skip to content
        </a>
        <AppSidebar />
        {/* min-w-0: a flex item, it would otherwise grow to fit wide content (a long filter
            chip, a table) and push the page sideways. */}
        <SidebarInset className="min-w-0">
          <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
            <SidebarTrigger className="size-8" />
            <Separator
              orientation="vertical"
              className="data-vertical:h-4 data-vertical:self-center"
            />
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="truncate text-sm font-semibold outline-none"
            >
              {title}
            </h1>
          </header>
          <VerifyEmailBanner />
          <div id="main" tabIndex={-1} className="flex-1 p-4 outline-none md:p-6">
            {children}
          </div>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}

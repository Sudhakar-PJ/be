import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, type ReactNode } from "react";

import { Separator } from "@/components/ui/separator";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { VerifyEmailBanner } from "@/features/auth/verify-email-banner";
import { useDocumentTitle } from "@/hooks/use-document-title";

import { AppSidebar } from "./app-sidebar";

export function AppShell({ children }: { children: ReactNode }) {
  const title = useRouterState({
    select: (s) => s.matches.findLast((m) => m.staticData.title)?.staticData.title,
  });
  useDocumentTitle(title);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shownPath = useRef(pathname);

  // After client-side navigation, move focus to the new page's heading so screen reader and
  // keyboard users start at the top of the new page, as a full page load would. Compared with
  // the last path, not a first-render flag: StrictMode runs effects twice on mount.
  useEffect(() => {
    if (shownPath.current === pathname) return;
    shownPath.current = pathname;
    headingRef.current?.focus();
  }, [pathname]);

  return (
    <TooltipProvider>
      <SidebarProvider>
        <a
          href="#page-title"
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
            {/* The skip link lands here: the page's title, then its content. */}
            <h1
              id="page-title"
              ref={headingRef}
              tabIndex={-1}
              className="-mx-1 truncate rounded-sm px-1 text-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset"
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

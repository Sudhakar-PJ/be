import type { ReactNode } from "react";

import { useDocumentTitle } from "@/hooks/use-document-title";

/** The frame of every signed-out page: the wordmark, then one narrow column. */
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-svh flex-col items-center px-4 pt-[12vh] pb-12 sm:px-6">
      <div className="w-full max-w-sm">
        <p className="mb-8 text-base font-semibold tracking-tight">Docket</p>
        {children}
      </div>
    </main>
  );
}

interface AuthPageProps {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  /** Links under the form: "No account? Create one". */
  footer?: ReactNode;
}

/** One signed-out task: a heading, what to do, the form, and where else to go. */
export function AuthPage({ title, description, children, footer }: AuthPageProps) {
  useDocumentTitle(title);
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-lg font-semibold">{title}</h1>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </header>
      {children}
      {footer && <div className="text-sm text-muted-foreground">{footer}</div>}
    </div>
  );
}

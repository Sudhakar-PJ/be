import { useEffect } from "react";

/**
 * Names the browser tab and history entry after the page ("Members · Docket"), so screen
 * readers announce a page change and tabs can be told apart (WCAG 2.4.2).
 */
export function useDocumentTitle(title: string | undefined) {
  useEffect(() => {
    // "Sign in to Docket" already names the product.
    document.title = !title ? "Docket" : title.includes("Docket") ? title : `${title} · Docket`;
  }, [title]);
}

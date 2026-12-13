import { cn } from "@/lib/utils";
import { createLink } from "@tanstack/react-router";
import type { ComponentProps } from "react";

function Anchor({ className, ...props }: ComponentProps<"a">) {
  return (
    <a
      {...props}
      className={cn(
        "font-medium text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none",
        className,
      )}
    />
  );
}

/** An in-app text link in the accent colour. */
export const TextLink = createLink(Anchor);

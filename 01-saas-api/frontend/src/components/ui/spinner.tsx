import { cn } from "cn"
import { Loader2Icon } from "lucide-react"

// Decorative: the text beside it, or its button's name, says what is loading. A status role
// here would announce "Loading" on top of that text, or inside a button's name.
function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  return (
    <Loader2Icon data-slot="spinner" aria-hidden className={cn("size-4 animate-spin", className)} {...props} />
  )
}

export { Spinner }

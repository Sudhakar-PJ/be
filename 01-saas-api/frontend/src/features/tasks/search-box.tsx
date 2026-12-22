import { SearchIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Input } from "@/components/ui/input";

const SEARCH_DEBOUNCE_MS = 300;

/**
 * A search field that waits for a pause in typing (one request per search, not one per
 * keystroke) and follows its value when the URL changes without it.
 */
export function SearchBox({
  value,
  onSearch,
  label,
  placeholder,
  maxLength,
}: {
  value: string;
  onSearch: (q: string) => void;
  label: string;
  placeholder: string;
  maxLength: number;
}) {
  const [text, setText] = useState(value);
  const sent = useRef(value);
  // The latest callback, so a re-render (rows arriving) doesn't restart the pause.
  const onSearchRef = useRef(onSearch);
  useEffect(() => {
    onSearchRef.current = onSearch;
  });
  // The URL changed without us (back button, "Clear all"): show what it says.
  useEffect(() => {
    if (value !== sent.current) {
      sent.current = value;
      setText(value);
    }
  }, [value]);
  // Waits for a pause in typing: one request per search, not one per keystroke.
  useEffect(() => {
    const q = text.trim();
    if (q === sent.current) return;
    const timer = window.setTimeout(() => {
      sent.current = q;
      onSearchRef.current(q);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [text]);

  return (
    <div className="relative min-w-0 flex-1 sm:w-64 sm:flex-none">
      <SearchIcon
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        spellCheck={false}
        value={text}
        maxLength={maxLength}
        onChange={(event) => {
          setText(event.target.value);
        }}
        className="h-8 pl-8"
      />
    </div>
  );
}

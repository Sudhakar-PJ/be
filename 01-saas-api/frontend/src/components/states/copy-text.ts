import { showToast } from "./notify-problem";

/**
 * Copies to the clipboard. The browser can refuse (permission, an insecure page): then a toast
 * says so, rather than the button doing nothing.
 */
export function copyText(text: string, onCopied: () => void) {
  navigator.clipboard.writeText(text).then(onCopied, () => {
    showToast((toast) => toast.error("Couldn't copy. Select the text and copy it yourself."));
  });
}

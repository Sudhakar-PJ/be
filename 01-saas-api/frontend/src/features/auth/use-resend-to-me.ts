import { problemSentence } from "@/components/states/notify-problem";
import { useMe } from "@/features/account/me";

import { useResendVerification } from "./api";

/** Sends a new verification link to the signed-in user's own address. */
export function useResendToMe() {
  const me = useMe();
  const email = me.data?.email;
  const resend = useResendVerification({
    onError: () => {
      // Shown where the button is, not as a toast.
    },
  });
  return {
    email,
    resend,
    send: () => {
      if (email) resend.mutate({ email });
    },
    errorText: resend.isError ? problemSentence(resend.error) : null,
  };
}

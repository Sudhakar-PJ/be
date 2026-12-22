import { CircleAlertIcon } from "lucide-react";
import { useState } from "react";

import { problemSentence } from "@/components/states/notify-problem";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FieldSeparator } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";

import { SSO_PROVIDERS, ssoErrorMessage, useSsoProviders, useStartSso } from "./sso";

interface SsoButtonsProps {
  /** Where to go once signed in (the page's ?returnTo=). */
  returnTo?: string | undefined;
}

/**
 * "Continue with Google / Microsoft" under the password form, one button per provider the
 * API has configured (GET /auth/oidc, prefetched by the public layout). Nothing at all when
 * there is none, while the list loads, or if it couldn't be read. Used on sign-in and
 * sign-up alike, hence "Continue": the first SSO sign-in creates the account.
 */
export function SsoButtons({ returnTo }: SsoButtonsProps) {
  const providers = useSsoProviders();
  const [error, setError] = useState<string | null>(null);
  const start = useStartSso({
    onError: (problem) => {
      setError(
        problem.code === "OIDC_PROVIDER_NOT_CONFIGURED" || problem.code === "RATE_LIMIT_EXCEEDED"
          ? ssoErrorMessage(problem.code)
          : problemSentence(problem),
      );
    },
  });
  if (providers.length === 0) return null;

  return (
    <div className="flex flex-col gap-4">
      <FieldSeparator>or</FieldSeparator>
      {error && (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col gap-2">
        {providers.map((provider) => {
          const pending = start.isPending && start.variables.provider === provider;
          return (
            <Button
              key={provider}
              type="button"
              variant="outline"
              disabled={start.isPending}
              onClick={() => {
                setError(null);
                start.mutate({ provider, returnTo });
              }}
            >
              {pending && <Spinner data-icon="inline-start" />}
              Continue with {SSO_PROVIDERS[provider].label}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

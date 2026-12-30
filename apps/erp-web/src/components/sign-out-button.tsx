"use client";

import { type ComponentProps, useState } from "react";
import { Button } from "@/components/ui/button";
import { apiErrorMessage } from "@/lib/api";
import { signOut } from "@/lib/sign-in";

/** Ends both sessions, here and in TicketYa. If it fails it says so: the session is still open. */
export function SignOutButton(props: ComponentProps<typeof Button>) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    setPending(true);
    setError(null);
    try {
      await signOut();
    } catch (failure) {
      setError(apiErrorMessage(failure));
      setPending(false);
    }
  }

  return (
    <>
      <Button {...props} disabled={pending} onClick={handleClick} />
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          No se cerró tu sesión. {error}
        </p>
      ) : null}
    </>
  );
}

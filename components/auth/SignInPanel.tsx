"use client";

import { useState } from "react";
import { Card, CardHeader, CardTitle } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { signInAnonymous, signOut } from "@/lib/auth/client";
import { useAuth } from "@/hooks/useAuth";

export function SignInPanel() {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  }

  if (user) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Signed in</CardTitle>
        </CardHeader>
        <div className="space-y-3 text-sm">
          <p className="text-ink">
            {user.displayName}
            {user.email && (
              <span className="text-ink-muted"> · {user.email}</span>
            )}
          </p>
          <Badge tone="neutral">{user.provider}</Badge>
          <Button size="sm" variant="ghost" onClick={() => signOut()}>
            Sign out
          </Button>
        </div>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign in</CardTitle>
      </CardHeader>
      <div className="space-y-3">
        <Button
          size="sm"
          disabled={busy}
          onClick={() => run(() => signInAnonymous())}
        >
          Continue as guest
        </Button>
        {error && <p className="text-xs text-danger">{error}</p>}
      </div>
    </Card>
  );
}

"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardHeader, CardTitle } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import {
  fetchRemoteConfig,
  saveRemoteConfig,
  type RemoteConfig,
  DEFAULT_REMOTE_CONFIG,
} from "@/lib/remote-config/client";
import { listAuditLog } from "@/lib/platform/client";
import { WORKER_HTTP_URL } from "@/lib/config";

export default function AdminPage() {
  // Kept in memory only, so it is gone when the page closes.
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [config, setConfig] = useState<RemoteConfig>(DEFAULT_REMOTE_CONFIG);
  const [audit, setAudit] = useState<
    { id: string; at: number; action: string; target: string; actorId: string }[]
  >([]);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void fetchRemoteConfig().then(setConfig);
  }, []);

  async function run(fn: () => Promise<void>) {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    }
  }

  async function saveConfig() {
    await saveRemoteConfig(config, token);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  return (
    <main className="mx-auto max-w-4xl space-y-6 px-6 py-10">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link href="/" className="text-sm text-ink-muted hover:text-accent">
            ← Home
          </Link>
          <h1 className="font-display text-2xl text-ink">Admin console</h1>
        </div>
        <Badge tone={WORKER_HTTP_URL ? "positive" : "neutral"}>
          {WORKER_HTTP_URL ? "Worker connected" : "Offline mode"}
        </Badge>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Administrator</CardTitle>
        </CardHeader>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => setAudit(await listAuditLog(token)));
          }}
        >
          <input
            type="password"
            aria-label="Admin token"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Admin token"
            className="h-9 min-w-[180px] flex-1 rounded-lg border border-border bg-canvas px-2 text-sm"
          />
          <Button size="sm" type="submit" disabled={!token || !WORKER_HTTP_URL}>
            Load audit log
          </Button>
        </form>
        {error && <p className="pt-2 text-xs text-danger">{error}</p>}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Remote Config</CardTitle>
        </CardHeader>
        <div className="space-y-3 text-sm">
          {Object.entries(config.featureFlags).map(([key, val]) => (
            <label key={key} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={val}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    featureFlags: { ...config.featureFlags, [key]: e.target.checked },
                  })
                }
              />
              <span className="font-mono text-xs">{key}</span>
            </label>
          ))}
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={config.hybridFallbackEnabled}
              onChange={(e) =>
                setConfig({ ...config, hybridFallbackEnabled: e.target.checked })
              }
            />
            <span>Hybrid fallback enabled</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={config.appCheckRequired}
              onChange={(e) =>
                setConfig({ ...config, appCheckRequired: e.target.checked })
              }
            />
            <span>App Check required</span>
          </label>
          <Button size="sm" onClick={() => void run(saveConfig)} disabled={!token || !WORKER_HTTP_URL}>
            {saved ? "Saved" : "Save config"}
          </Button>
        </div>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Audit log</CardTitle>
        </CardHeader>
        <ul className="max-h-64 space-y-1 overflow-y-auto font-mono text-xs text-ink-muted">
          {audit.length === 0 && <li>No entries yet</li>}
          {audit.map((e) => (
            <li key={e.id}>
              {new Date(e.at).toISOString()} · {e.action} · {e.target}
            </li>
          ))}
        </ul>
      </Card>
    </main>
  );
}

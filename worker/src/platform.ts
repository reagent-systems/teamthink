/**
 * Platform helpers: token auth, App Check, rate limits, audit events.
 * Lightweight JWT-like tokens (base64url payload + HMAC) — no external deps.
 */

export interface AuthUser {
  id: string;
  email: string | null;
  displayName: string;
  provider: "anonymous" | "magic" | "google" | "github";
  createdAt: number;
}

export interface RoomMember {
  userId: string;
  role: "owner" | "admin" | "member" | "viewer";
  compute: boolean;
  joinedAt: number;
}

export interface RoomStatePayload {
  yjsSnapshot?: string;
  threads?: unknown;
  updatedAt: number;
}

export interface RemoteConfigPayload {
  featureFlags: Record<string, boolean>;
  modelAllowlist: string[] | null;
  defaultSampler: {
    temperature: number;
    topP: number;
    maxTokens: number;
  };
  hybridFallbackEnabled: boolean;
  appCheckRequired: boolean;
}

export interface ApiKeyRecord {
  id: string;
  userId: string;
  label: string;
  prefix: string;
  hash: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface OrgRecord {
  id: string;
  name: string;
  ownerId: string;
  memberIds: string[];
  createdAt: number;
}

export interface AuditEntry {
  id: string;
  at: number;
  actorId: string;
  action: string;
  target: string;
  meta?: Record<string, unknown>;
}

export interface NotificationRecord {
  id: string;
  userId: string;
  kind: string;
  title: string;
  body: string;
  read: boolean;
  createdAt: number;
}

export interface QuotaUsage {
  tokens: number;
  scrapes: number;
  rooms: number;
  periodStart: number;
}

export const DEFAULT_REMOTE_CONFIG: RemoteConfigPayload = {
  featureFlags: {
    webTools: true,
    agentMode: true,
    mcp: true,
    hybridFallback: true,
    orgWorkspaces: true,
    integrations: true,
    mcpExport: true,
    eval: true,
    marketplace: true,
    observability: true,
  },
  modelAllowlist: null,
  defaultSampler: { temperature: 0.7, topP: 0.95, maxTokens: 512 },
  hybridFallbackEnabled: true,
  appCheckRequired: false,
};

export const QUOTA_LIMITS = {
  tokens: 500_000,
  scrapes: 500,
  rooms: 20,
};

const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function b64url(data: string): string {
  return btoa(data).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): string {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  return atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
}

function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function hmac(secret: string, payload: string): Promise<string> {
  const sig = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret),
    new TextEncoder().encode(payload),
  );
  return b64url(String.fromCharCode(...new Uint8Array(sig)));
}

export async function signToken(
  userId: string,
  secret: string,
): Promise<string> {
  const exp = Date.now() + TOKEN_TTL_MS;
  const payload = b64url(JSON.stringify({ sub: userId, exp }));
  const sig = await hmac(secret, payload);
  return `${payload}.${sig}`;
}

export async function verifyToken(
  token: string,
  secret: string,
): Promise<{ userId: string } | null> {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts as [string, string];
  try {
    // crypto.subtle.verify compares in constant time.
    const valid = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(secret),
      Uint8Array.from(fromB64url(sig), (c) => c.charCodeAt(0)),
      new TextEncoder().encode(payload),
    );
    if (!valid) return null;
    const data = JSON.parse(fromB64url(payload)) as { sub?: string; exp?: number };
    if (!data.sub || !data.exp || Date.now() > data.exp) return null;
    return { userId: data.sub };
  } catch {
    return null;
  }
}

export function newId(prefix: string): string {
  const hex = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  return `${prefix}_${hex}`;
}

export async function hashApiKey(raw: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const MIN_SECRET_LENGTH = 32;

/** The token-signing secret, or null when none that is long enough is set. */
export function authSecret(env: { AUTH_SECRET?: string }): string | null {
  const secret = env.AUTH_SECRET ?? "";
  return secret.length >= MIN_SECRET_LENGTH ? secret : null;
}

/** True when the request carries the server's ADMIN_TOKEN. Off until one is set. */
export async function isAdmin(
  req: Request,
  env: { ADMIN_TOKEN?: string },
): Promise<boolean> {
  const expected = env.ADMIN_TOKEN ?? "";
  if (expected.length < MIN_SECRET_LENGTH) return false;
  const given = req.headers.get("x-teamthink-admin") ?? "";
  // Comparing hashes means the time taken says nothing about the token.
  return (await hashApiKey(given)) === (await hashApiKey(expected));
}

export function parseBearer(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m?.[1]?.trim() ?? null;
}

export function parseAppCheck(req: Request): string | null {
  return req.headers.get("x-teamthink-app-check")?.trim() ?? null;
}

/** Dev App Check: any non-empty header passes when appCheckRequired is false. */
export function appCheckOk(
  req: Request,
  config: RemoteConfigPayload,
): boolean {
  if (!config.appCheckRequired) return true;
  const token = parseAppCheck(req);
  return !!token && token.length >= 8;
}

export function corsJson(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
      "Access-Control-Allow-Headers":
        "content-type,authorization,x-teamthink-app-check,x-teamthink-admin,x-api-key",
    },
  });
}

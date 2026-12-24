/**
 * Global platform Durable Object: users, orgs, API keys, audit, notifications,
 * remote config, and per-user quotas.
 */

import {
  DEFAULT_REMOTE_CONFIG,
  QUOTA_LIMITS,
  type ApiKeyRecord,
  type AuditEntry,
  type AuthUser,
  type NotificationRecord,
  type OrgRecord,
  type QuotaUsage,
  type RemoteConfigPayload,
  type RoomMember,
  authSecret,
  hashApiKey,
  isAdmin,
  newId,
  parseBearer,
  signToken,
  verifyToken,
} from "./platform";

export interface PlatformEnv {
  PLATFORM: DurableObjectNamespace;
  AUTH_SECRET?: string;
  ADMIN_TOKEN?: string;
}

const USER_PREFIX = "user:";
const MEMBER_PREFIX = "member:";
const ROOM_STATE_PREFIX = "roomstate:";
const PRESENCE_PREFIX = "presence:";
const APIKEY_PREFIX = "apikey:";
const ORG_PREFIX = "org:";
const AUDIT_PREFIX = "audit:";
const NOTIFY_PREFIX = "notify:";
const QUOTA_PREFIX = "quota:";
const ARTIFACT_PREFIX = "artifact:";
const WEBHOOK_PREFIX = "webhook:";
const CONFIG_KEY = "remoteConfig";

const ROOM_RE = /^[A-Za-z0-9_-]{1,64}$/;

const ADMIN_ACTOR = "admin";

function refuse(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

export interface PlatformAttach {
  kind: "platform";
}

/** One global instance for identity and platform services. */
export class PlatformDO {
  constructor(
    private state: DurableObjectState,
    private env: PlatformEnv,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/auth/anonymous" && request.method === "POST") {
      return this.authAnonymous(request);
    }
    if (
      ["/auth/magic-link", "/auth/oauth", "/auth/sso", "/auth/upgrade"].includes(path) &&
      request.method === "POST"
    ) {
      // These need a check that the email address belongs to the caller: a
      // mailed link, or a code or token verified with the provider. Until that
      // exists they stay off, because an email alone proves nothing.
      return refuse(501, "This sign-in method isn't available. Continue as a guest.");
    }
    if (path === "/auth/me" && request.method === "GET") {
      return this.authMe(request);
    }
    if (path === "/config" && request.method === "GET") {
      return this.getConfig();
    }
    if (path === "/config" && request.method === "PUT") {
      return this.putConfig(request);
    }
    if (path.startsWith("/internal/presence/") && request.method === "PUT") {
      return this.putPresence(path.split("/")[3] ?? "", request);
    }
    if (path.startsWith("/rooms/")) {
      const [, , roomId = "", resource] = path.split("/");
      if (!ROOM_RE.test(roomId)) return refuse(400, "invalid room");
      if (resource === "state") {
        if (request.method === "GET") return this.getRoomState(roomId, request);
        if (request.method === "PUT") return this.putRoomState(roomId, request);
      }
      if (resource === "presence" && request.method === "GET") {
        return this.getPresence(roomId, request);
      }
      if (resource === "members") {
        if (request.method === "GET") return this.listMembers(roomId, request);
        if (request.method === "POST") return this.joinRoom(roomId, request);
      }
    }
    if (path === "/api-keys" && request.method === "GET") {
      return this.listApiKeys(request);
    }
    if (path === "/api-keys" && request.method === "POST") {
      return this.createApiKey(request);
    }
    if (path.startsWith("/api-keys/") && request.method === "DELETE") {
      return this.deleteApiKey(path.split("/")[2] ?? "", request);
    }
    if (path === "/orgs" && request.method === "POST") {
      return this.createOrg(request);
    }
    if (path.startsWith("/orgs/") && request.method === "GET") {
      return this.getOrg(path.split("/")[2] ?? "", request);
    }
    if (path === "/audit" && request.method === "GET") {
      return this.listAudit(request);
    }
    if (path === "/notifications" && request.method === "GET") {
      return this.listNotifications(request);
    }
    if (path === "/notifications/read" && request.method === "POST") {
      return this.markNotificationsRead(request);
    }
    if (path === "/quotas/me" && request.method === "GET") {
      return this.getQuotas(request);
    }
    if (path === "/quotas/consume" && request.method === "POST") {
      return this.consumeQuota(request);
    }
    if (path === "/artifacts" && request.method === "POST") {
      return this.uploadArtifact(request);
    }
    if (path.startsWith("/artifacts/") && request.method === "GET") {
      return this.getArtifact(path.split("/")[2] ?? "", request);
    }
    if (path === "/triggers/room-created" && request.method === "POST") {
      return this.triggerRoomCreated(request);
    }
    if (path === "/webhooks" && request.method === "GET") {
      return this.listWebhooks(request);
    }
    if (path === "/webhooks" && request.method === "POST") {
      return this.createWebhook(request);
    }
    if (path.startsWith("/webhooks/") && request.method === "DELETE") {
      return this.deleteWebhook(path.split("/")[2] ?? "", request);
    }
    if (path === "/webhooks/dispatch" && request.method === "POST") {
      return this.dispatchWebhooks(request);
    }
    if (path === "/scim/users" && request.method === "GET") {
      return this.scimListUsers(request);
    }
    if (path === "/billing/meter" && request.method === "POST") {
      return this.billingMeter(request);
    }
    if (path === "/compliance/export" && request.method === "GET") {
      return this.complianceExport(request);
    }

    return new Response("not found", { status: 404 });
  }

  private async requireUser(req: Request): Promise<AuthUser | Response> {
    const secret = authSecret(this.env);
    if (!secret) return this.signInOff();
    const token = parseBearer(req);
    if (!token) return refuse(401, "sign in first");
    const verified = await verifyToken(token, secret);
    if (!verified) return refuse(401, "sign in again");
    const user = await this.state.storage.get<AuthUser>(USER_PREFIX + verified.userId);
    if (!user) return refuse(404, "user not found");
    return user;
  }

  private signInOff(): Response {
    return refuse(503, "Sign-in is off: this server has no AUTH_SECRET of 32 or more characters.");
  }

  private async requireAdmin(req: Request): Promise<Response | null> {
    return (await isAdmin(req, this.env)) ? null : refuse(403, "administrator only");
  }

  /** The caller and their membership, or a refusal when they aren't in the room. */
  private async requireMember(
    roomId: string,
    req: Request,
  ): Promise<{ user: AuthUser; member: RoomMember } | Response> {
    const user = await this.requireUser(req);
    if (user instanceof Response) return user;
    const member = await this.state.storage.get<RoomMember>(
      MEMBER_PREFIX + roomId + ":" + user.id,
    );
    return member ? { user, member } : refuse(403, "join the room first");
  }

  private async audit(actorId: string, action: string, target: string, meta?: Record<string, unknown>): Promise<void> {
    const entry: AuditEntry = {
      id: newId("aud"),
      at: Date.now(),
      actorId,
      action,
      target,
      meta,
    };
    await this.state.storage.put(AUDIT_PREFIX + entry.id, entry);
  }

  private async notify(userId: string, kind: string, title: string, body: string): Promise<void> {
    const n: NotificationRecord = {
      id: newId("ntf"),
      userId,
      kind,
      title,
      body,
      read: false,
      createdAt: Date.now(),
    };
    await this.state.storage.put(NOTIFY_PREFIX + n.id, n);
  }

  private async authAnonymous(request: Request): Promise<Response> {
    const secret = authSecret(this.env);
    if (!secret) return this.signInOff();
    const body = (await request.json().catch(() => ({}))) as { displayName?: string };
    const user: AuthUser = {
      id: newId("usr"),
      email: null,
      displayName: body.displayName?.trim() || "Guest",
      provider: "anonymous",
      createdAt: Date.now(),
    };
    await this.state.storage.put(USER_PREFIX + user.id, user);
    const token = await signToken(user.id, secret);
    await this.audit(user.id, "auth.anonymous", user.id);
    return Response.json({ token, user });
  }

  private async authMe(request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    return Response.json({ user: userOrErr });
  }

  private async getConfig(): Promise<Response> {
    const cfg =
      (await this.state.storage.get<RemoteConfigPayload>(CONFIG_KEY)) ??
      DEFAULT_REMOTE_CONFIG;
    return Response.json(cfg);
  }

  private async putConfig(request: Request): Promise<Response> {
    const refused = await this.requireAdmin(request);
    if (refused) return refused;
    const body = (await request.json()) as Partial<RemoteConfigPayload>;
    const current =
      (await this.state.storage.get<RemoteConfigPayload>(CONFIG_KEY)) ??
      DEFAULT_REMOTE_CONFIG;
    const merged = { ...current, ...body, featureFlags: { ...current.featureFlags, ...body.featureFlags } };
    await this.state.storage.put(CONFIG_KEY, merged);
    await this.audit(ADMIN_ACTOR, "config.update", CONFIG_KEY);
    return Response.json(merged);
  }

  private async getRoomState(roomId: string, request: Request): Promise<Response> {
    const access = await this.requireMember(roomId, request);
    if (access instanceof Response) return access;
    const state = await this.state.storage.get(ROOM_STATE_PREFIX + roomId);
    return Response.json(state ?? { updatedAt: 0 });
  }

  private async putRoomState(roomId: string, request: Request): Promise<Response> {
    const access = await this.requireMember(roomId, request);
    if (access instanceof Response) return access;
    if (access.member.role === "viewer") return refuse(403, "viewers can't change the room");
    const body = await request.json();
    const payload = { ...(body as object), updatedAt: Date.now() };
    await this.state.storage.put(ROOM_STATE_PREFIX + roomId, payload);
    await this.audit(access.user.id, "room.state.save", roomId);
    return Response.json({ ok: true, updatedAt: payload.updatedAt });
  }

  private async getPresence(roomId: string, request: Request): Promise<Response> {
    const access = await this.requireMember(roomId, request);
    if (access instanceof Response) return access;
    const presence = await this.state.storage.get(PRESENCE_PREFIX + roomId);
    return Response.json(presence ?? { peers: [] });
  }

  private async putPresence(roomId: string, request: Request): Promise<Response> {
    const body = (await request.json()) as { peers?: unknown[] };
    await this.state.storage.put(PRESENCE_PREFIX + roomId, {
      peers: body.peers ?? [],
      updatedAt: Date.now(),
    });
    return Response.json({ ok: true });
  }

  private async listMembers(roomId: string, request: Request): Promise<Response> {
    const access = await this.requireMember(roomId, request);
    if (access instanceof Response) return access;
    const map = await this.state.storage.list({ prefix: MEMBER_PREFIX + roomId + ":" });
    const members = [...map.values()];
    return Response.json({ members });
  }

  private async joinRoom(roomId: string, request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const body = (await request.json().catch(() => ({}))) as {
      role?: string;
      compute?: boolean;
    };
    const members = await this.state.storage.list<RoomMember>({ prefix: MEMBER_PREFIX + roomId + ":" });
    const key = MEMBER_PREFIX + roomId + ":" + userOrErr.id;
    // The first person in owns the room. Coming back keeps the role you had, and
    // the only role someone can ask for is the lesser one, viewer.
    const role: RoomMember["role"] =
      members.get(key)?.role ??
      (members.size === 0 ? "owner" : body.role === "viewer" ? "viewer" : "member");
    const member = {
      userId: userOrErr.id,
      displayName: userOrErr.displayName,
      role,
      compute: body.compute ?? false,
      joinedAt: Date.now(),
    };
    await this.state.storage.put(key, member);
    await this.audit(userOrErr.id, "room.join", roomId, { role: member.role });
    return Response.json({ member });
  }

  private async listApiKeys(request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const map = await this.state.storage.list<ApiKeyRecord>({ prefix: APIKEY_PREFIX });
    const keys = [...map.values()].filter((k) => k.userId === userOrErr.id);
    return Response.json({
      keys: keys.map(({ hash: _h, ...rest }) => rest),
    });
  }

  private async createApiKey(request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const body = (await request.json().catch(() => ({}))) as { label?: string };
    const raw = `tt_${crypto.randomUUID().replace(/-/g, "")}`;
    const record: ApiKeyRecord = {
      id: newId("key"),
      userId: userOrErr.id,
      label: body.label?.trim() || "Default",
      prefix: raw.slice(0, 12),
      hash: await hashApiKey(raw),
      createdAt: Date.now(),
      lastUsedAt: null,
    };
    await this.state.storage.put(APIKEY_PREFIX + record.id, record);
    await this.audit(userOrErr.id, "apikey.create", record.id);
    return Response.json({ key: record, secret: raw });
  }

  private async deleteApiKey(keyId: string, request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const record = await this.state.storage.get<ApiKeyRecord>(APIKEY_PREFIX + keyId);
    if (!record || record.userId !== userOrErr.id) {
      return new Response("not found", { status: 404 });
    }
    await this.state.storage.delete(APIKEY_PREFIX + keyId);
    await this.audit(userOrErr.id, "apikey.revoke", keyId);
    return Response.json({ ok: true });
  }

  private async createOrg(request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const body = (await request.json()) as { name?: string };
    const org: OrgRecord = {
      id: newId("org"),
      name: body.name?.trim() || "My team",
      ownerId: userOrErr.id,
      memberIds: [userOrErr.id],
      createdAt: Date.now(),
    };
    await this.state.storage.put(ORG_PREFIX + org.id, org);
    await this.audit(userOrErr.id, "org.create", org.id);
    return Response.json({ org });
  }

  private async getOrg(orgId: string, request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const org = await this.state.storage.get<OrgRecord>(ORG_PREFIX + orgId);
    if (!org?.memberIds.includes(userOrErr.id)) return refuse(404, "not found");
    return Response.json({ org });
  }

  private async listAudit(request: Request): Promise<Response> {
    const refused = await this.requireAdmin(request);
    if (refused) return refused;
    const map = await this.state.storage.list<AuditEntry>({ prefix: AUDIT_PREFIX });
    const entries = [...map.values()].sort((a, b) => b.at - a.at).slice(0, 200);
    return Response.json({ entries });
  }

  private async listNotifications(request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const map = await this.state.storage.list<NotificationRecord>({ prefix: NOTIFY_PREFIX });
    const items = [...map.values()]
      .filter((n) => n.userId === userOrErr.id)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 50);
    return Response.json({ notifications: items });
  }

  private async markNotificationsRead(request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const body = (await request.json().catch(() => ({}))) as { ids?: string[] };
    const map = await this.state.storage.list<NotificationRecord>({ prefix: NOTIFY_PREFIX });
    for (const [k, n] of map) {
      if (n.userId !== userOrErr.id) continue;
      if (!body.ids || body.ids.includes(n.id)) {
        await this.state.storage.put(k, { ...n, read: true });
      }
    }
    return Response.json({ ok: true });
  }

  private async getQuotas(request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const usage = await this.getOrInitQuota(userOrErr.id);
    return Response.json({ usage, limits: QUOTA_LIMITS });
  }

  private async consumeQuota(request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const body = (await request.json()) as {
      tokens?: number;
      scrapes?: number;
      rooms?: number;
    };
    const usage = await this.getOrInitQuota(userOrErr.id);
    usage.tokens += body.tokens ?? 0;
    usage.scrapes += body.scrapes ?? 0;
    usage.rooms += body.rooms ?? 0;
    await this.state.storage.put(QUOTA_PREFIX + userOrErr.id, usage);
    const exceeded =
      usage.tokens > QUOTA_LIMITS.tokens ||
      usage.scrapes > QUOTA_LIMITS.scrapes ||
      usage.rooms > QUOTA_LIMITS.rooms;
    if (exceeded) {
      await this.notify(userOrErr.id, "quota.exceeded", "Quota exceeded", "Usage limits reached for this period.");
      await this.audit(userOrErr.id, "quota.exceeded", userOrErr.id, { usage });
    }
    return Response.json({ usage, limits: QUOTA_LIMITS, exceeded });
  }

  private async getOrInitQuota(userId: string): Promise<QuotaUsage> {
    const existing = await this.state.storage.get<QuotaUsage>(QUOTA_PREFIX + userId);
    const now = Date.now();
    const periodMs = 30 * 24 * 60 * 60 * 1000;
    if (existing && now - existing.periodStart < periodMs) return existing;
    const fresh: QuotaUsage = { tokens: 0, scrapes: 0, rooms: 0, periodStart: now };
    await this.state.storage.put(QUOTA_PREFIX + userId, fresh);
    return fresh;
  }

  private async uploadArtifact(request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const body = (await request.json()) as {
      name?: string;
      contentType?: string;
      data?: string;
    };
    if (!body.data) {
      return new Response(JSON.stringify({ error: "data required" }), { status: 400 });
    }
    const id = newId("art");
    await this.state.storage.put(ARTIFACT_PREFIX + id, {
      id,
      userId: userOrErr.id,
      name: body.name ?? "artifact",
      contentType: body.contentType ?? "application/octet-stream",
      data: body.data,
      createdAt: Date.now(),
    });
    await this.audit(userOrErr.id, "artifact.upload", id);
    return Response.json({ id, url: `/artifacts/${id}` });
  }

  private async getArtifact(id: string, request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const art = await this.state.storage.get<{
      userId: string;
      data: string;
      contentType: string;
      name: string;
    }>(ARTIFACT_PREFIX + id);
    if (art?.userId !== userOrErr.id) return refuse(404, "not found");
    return Response.json(art);
  }

  private async triggerRoomCreated(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => ({}))) as { roomId?: string };
    const roomId = body.roomId ?? "";
    const access = await this.requireMember(roomId, request);
    if (access instanceof Response) return access;
    if (access.member.role !== "owner") return refuse(403, "room owner only");
    const userId = access.user.id;
    await this.notify(userId, "room.created", "Room ready", `Room ${roomId} is live.`);
    await this.audit(userId, "trigger.room_created", roomId);
    await this.fireWebhooks("room.created", { roomId }, userId);
    return Response.json({ ok: true });
  }

  private async listWebhooks(request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const map = await this.state.storage.list<{ userId?: string }>({ prefix: WEBHOOK_PREFIX });
    const webhooks = [...map.values()].filter((w) => w.userId === userOrErr.id);
    return Response.json({ webhooks });
  }

  private async createWebhook(request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const body = (await request.json()) as {
      url?: string;
      events?: string[];
      roomId?: string;
    };
    if (!body.url?.startsWith("http")) {
      return Response.json({ error: "valid url required" }, { status: 400 });
    }
    const webhook = {
      id: newId("whk"),
      userId: userOrErr.id,
      url: body.url,
      events: body.events ?? ["job.completed"],
      secret: newId("whs"),
      roomId: body.roomId,
      createdAt: Date.now(),
    };
    await this.state.storage.put(WEBHOOK_PREFIX + webhook.id, webhook);
    await this.audit(userOrErr.id, "webhook.create", webhook.id);
    return Response.json({ webhook });
  }

  private async deleteWebhook(id: string, request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const wh = await this.state.storage.get<{ userId?: string }>(WEBHOOK_PREFIX + id);
    if (!wh || wh.userId !== userOrErr.id) {
      return new Response("not found", { status: 404 });
    }
    await this.state.storage.delete(WEBHOOK_PREFIX + id);
    return Response.json({ ok: true });
  }

  private async dispatchWebhooks(request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const body = (await request.json()) as {
      event?: string;
      payload?: Record<string, unknown>;
    };
    const event = body.event ?? "job.completed";
    await this.fireWebhooks(event, body.payload ?? {}, userOrErr.id);
    return Response.json({ ok: true });
  }

  private async fireWebhooks(
    event: string,
    payload: Record<string, unknown>,
    userId: string,
  ): Promise<void> {
    const map = await this.state.storage.list<{
      url: string;
      events: string[];
      userId?: string;
      secret?: string;
    }>({ prefix: WEBHOOK_PREFIX });
    for (const [, wh] of map) {
      if (wh.userId !== userId) continue;
      if (!wh.events.includes(event)) continue;
      try {
        await fetch(wh.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-TeamThink-Secret": wh.secret ?? "" },
          body: JSON.stringify({ event, payload, at: Date.now() }),
        });
      } catch {
        // best-effort delivery
      }
    }
  }

  private async scimListUsers(request: Request): Promise<Response> {
    const refused = await this.requireAdmin(request);
    if (refused) return refused;
    const map = await this.state.storage.list<AuthUser>({ prefix: USER_PREFIX });
    const resources = [...map.values()].map((u) => ({
      id: u.id,
      userName: u.email ?? u.id,
      displayName: u.displayName,
      active: true,
    }));
    return Response.json({
      Resources: resources,
      totalResults: resources.length,
      schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
    });
  }

  private async billingMeter(request: Request): Promise<Response> {
    const userOrErr = await this.requireUser(request);
    if (userOrErr instanceof Response) return userOrErr;
    const body = (await request.json()) as { tokens?: number; scrapes?: number };
    const usage = await this.getOrInitQuota(userOrErr.id);
    usage.tokens += body.tokens ?? 0;
    usage.scrapes += body.scrapes ?? 0;
    await this.state.storage.put(QUOTA_PREFIX + userOrErr.id, usage);
    return Response.json({
      metered: true,
      usage,
      stripeEvent: `tokens:${body.tokens ?? 0}`,
    });
  }

  private async complianceExport(request: Request): Promise<Response> {
    const refused = await this.requireAdmin(request);
    if (refused) return refused;
    const audit = await this.state.storage.list<AuditEntry>({ prefix: AUDIT_PREFIX });
    const entries = [...audit.values()].sort((a, b) => b.at - a.at).slice(0, 500);
    return Response.json({
      exportedAt: Date.now(),
      actorId: ADMIN_ACTOR,
      auditLog: entries,
      retentionPolicy: { days: 90 },
      dataResidency: "us-default",
    });
  }
}

// Runs the Worker locally and checks who can do what. Start with `npm test`.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { unstable_dev } from "wrangler";

const SECRET = "test-secret-that-is-at-least-32-characters";
const ADMIN = "test-admin-token-that-is-at-least-32-chars";

// Fresh storage for every run, so an earlier run can't change the result.
const storage = mkdtempSync(join(tmpdir(), "teamthink-worker-"));
let started = 0;

const start = (vars) =>
  unstable_dev("src/index.ts", {
    config: "wrangler.toml",
    vars,
    persist: true,
    persistTo: join(storage, String(started++)),
    logLevel: "error",
    experimental: { disableExperimentalWarning: true },
  });

let worker;
before(async () => {
  worker = await start({ AUTH_SECRET: SECRET, ADMIN_TOKEN: ADMIN });
});
after(async () => {
  await worker?.stop();
  rmSync(storage, { recursive: true, force: true });
});

// Plain node:http, because wrangler routes fetch() through any proxy that is
// set, even for requests to this computer.
function call(method, path, { token, admin, body, on = worker } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: on.address,
        port: on.port,
        method,
        path,
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(admin ? { "x-teamthink-admin": admin } : {}),
        },
      },
      async (res) => {
        let text = "";
        for await (const chunk of res) text += chunk;
        let json = text;
        try {
          json = JSON.parse(text);
        } catch {
          // not JSON; compare as text
        }
        resolve({ status: res.statusCode, json });
      },
    );
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const guest = async (displayName) =>
  (await call("POST", "/auth/anonymous", { body: { displayName } })).json;

function forge(userId, secret) {
  const payload = Buffer.from(
    JSON.stringify({ sub: userId, exp: Date.now() + 60_000 }),
  ).toString("base64url");
  return `${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`;
}

test("a guest can sign in and is recognised", async () => {
  const a = await guest("Ada");
  const me = await call("GET", "/auth/me", { token: a.token });
  assert.equal(me.status, 200);
  assert.equal(me.json.user.id, a.user.id);
});

test("nobody can sign in with an email address they haven't proved is theirs", async () => {
  const email = "victim@example.com";
  for (const [path, body] of [
    ["/auth/magic-link", { email }],
    ["/auth/oauth", { provider: "google", code: "made-up", email }],
    ["/auth/sso", { provider: "okta", idToken: "made-up", email }],
  ]) {
    const res = await call("POST", path, { body });
    assert.equal(res.status, 501, path);
    assert.equal(res.json.token, undefined, path);
  }
  const a = await guest();
  const up = await call("POST", "/auth/upgrade", { token: a.token, body: { email } });
  assert.equal(up.status, 501);
  assert.equal((await call("GET", "/auth/me", { token: a.token })).json.user.email, null);
});

test("forged and altered tokens are refused", async () => {
  const a = await guest();
  const [payload, sig] = a.token.split(".");
  const other = Buffer.from(
    JSON.stringify({ sub: a.user.id, exp: Date.now() + 9e9 }),
  ).toString("base64url");
  for (const token of [
    forge(a.user.id, "teamthink-dev-secret-change-me"),
    `${other}.${sig}`,
    `${payload}.`,
    `${payload}.!!`,
    "nonsense",
  ]) {
    assert.equal((await call("GET", "/auth/me", { token })).status, 401, token);
  }
  assert.equal((await call("GET", "/auth/me", { token: forge(a.user.id, SECRET) })).status, 200);
});

test("without a proper AUTH_SECRET sign-in is off, and nothing is signed with a known secret", async () => {
  for (const vars of [{}, { AUTH_SECRET: "change-me" }]) {
    const bare = await start(vars);
    try {
      assert.equal((await call("POST", "/auth/anonymous", { on: bare, body: {} })).status, 503);
      assert.equal((await call("GET", "/pools", { on: bare })).status, 200);
      assert.equal((await call("GET", "/config", { on: bare })).status, 200);
      assert.equal(
        (await call("GET", "/audit", { on: bare, admin: "undefined" })).status,
        403,
      );
    } finally {
      await bare.stop();
    }
  }
});

test("only the administrator can change settings or read everyone's data", async () => {
  const a = await guest();
  const flags = { featureFlags: { webTools: false } };
  assert.equal((await call("PUT", "/config", { token: a.token, body: flags })).status, 403);
  for (const path of ["/audit", "/scim/users", "/compliance/export"]) {
    assert.equal((await call("GET", path, { token: a.token })).status, 403, path);
    assert.equal((await call("GET", path, { token: a.token, admin: "wrong" })).status, 403, path);
    assert.equal((await call("GET", path, { admin: ADMIN })).status, 200, path);
  }
  assert.equal((await call("GET", "/config")).json.featureFlags.webTools, true);
  assert.equal((await call("PUT", "/config", { admin: ADMIN, body: flags })).status, 200);
  assert.equal((await call("GET", "/config")).json.featureFlags.webTools, false);
});

test("people can't give themselves a room role, and the owner stays the owner", async () => {
  const [a, b] = [await guest(), await guest()];
  const enter = (u, body) => call("POST", "/rooms/roles/members", { token: u.token, body });
  assert.equal((await enter(a, {})).json.member.role, "owner");
  assert.equal((await enter(b, { role: "owner" })).json.member.role, "member");
  assert.equal((await enter(b, { role: "admin" })).json.member.role, "member");
  assert.equal((await enter(a, {})).json.member.role, "owner");
  const c = await guest();
  assert.equal((await enter(c, { role: "viewer" })).json.member.role, "viewer");
});

test("a room's saved chats, members and presence are for people in the room", async () => {
  const [a, b] = [await guest(), await guest()];
  await call("POST", "/rooms/private/members", { token: a.token, body: {} });
  const saved = { threads: [{ id: "t1" }] };
  assert.equal((await call("PUT", "/rooms/private/state", { token: a.token, body: saved })).status, 200);
  for (const path of ["state", "members", "presence"]) {
    assert.equal((await call("GET", `/rooms/private/${path}`)).status, 401, path);
    assert.equal((await call("GET", `/rooms/private/${path}`, { token: b.token })).status, 403, path);
    assert.equal((await call("GET", `/rooms/private/${path}`, { token: a.token })).status, 200, path);
  }
  assert.equal((await call("PUT", "/rooms/private/state", { token: b.token, body: {} })).status, 403);
  const v = await guest();
  await call("POST", "/rooms/private/members", { token: v.token, body: { role: "viewer" } });
  assert.equal((await call("GET", "/rooms/private/state", { token: v.token })).status, 200);
  assert.equal((await call("PUT", "/rooms/private/state", { token: v.token, body: {} })).status, 403);
  assert.deepEqual(
    (await call("GET", "/rooms/private/state", { token: a.token })).json.threads,
    saved.threads,
  );
});

test("presence comes from the signaling server, not from callers", async () => {
  const a = await guest();
  await call("POST", "/rooms/live/members", { token: a.token, body: {} });
  const fake = { peers: [{ peer: "ghost", at: 1 }] };
  for (const path of ["/rooms/live/presence", "/internal/presence/live", "/rooms/../internal/presence/live"]) {
    await call("PUT", path, { token: a.token, body: fake });
  }
  const presence = () => call("GET", "/rooms/live/presence", { token: a.token });
  assert.deepEqual((await presence()).json.peers, []);

  const socket = await new Promise((resolve, reject) => {
    const req = request({
      host: worker.address,
      port: worker.port,
      path: "/ws?room=live&peer=real",
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
      },
    });
    req.on("upgrade", (_res, socket) => resolve(socket));
    req.on("response", (res) => reject(new Error(`HTTP ${res.statusCode}`)));
    req.on("error", reject);
    req.end();
  });
  let peers = [];
  for (let i = 0; i < 20 && !peers.length; i++) {
    await new Promise((r) => setTimeout(r, 100));
    peers = (await presence()).json.peers;
  }
  assert.deepEqual(peers.map((p) => p.peer), ["real"]);
  socket.destroy();
});

test("the room-created notice needs the room's owner and only notifies them", async () => {
  const [a, b] = [await guest(), await guest()];
  await call("POST", "/rooms/new/members", { token: a.token, body: {} });
  const send = (token, userId) =>
    call("POST", "/triggers/room-created", { token, body: { roomId: "new", userId } });
  assert.equal((await send(undefined, a.user.id)).status, 401);
  assert.equal((await send(b.token, a.user.id)).status, 403);
  assert.equal((await send(a.token, b.user.id)).status, 200);
  const notes = async (u) =>
    (await call("GET", "/notifications", { token: u.token })).json.notifications.length;
  assert.equal(await notes(a), 1);
  assert.equal(await notes(b), 0);
});

test("teams and uploads are only visible to their own people", async () => {
  const [a, b] = [await guest(), await guest()];
  const { org } = (await call("POST", "/orgs", { token: a.token, body: { name: "Lab" } })).json;
  const { id } = (await call("POST", "/artifacts", { token: a.token, body: { data: "aGk=" } })).json;
  for (const path of [`/orgs/${org.id}`, `/artifacts/${id}`]) {
    assert.equal((await call("GET", path, { token: a.token })).status, 200, path);
    assert.equal((await call("GET", path, { token: b.token })).status, 404, path);
  }
});

test("odd room names can't reach another room's records", async () => {
  const a = await guest();
  for (const name of ["a:b", "a%3Ab", "a%20b", "x".repeat(65)]) {
    const res = await call("POST", `/rooms/${name}/members`, { token: a.token, body: {} });
    assert.equal(res.status, 400, name);
  }
});

test("connection settings load without a TURN server set", async () => {
  const res = await call("GET", "/turn/credentials");
  assert.equal(res.status, 200);
  assert.equal(res.json.servers.length, 1);
});

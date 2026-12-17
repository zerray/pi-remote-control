import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { deviceTokenDigest, issueDeviceToken } from "../src/auth/tokens.js";
import { openDaemonStore } from "../src/persistence/daemon-store.js";

describe("daemon store", () => {
  it("rejects duplicate pairing claims", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-remote-control-store-"));
    try {
      const store = openDaemonStore(root);
      const pair = await store.createPairingCode(new Date("2026-05-09T00:00:00.000Z"), 60_000);

      await expect(store.claimPairingCode(pair.pairCode, "iPhone", new Date("2026-05-09T00:00:30.000Z"))).resolves.toBeDefined();
      await expect(store.claimPairingCode(pair.pairCode, "iPad", new Date("2026-05-09T00:00:40.000Z"))).resolves.toBeUndefined();
      store.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("authenticates claimed device tokens", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-remote-control-store-"));
    try {
      const store = openDaemonStore(root);
      const pair = await store.createPairingCode(new Date("2026-05-09T00:00:00.000Z"), 60_000);
      const claimed = await store.claimPairingCode(pair.pairCode, "iPhone", new Date("2026-05-09T00:00:30.000Z"));

      await expect(store.authenticateToken(claimed!.token)).resolves.toBe(true);
      await expect(store.authenticateToken("prd_wrong")).resolves.toBe(false);
      store.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("authenticates a device created before the digest column existed", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-remote-control-store-"));
    try {
      const legacy = issueDeviceToken();
      const v2 = new DatabaseSync(join(root, "daemon.sqlite"));
      v2.exec("create table meta (key text primary key, value text not null)");
      v2.exec("create table devices (id text primary key, name text not null, token_hash text not null unique, created_at text not null, last_seen_at text, revoked_at text)");
      v2.exec("create table pairing_codes (id text primary key, code_hash text not null unique, created_at text not null, expires_at text not null, consumed_at text)");
      v2.exec("create table device_push_routes (device_id text primary key references devices(id), route_id text not null unique, route_token text not null, enabled integer not null, updated_at text not null)");
      v2.exec("insert into meta (key, value) values ('schema_version', '2')");
      v2.prepare("insert into devices (id, name, token_hash, created_at, last_seen_at, revoked_at) values (?, ?, ?, ?, null, null)")
        .run("dev_legacy", "iPhone", legacy.tokenHash, "2026-05-09T00:00:00.000Z");
      v2.close();

      const store = openDaemonStore(root);
      await expect(store.authenticateToken(legacy.rawToken)).resolves.toBe(true);
      await expect(store.resolveDeviceId(legacy.rawToken)).resolves.toBe("dev_legacy");
      await expect(store.authenticateToken("prd_wrong")).resolves.toBe(false);
      store.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("looks up by digest without scanning every device", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-remote-control-store-"));
    try {
      const store = openDaemonStore(root);
      const firstPair = await store.createPairingCode(new Date("2026-05-09T00:00:00.000Z"), 60_000);
      const first = await store.claimPairingCode(firstPair.pairCode, "iPhone", new Date("2026-05-09T00:00:30.000Z"));
      const secondPair = await store.createPairingCode(new Date("2026-05-09T00:00:01.000Z"), 60_000);
      const second = await store.claimPairingCode(secondPair.pairCode, "iPad", new Date("2026-05-09T00:00:31.000Z"));

      await expect(store.authenticateToken(first!.token)).resolves.toBe(true);
      await expect(store.authenticateToken(second!.token)).resolves.toBe(true);
      await expect(store.resolveDeviceId(first!.token)).resolves.toBe(first!.deviceId);
      await expect(store.resolveDeviceId(second!.token)).resolves.toBe(second!.deviceId);
      store.close();

      const database = new DatabaseSync(join(root, "daemon.sqlite"));
      const row = database.prepare("select token_digest as digest from devices where id = ?").get(second!.deviceId) as { digest: string };
      database.close();
      expect(row.digest).toBe(deviceTokenDigest(second!.token));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("persists one opaque Push Route per authenticated paired device", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-remote-control-store-"));
    try {
      const store = openDaemonStore(root);
      const pair = await store.createPairingCode(new Date("2026-05-09T00:00:00.000Z"), 60_000);
      const claimed = await store.claimPairingCode(pair.pairCode, "iPhone", new Date("2026-05-09T00:00:30.000Z"));
      const deviceId = await store.resolveDeviceId(claimed!.token);
      expect(deviceId).toBe(claimed!.deviceId);

      await store.upsertPushRoute({ deviceId: deviceId!, routeId: "route_1", routeToken: "route_secret_1", enabled: true, updatedAt: "2026-05-09T00:00:31.000Z" });
      await store.upsertPushRoute({ deviceId: deviceId!, routeId: "route_2", routeToken: "route_secret_2", enabled: true, updatedAt: "2026-05-09T00:00:32.000Z" });
      expect(await store.listEnabledPushRoutes()).toEqual([{
        deviceId,
        routeId: "route_2",
        routeToken: "route_secret_2",
        enabled: true,
        updatedAt: "2026-05-09T00:00:32.000Z",
      }]);
      store.close();

      const reopened = openDaemonStore(root);
      expect(await reopened.listEnabledPushRoutes()).toHaveLength(1);
      expect(await reopened.removePushRoute(deviceId!)).toBe(true);
      expect(await reopened.removePushRoute(deviceId!)).toBe(false);
      expect(await reopened.listEnabledPushRoutes()).toEqual([]);
      reopened.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("creates and persists pairing codes", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-remote-control-store-"));
    try {
      const store = openDaemonStore(root);
      const pair = await store.createPairingCode(new Date("2026-05-09T00:00:00.000Z"), 60_000);
      store.close();

      const reopened = openDaemonStore(root);
      const claimed = await reopened.claimPairingCode(pair.pairCode, "iPhone", new Date("2026-05-09T00:00:30.000Z"));
      reopened.close();

      expect(pair).toMatchObject({ pairCode: expect.stringMatching(/^\d{6}$/), expiresAt: "2026-05-09T00:01:00.000Z" });
      expect(claimed).toMatchObject({ deviceId: expect.stringMatching(/^dev_/), token: expect.stringMatching(/^prd_/), daemonName: "pi-remote-control" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

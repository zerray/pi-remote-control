export const SCHEMA_VERSION = 3;

const PUSH_ROUTES_TABLE_SQL = "create table if not exists device_push_routes (device_id text primary key references devices(id), route_id text not null unique, route_token text not null, enabled integer not null, updated_at text not null)";

export function createSchemaSql(): string[] {
  return [
    "create table if not exists meta (key text primary key, value text not null)",
    "create table if not exists devices (id text primary key, name text not null, token_hash text not null unique, token_digest text, created_at text not null, last_seen_at text, revoked_at text)",
    "create unique index if not exists devices_token_digest on devices(token_digest) where token_digest is not null",
    "create table if not exists pairing_codes (id text primary key, code_hash text not null unique, created_at text not null, expires_at text not null, consumed_at text)",
    PUSH_ROUTES_TABLE_SQL,
  ];
}

export function migrateSchemaSql(fromVersion: number, toVersion = SCHEMA_VERSION): string[] {
  if (!Number.isInteger(fromVersion) || fromVersion < 0 || fromVersion > toVersion || toVersion > SCHEMA_VERSION) {
    throw new Error(`Unsupported schema migration: ${fromVersion} -> ${toVersion}`);
  }
  if (fromVersion === toVersion) return [];

  const sql: string[] = [];
  if (fromVersion === 0) sql.push(...createSchemaSql());
  if (fromVersion === 1) sql.push(PUSH_ROUTES_TABLE_SQL);
  // version 0 already got the column from createSchemaSql
  if (fromVersion > 0 && toVersion >= 3) {
    sql.push(
      "alter table devices add column token_digest text",
      "create unique index if not exists devices_token_digest on devices(token_digest) where token_digest is not null",
    );
  }
  sql.push(`insert or replace into meta (key, value) values ('schema_version', '${toVersion}')`);
  return sql;
}

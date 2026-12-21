import { describe, expect, it } from "vitest";
import { createSchemaSql, migrateSchemaSql, SCHEMA_VERSION } from "../src/persistence/schema.js";

describe("database schema", () => {
  it("declares the expected initial tables", () => {
    const sql = createSchemaSql().join("\n");

    expect(sql).toContain("create table if not exists meta");
    expect(sql).toContain("create table if not exists devices");
    expect(sql).toContain("create table if not exists pairing_codes");
    expect(sql).toContain("create table if not exists device_push_routes");
    expect(sql).not.toContain("create table if not exists projects");
    expect(sql).not.toContain("create table if not exists session_index");
  });

  it("creates initial schema from version zero", () => {
    expect(migrateSchemaSql(0, SCHEMA_VERSION).length).toBeGreaterThan(0);
  });

  it("migrates existing daemon state to Push Routes", () => {
    const sql = migrateSchemaSql(1, 2).join("\n");
    expect(sql).toContain("device_push_routes");
    expect(sql).toContain("schema_version', '2");
  });

  it("migrates version 2 to 3 and adds token_digest", () => {
    const sql = migrateSchemaSql(2, 3).join("\n");
    expect(sql).toContain("alter table devices add column token_digest text");
    expect(sql).toContain("create unique index if not exists devices_token_digest");
    expect(sql).toContain("schema_version', '3");
  });
});

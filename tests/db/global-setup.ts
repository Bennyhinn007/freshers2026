import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    dbUrl: string | null;
  }
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function withDatabase(connectionString: string, database: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${database}`;
  return url.toString();
}

/**
 * Creates a throwaway database, applies the Supabase shim plus every
 * migration in order, and drops it afterwards (set KEEP_TEST_DB=1 to keep it).
 * Requires TEST_DATABASE_URL pointing at a PostgreSQL 15+ server where the
 * user may CREATE DATABASE (e.g. postgres://postgres@localhost:54329/postgres).
 */
export default async function setup(project: TestProject) {
  const base = process.env.TEST_DATABASE_URL;
  if (!base) {
    console.warn("\n[db tests] TEST_DATABASE_URL is not set: database suites will be skipped.\n");
    project.provide("dbUrl", null);
    return;
  }

  const dbName = `freshers_test_${Date.now()}_${process.pid}`;
  const admin = new Client({ connectionString: base });
  await admin.connect();
  await admin.query(`create database ${dbName}`);
  await admin.end();

  const dbUrl = withDatabase(base, dbName);
  const client = new Client({ connectionString: dbUrl });
  await client.connect();
  try {
    const files = [
      path.join(root, "tests", "db", "supabase-shim.sql"),
      ...readdirSync(path.join(root, "supabase", "migrations"))
        .filter((f) => f.endsWith(".sql"))
        .sort()
        .map((f) => path.join(root, "supabase", "migrations", f)),
    ];
    for (const file of files) {
      try {
        await client.query(readFileSync(file, "utf8"));
      } catch (error) {
        throw new Error(`Failed to apply ${path.basename(file)}: ${(error as Error).message}`);
      }
    }
  } finally {
    await client.end();
  }

  project.provide("dbUrl", dbUrl);

  return async () => {
    if (process.env.KEEP_TEST_DB === "1") {
      console.info(`[db tests] kept database ${dbName}`);
      return;
    }
    const cleanup = new Client({ connectionString: base });
    await cleanup.connect();
    await cleanup.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()",
      [dbName],
    );
    await cleanup.query(`drop database if exists ${dbName}`);
    await cleanup.end();
  };
}

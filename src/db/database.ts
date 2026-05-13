import Database from "better-sqlite3";
import { applyMigrations } from "./migrations.js";
import { applySchema } from "./schema.js";

export type SqliteDatabase = Database.Database;

export function openDatabase(path: string): SqliteDatabase {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  applySchema(db);
  applyMigrations(db);
  return db;
}

export function openMemoryDatabase(): SqliteDatabase {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  applySchema(db);
  applyMigrations(db);
  return db;
}

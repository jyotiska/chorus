import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultPath = path.join(__dirname, "data.sqlite");

export function openDatabase(dbPath = process.env.DB_PATH || defaultPath) {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  return db;
}

export const db = openDatabase();

export function checkHealth() {
  const row = db.prepare("SELECT 1 AS ok").get();
  return row?.ok === 1;
}

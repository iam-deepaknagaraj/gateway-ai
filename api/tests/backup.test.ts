import { mkdtempSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

process.env.PGLITE_DIR = "memory://";

const { writeBackupFile, writeDailyBackup, listBackups } = await import("../src/lib/backup.js");
const { migrateDb } = await import("../src/db/migrate.js");

let dir = "";
const daysAgo = (n: number, hour = 12) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  d.setHours(hour, 0, 0, 0);
  return d;
};
const old = (name: string, when: Date) => {
  writeFileSync(join(dir, name), "{}");
  utimesSync(join(dir, name), when, when);
};

beforeAll(async () => {
  await migrateDb();
});
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bk-"));
  process.env.BACKUP_DIR = dir;
});

describe("scheduled backups", () => {
  it("adds nothing on a restart when today already has a copy", async () => {
    expect(await writeDailyBackup(7)).toBeTruthy();
    expect(await writeDailyBackup(7)).toBeNull();
    expect(listBackups()).toHaveLength(1);
  });

  it("keeps one copy for each of the last seven days", async () => {
    for (let n = 1; n <= 9; n++) {
      old(`ai-routes-d${n}-early.json`, daysAgo(n, 8));
      old(`ai-routes-d${n}-late.json`, daysAgo(n, 20));
    }
    await writeDailyBackup(7);
    const left = readdirSync(dir);
    expect(left).toHaveLength(7); // today and the six days before it
    expect(left.filter((f) => f.includes("early"))).toEqual([]);
    expect(left).toContain("ai-routes-d6-late.json");
    expect(left).not.toContain("ai-routes-d7-late.json");
  });

  it("keeps every copy saved by hand today", async () => {
    await writeBackupFile(7);
    await new Promise((r) => setTimeout(r, 5));
    await writeBackupFile(7);
    expect(listBackups()).toHaveLength(2);
  });
});

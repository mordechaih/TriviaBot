import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";

// `bun run add` is how the write-questions skill loads questions, so a bad batch must add nothing.

const dir = mkdtempSync(join(tmpdir(), "triviabot-add-"));
const dbPath = join(dir, "test.db");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function add(questions: unknown[]) {
  const file = join(dir, `batch-${Math.random()}.json`);
  await Bun.write(file, JSON.stringify(questions));
  const run = Bun.spawnSync(["bun", "scripts/add.ts", file], { env: { ...process.env, DB_PATH: dbPath } });
  return { code: run.exitCode, out: run.stdout.toString() + run.stderr.toString() };
}

const count = () => {
  const db = openDb(dbPath);
  const { n } = db.query("SELECT COUNT(*) AS n FROM questions WHERE status = 'pending'").get() as { n: number };
  db.close();
  return n;
};

const themed = (prompt: string, difficulty: number) => ({
  format: "standard",
  prompt,
  answer: prompt.slice(0, 5),
  topic: "history",
  difficulty,
  theme: "Test Theme",
});

test("a batch with one bad question adds nothing", async () => {
  const { code, out } = await add([themed("Good one?", 1), { format: "over_under", prompt: "No line", answer: "12" }]);
  expect(code).toBe(1);
  expect(out).toContain("bad line or answer");
  expect(count()).toBe(0);
});

test("a valid batch goes in as pending, and a short theme is flagged", async () => {
  const { code, out } = await add([
    themed("First?", 1),
    themed("Second?", 2),
    { format: "true_false", prompt: "Water is wet.", answer: "True" },
  ]);
  expect(code).toBe(0);
  expect(out).toContain("Added 3 questions");
  expect(out).toContain(`theme "Test Theme" can't fill a themed round`);
  expect(count()).toBe(3);
});

test("a theme completed across batches is no longer flagged", async () => {
  const { out } = await add([themed("Third?", 2)]);
  expect(out).not.toContain("can't fill");
  expect(count()).toBe(4);
});

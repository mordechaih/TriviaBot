/**
 * Adds questions from a JSON file to the review queue as "pending", then prints how stocked each round is.
 * This is how an agent (or you) adds questions written by hand; nothing here calls an API.
 *
 *   bun run add                       just print the stock levels
 *   bun run add questions.json        check every question, then add them all (nothing is added if any fails)
 *   bun run add questions.json --dry-run
 *
 * The file is an array of questions. Every one needs "format", "prompt" and "answer"; the rest depends on the format
 * (see FORMAT_BRIEFS and validateDraft in scripts/drafts.ts):
 *
 *   { "format": "standard", "prompt": "...?", "answer": "...", "topic": "history", "difficulty": 2,
 *     "theme": "Boston Landmarks", "notes": "...", "source_url": "https://...", "source": "J! Archive" }
 *   { "format": "over_under", "prompt": "The age of Eric Clapton", "answer": "80", "line": 78, "source_url": "..." }
 *   { "format": "list", "prompt": "...?", "answer": "A; B; C", "items": ["A", "B", "C"] }
 *   { "format": "multiple_choice", ..., "options": ["A", "B", "C", "D"] }    { "format": "name_the_team", ..., "league": "NFL" }
 *
 * "source" defaults to "claude". A theme needs at least 3 questions to fill a themed round.
 */
import { parseArgs } from "node:util";
import { stockLevels } from "../src/bank.ts";
import { insertQuestion, openDb, type Db } from "../src/db.ts";
import { ROUNDS } from "../src/rounds.ts";
import { STOCKABLE, toNewQuestion, validateDraft, type Draft, type StockFormat } from "./drafts.ts";

type Entry = Draft & { format: StockFormat; source?: string };

const { positionals, values } = parseArgs({ allowPositionals: true, options: { "dry-run": { type: "boolean" } } });
const db = openDb();

if (positionals[0]) {
  const entries = (await Bun.file(positionals[0]).json()) as Entry[];
  if (!Array.isArray(entries)) fail("The file must hold a JSON array of questions.");

  const problems = entries.flatMap((e, i) => {
    const problem = STOCKABLE.includes(e.format) ? validateDraft(e.format, e) : `format must be one of ${STOCKABLE.join(", ")}`;
    return problem ? [`  #${i + 1} (${e.prompt ?? "no prompt"}): ${problem}`] : [];
  });
  if (problems.length) fail(`Nothing added. Fix these and run it again:\n${problems.join("\n")}`);

  const warnings = [...duplicateWarnings(db, entries), ...themeWarnings(db, entries)];
  for (const w of warnings) console.warn(`  warning: ${w}`);

  if (values["dry-run"]) {
    console.log(`All ${entries.length} questions pass. Dry run: nothing added.`);
  } else {
    let added = 0;
    db.transaction(() => {
      for (const e of entries) if (insertQuestion(db, toNewQuestion(e.format, e, e.source ?? "claude"))) added++;
    })();
    console.log(`Added ${added} questions to the review queue (${entries.length - added} were already in the bank).`);
  }
}

console.log("\nApproved, unused stock (themed lines count themes):");
for (const line of stockLevels(db)) {
  const short = line.available < line.perGame ? "  ← short" : "";
  console.log(`  ${line.label.padEnd(44)} ${String(line.available).padStart(4)} (a game uses ${line.perGame})${short}`);
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Questions whose answer is already in the bank, in the same format and not rejected: likely repeats. */
function duplicateWarnings(db: Db, entries: Entry[]): string[] {
  const find = db.query("SELECT id, prompt FROM questions WHERE format = ? AND lower(answer) = lower(?) AND status != 'rejected' LIMIT 1");
  return entries.flatMap((e) => {
    const hit = find.get(e.format, e.answer.trim()) as { id: number; prompt: string } | null;
    return hit && hit.prompt !== e.prompt.trim() ? [`"${e.answer}" is already an answer (#${hit.id}: ${hit.prompt})`] : [];
  });
}

/** Themes that, counting what's already in the bank, can't fill any themed round. */
function themeWarnings(db: Db, entries: Entry[]): string[] {
  const variants = ROUNDS.flatMap((r) => r.variants.filter((v) => v.themed));
  const inBank = db.query("SELECT prompt, difficulty FROM questions WHERE theme = ? AND status != 'rejected'");
  const byTheme = Map.groupBy(
    entries.filter((e) => e.theme),
    (e) => e.theme!.trim(),
  );
  return [...byTheme.entries()].flatMap(([theme, group]) => {
    const all = new Map<string, number | null>();
    for (const q of inBank.all(theme) as { prompt: string; difficulty: number | null }[]) all.set(q.prompt, q.difficulty);
    for (const e of group) all.set(e.prompt.trim(), e.difficulty ?? null);
    const fits = variants.filter((v) => [...all.values()].filter((d) => !v.difficulty || v.difficulty.includes(d ?? 2)).length >= v.count);
    return fits.length ? [] : [`theme "${theme}" can't fill a themed round yet (needs 3 questions in one round's difficulty range)`];
  });
}

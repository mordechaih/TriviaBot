/**
 * Asks Claude to write a batch of new questions. They land in the review queue as "pending".
 *
 *   bun run stock <format> [count] [--difficulty 1|2|3] [--topic <topic>]
 *   bun run stock standard 10 --difficulty 1
 *   bun run stock over_under 6
 *
 * Needs ANTHROPIC_API_KEY (in .env) or an `ant auth login` profile.
 * Each question is checked with web search and comes back with a source link.
 */
import Anthropic from "@anthropic-ai/sdk";
import { parseArgs } from "node:util";
import { FORMAT_LABELS, TOPICS, insertQuestion, openDb, type Format } from "../src/db.ts";
import { FORMAT_BRIEFS, STOCKABLE, toNewQuestion, validateDraft, type Draft, type StockFormat } from "./drafts.ts";

const MODEL = "claude-opus-5-5";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { difficulty: { type: "string" }, topic: { type: "string" } },
});
const format = positionals[0] as StockFormat;
const count = Number(positionals[1] ?? 10);
const difficulty = values.difficulty ? Number(values.difficulty) : undefined;
const topic = values.topic;

if (!STOCKABLE.includes(format) || !(count > 0 && count <= 25)) {
  console.error(`Usage: bun run stock <${STOCKABLE.join("|")}> [1-25] [--difficulty 1|2|3] [--topic <topic>]`);
  process.exit(1);
}
if (topic && !(TOPICS as readonly string[]).includes(topic)) {
  console.error(`Topic must be one of: ${TOPICS.join(", ")}`);
  process.exit(1);
}

function questionSchema(f: Format): Record<string, unknown> {
  const str = { type: "string" };
  const properties: Record<string, unknown> = {
    prompt: str,
    answer: str,
    notes: { type: "string", description: "Explanation or extra detail for the host. Empty string if none." },
    source_url: { type: "string", description: "A page you found that confirms the answer." },
  };
  if (f === "standard") {
    properties.topic = { type: "string", enum: [...TOPICS] };
    properties.difficulty = { type: "integer", enum: [1, 2, 3] };
  }
  if (f === "over_under") properties.line = { type: "number" };
  if (f === "list") properties.items = { type: "array", items: str };
  if (f === "multiple_choice") properties.options = { type: "array", items: str };
  if (f === "name_the_team") properties.league = { type: "string", enum: ["NFL", "NBA", "MLB", "NHL", "College"] };
  return { type: "object", additionalProperties: false, required: Object.keys(properties), properties };
}

const db = openDb();
const existing = db.query("SELECT prompt, answer FROM questions WHERE format = ? ORDER BY id DESC LIMIT 200").all(format) as {
  prompt: string;
  answer: string;
}[];

const guide = await Bun.file(new URL("../docs/round-guide.md", import.meta.url)).text();
const system = `You write questions for a weekly pub trivia night. The host reads them from a phone.
The host's guide to the game, with example questions in their voice:

${guide}

Rules for every question:
- Check every fact with web search before you include it, and put a confirming page in source_url. Leave out anything you can't confirm.
- Avoid facts that change over time (current records, office holders, ages) unless the question pins them to a date.
- Write in the guide's voice: conversational, clear, no wordplay that depends on seeing the text.`;

const filters = [
  difficulty && `Every question must be difficulty ${difficulty}.`,
  topic && `Every question must have topic "${topic}".`,
].filter(Boolean);

const userPrompt = `Write ${count} new "${FORMAT_LABELS[format]}" questions.

${FORMAT_BRIEFS[format]}
${filters.join("\n")}

Don't repeat or closely echo any question already in the bank:
${existing.map((q) => `- ${q.prompt} → ${q.answer}`).join("\n") || "(the bank is empty)"}

When you're done researching, call submit_questions once with all ${count} questions.`;

const client = new Anthropic();
const tools: Anthropic.Beta.BetaToolUnion[] = [
  { type: "web_search_20260209", name: "web_search", max_uses: count * 3 },
  {
    name: "submit_questions",
    description: "Submit the finished batch of questions. Call this exactly once, at the end.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["questions"],
      properties: { questions: { type: "array", items: questionSchema(format) } },
    },
  },
];
const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: userPrompt }];

console.log(`Asking ${MODEL} for ${count} ${FORMAT_LABELS[format]} questions (with web search; this takes a few minutes)...`);

let drafts: Draft[] | null = null;
let retries = 0;
const usage = { input: 0, output: 0, searches: 0 };

for (let turn = 0; turn < 8 && !drafts; turn++) {
  let message: Anthropic.Beta.BetaMessage;
  try {
    message = await client.beta.messages
      .stream({
        model: MODEL,
        max_tokens: 64000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "high" },
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        tools,
        messages,
      })
      .on("text", (delta) => process.stdout.write(delta))
      .finalMessage();
  } catch (err) {
    // Unparseable tool input or a dropped connection: re-issue the turn. API errors are real failures.
    if (err instanceof Anthropic.APIError || retries++ >= 2) throw err;
    console.error("\nStream failed, retrying the turn...");
    continue;
  }
  usage.input += message.usage.input_tokens;
  usage.output += message.usage.output_tokens;
  usage.searches += message.usage.server_tool_use?.web_search_requests ?? 0;

  if (message.stop_reason === "refusal") throw new Error(`Claude declined: ${message.stop_details?.explanation ?? "no reason given"}`);
  if (message.stop_reason === "max_tokens") throw new Error("Ran out of output tokens; try a smaller count.");
  if (message.stop_reason === "pause_turn") {
    // Web search hit the server's step limit; send the turn back and it resumes.
    messages.push({ role: "assistant", content: message.content });
    continue;
  }
  const call = message.content.find((b) => b.type === "tool_use" && b.name === "submit_questions");
  if (call?.type === "tool_use") {
    drafts = ((call.input as { questions?: Draft[] }).questions ?? []) as Draft[];
  } else {
    messages.push({ role: "assistant", content: message.content });
    messages.push({ role: "user", content: "Please call submit_questions now with the questions you've confirmed." });
  }
}
if (!drafts) throw new Error("Claude never submitted any questions.");

let added = 0;
for (const d of drafts) {
  const problem = validateDraft(format, d);
  if (problem) {
    console.warn(`\nSkipped (${problem}): ${d.prompt}`);
    continue;
  }
  if (insertQuestion(db, toNewQuestion(format, d, "claude"))) added++;
}

console.log(`\n\nAdded ${added} of ${drafts.length} questions to the review queue.`);
console.log(`Usage: ${usage.input} input + ${usage.output} output tokens, ${usage.searches} web searches.`);

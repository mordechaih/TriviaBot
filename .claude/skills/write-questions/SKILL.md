---
name: write-questions
description: Write new trivia questions into the TriviaBot bank as pending, by hand with no API key. Covers themes for the themed rounds (rewritten from J! Archive categories) and every other format (over/under, list, true/false, who am I, ...). Use when stocking the bank, when a game can't be dealt because a round is short, or when asked to write or add questions.
---

# Writing questions

You are the question writer: you research and write every question yourself, then load them with `bun run add`, which checks them and puts them in the review queue. The host approves each one on `/review` before a game can use it.

Everything reads and writes `data/trivia.db`, the host's real bank. To practise, prefix every command with `DB_PATH=data/demo.db` and use that path in the `sqlite3` queries too.

## 1. Pick what to write

Run `bun run add` (no file) for the stock table. Write what the user asked for; otherwise fill the lines marked `short`, then the lines with the fewest games' worth left (available ÷ a game uses). Themed lines count themes, not questions.

Read `docs/round-guide.md` once: it is the host's own spec, with example questions in their voice. Where it disagrees with `src/rounds.ts`, the code wins (round 8 is now themed).

Before writing a format, read what's already there so you don't echo it: `sqlite3 data/trivia.db "SELECT prompt, answer FROM questions WHERE format = 'standard' AND topic = 'entertainment' AND status != 'rejected'"`.

## 2. Write

**Themes** (rounds 1, 3 and 8; format `standard` with a `theme`):
1. Aim each theme at one stock line: **easy to medium** (rounds 1 and 3) or **medium to hard** (round 8).
2. Choose games the bank hasn't drawn from: `sqlite3 data/trivia.db "SELECT DISTINCT source_url FROM questions WHERE source = 'J! Archive'"`. Recent regular episodes age best (season 42 is 2025–26); celebrity and kids' specials skew easy, tournaments hard.
3. Fetch the board with `bun run jarchive --season <n> --limit <n> --dry-run` or `bun run jarchive <game_id ...> --dry-run`. Always pass `--dry-run`: without it the script calls the Claude API and costs money.
4. Turn categories into themes by the rules in the `SYSTEM` prompt of `scripts/jarchive.ts`. `seed/themes.json` and `docs/rewrite-examples.md` show the result in the house voice.
5. Give each theme 3 to 5 questions, at least 3 of them in its line's range (1–2 or 2–3). The board's `[1]/[2]/[3]` tags are a starting point; re-rate for a bar crowd (1: most tables get it; 3: only a few do). `topic` is one of `TOPICS` in `src/db.ts`; pick the nearest. Set `source` to `"J! Archive"`, `source_url` to the game page, and add `"From Jeopardy!, aired <date>."` to `notes`.

**Other formats**: follow that format's entry in `FORMAT_BRIEFS` (`scripts/drafts.ts`) and its round in the guide. Confirm every fact with a web search and put the confirming page in `source_url`.

For every question:
- A fact that can change (records, ages, office holders, "current" anything) is pinned to a date in the prompt or `notes`.
- Each question is checked against a source; a fact you can't confirm is dropped.
- It reads well aloud: the host speaks it, so nothing depends on seeing the text.

## 3. Load

Write the questions as a JSON array in the scratchpad (the shape is in the header of `scripts/add.ts`), then:

```bash
bun run add <file> --dry-run
```

Fix every error and look at every warning (a repeated answer, a theme that can't fill a round), then run it without `--dry-run`. It loads into `data/trivia.db`, the host's real bank; set `DB_PATH=data/demo.db` to try things out.

Done when `bun run add` reports the batch added with no warnings you haven't resolved. Tell the user how many questions went in per format and theme, and that they're waiting on `/review`.

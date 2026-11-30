/**
 * What a drafted question looks like before it enters the bank, the rules for each format, and the checks it must pass.
 * Shared by `bun run stock` (Claude API) and `bun run add` (questions an agent or person wrote into a JSON file).
 */
import { FORMATS, TOPICS, type Format, type NewQuestion } from "../src/db.ts";

/** Family Feud is left out: it needs real survey data. */
export type StockFormat = Exclude<Format, "feud">;

/** What each format needs, in the host's terms. */
export const FORMAT_BRIEFS: Record<StockFormat, string> = {
  standard: `Classic pub trivia: one direct question ending in "?", with a short answer.
Difficulty: 1 = most tables get it; 2 = one or two people per table know it; 3 = only a few tables get it (good for the Final round).
"entertainment" means movies, music and TV from the 1980s on (books can be older).`,
  over_under: `The prompt names a quantity, e.g. "The number of people living on the International Space Station when fully staffed".
Set "line" close to the real number (within about 10-20%) so the table genuinely argues. "answer" is the real number, digits only.
Good subjects are relatable: ages of very famous people (give the date in the notes), sports, everyday science, superlatives like the heaviest pumpkin.
Avoid numbers most people know cold (piano keys, days in a year) and numbers nobody can estimate (grains of sand).`,
  list: `One question whose answer is a list of 5-10 items, 1 point per item.
Use WELL-KNOWN groups (the more items, the better known it must be), ranked top-N lists with a clear date and source, or "put these celebrities in age order".
"items" holds every accepted item; "answer" is the items joined with "; ".`,
  true_false: `A statement the table must call true or false. Aim for surprising, debatable facts.
"answer" is exactly "True" or "False". Mix them roughly half and half. Put the explanation in "notes".`,
  name_that_tune: `The host plays a song and the table names the title AND artist.
"prompt" is a short note for the host describing the song (year, genre, why it's fun); "answer" is "Title by Artist".
Mostly earworms whose titles people don't know, or one-hit wonders (e.g. "My Sharona"), plus some easier gimmes.`,
  multiple_choice: `"Who Wants to Be a Millionaire" style: a hard question with exactly 4 "options", one of which is exactly the "answer".
About a quarter of the time, make the wrong options obviously wrong, so a hard question can be solved by elimination.`,
  who_am_i: `Describe a famous or notable person in the first person ("I'm a comedian whose first Netflix special..."). The answer is their name.
Medium difficulty: known by name and face, not the first ten people anyone would guess.`,
  size_matters: `"Which is taller: X or Y?" about two famous landmarks or buildings of similar height. Put both heights in "notes".`,
  name_the_brand: `Name two products; the table names the brand. "prompt" is just the two products, e.g. "Aventador and Huracán"; "answer" is "Lamborghini".`,
  name_the_team: `Name a US city or university; the table names its team. Use only one "league" per batch (NFL, NBA, MLB, NHL or College); no minor leagues.`,
};

export const STOCKABLE = FORMATS.filter((f): f is StockFormat => f !== "feud");

/** A question as drafted. Format-specific extras sit at the top level and move into `data`. */
export type Draft = Required<Pick<NewQuestion, "prompt" | "answer">> & {
  notes?: string;
  topic?: string;
  difficulty?: number;
  theme?: string;
  source_url?: string;
  line?: number;
  items?: string[];
  options?: string[];
  league?: string;
};

/** Returns what's wrong with a draft, or null if it can go in the bank. */
export function validateDraft(format: Format, d: Draft): string | null {
  if (!d.prompt?.trim() || !d.answer?.trim()) return "missing prompt or answer";
  if (format === "standard") {
    if (![1, 2, 3].includes(d.difficulty!)) return "bad difficulty";
    if (!(TOPICS as readonly string[]).includes(d.topic!)) return "bad topic";
  } else if (d.theme) return "only standard questions can have a theme";
  if (d.theme && d.theme.length > 40) return "theme name too long";
  if (format === "over_under" && (typeof d.line !== "number" || Number.isNaN(Number(d.answer)))) return "bad line or answer";
  if (format === "list" && !(d.items?.length! >= 3)) return "too few items";
  if (format === "multiple_choice" && (d.options?.length !== 4 || !d.options.includes(d.answer))) return "answer not among 4 options";
  if (format === "true_false" && !["True", "False"].includes(d.answer)) return "answer must be True or False";
  if (format === "name_the_team" && !d.league) return "missing league";
  return null;
}

export function toNewQuestion(format: Format, d: Draft, source: string): NewQuestion {
  return {
    format,
    prompt: d.prompt,
    answer: d.answer,
    notes: d.notes?.trim() || null,
    topic: (d.topic as NewQuestion["topic"]) ?? null,
    theme: d.theme?.trim() || null,
    difficulty: d.difficulty ?? null,
    source,
    source_url: d.source_url?.trim() || null,
    data: {
      ...(d.line !== undefined && { line: d.line }),
      ...(d.items && { items: d.items }),
      ...(d.options && { options: d.options }),
      ...(d.league && { league: d.league }),
    },
  };
}

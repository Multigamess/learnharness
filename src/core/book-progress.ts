/**
 * PROGRESS through a book or a problem sheet (books wave): the sections the
 * learner has finished, and the exercises they have done.
 *
 * Sections are the entries of the book's contents: its own bookmarks, or the
 * contents read from its printed contents page. Each is known by a key built
 * from its title and its parents' titles, so a mark survives reading the same
 * contents again. Marking a section marks everything under it; a part whose
 * sections are all marked is marked too.
 *
 * Exercises are found in the extracted text, from headings such as
 * "Exercice 3 : Distance de Hausdorff" or "Exercise 2.4.", and the learner
 * can add or remove some by hand. Each is to do, done, or to go over again.
 *
 * Pure: no I/O. Browser-safe.
 */
import { BookInputError } from "./books.ts";
import { findContentsPages, foldText, repairExtractedAccents, type BookContents, type BookContentsEntry } from "./book-contents.ts";

export const BOOK_EXERCISE_STATUSES = ["todo", "done", "review"] as const;
/** To do; done; or done once and to go over again. */
export type BookExerciseStatus = (typeof BOOK_EXERCISE_STATUSES)[number];

export interface BookExercise {
	id: string;
	/** As the text heads it: "Exercice 3", "Exercice I.2.4", "Problem 2". */
	label: string;
	/** What follows the label: the exercise's name, or the first words of its statement; may be "". */
	title: string;
	/** 1-based PDF page. */
	page: number;
	status: BookExerciseStatus;
	/** The learner added it by hand; absent when it was found in the text. */
	added?: true;
	/** When its status last changed. */
	markedAt?: string;
}

/** Kept on the book record. */
export interface BookProgress {
	/** Keys (see sectionKeys) of the contents entries the learner has finished. */
	sections: string[];
	exercises: BookExercise[];
	/** Exercises found in the text that the learner removed: a new search leaves them out. */
	dismissed: string[];
	/** When the text was last searched for exercises; absent = not yet. */
	foundAt?: string;
}

/** The PDF's own bookmarks as the server read them, pages resolved. */
export interface BookOutline {
	entries: BookContentsEntry[];
	readAt: string;
}

/** The library's view of a book's progress. */
export interface BookProgressSummary {
	/** The share of the book the finished sections cover, by pages (0 to 1); absent without contents. */
	read?: number;
	sectionsDone: number;
	sectionsTotal: number;
	exercisesDone: number;
	exercisesToReview: number;
	exercisesTotal: number;
}

/** GET /api/books/:id/progress. */
export interface BookProgressDetail {
	progress: BookProgress;
	/** The sections progress is counted over: the book's bookmarks, else its printed contents. */
	sections: BookContentsEntry[];
}

export const BOOK_EXERCISES_MAX = 2_000;
export const BOOK_EXERCISE_LABEL_MAX_CHARS = 80;
export const BOOK_EXERCISE_TITLE_MAX_CHARS = 100;
/** Bookmarks past this many are not listed (nor counted). */
export const BOOK_OUTLINE_MAX_ENTRIES = 2_000;
const SECTION_KEYS_MAX = 4_000;
const SECTION_KEY_MAX_CHARS = 400;
/** A title's share of a section key. */
const KEY_PART_CHARS = 40;

export function emptyBookProgress(): BookProgress {
	return { sections: [], exercises: [], dismissed: [] };
}

// ─── sections ────────────────────────────────────────────────────────────────

/** A PDF outline (pdf.js `getOutline()`), flattened in reading order. The reader and the
 *  server both use this, so the sections they count are the same ones. */
export function flattenOutline(items: unknown): { title: string; dest: unknown; depth: number }[] {
	const entries: { title: string; dest: unknown; depth: number }[] = [];
	const walk = (list: unknown, depth: number) => {
		if (!Array.isArray(list)) return;
		for (const item of list) {
			if (entries.length >= BOOK_OUTLINE_MAX_ENTRIES) return;
			if (!item || typeof item !== "object") continue;
			const node = item as { title?: unknown; dest?: unknown; items?: unknown };
			const title = typeof node.title === "string" ? node.title.trim() : "";
			if (title) entries.push({ title, dest: node.dest, depth });
			if (depth < 6) walk(node.items, depth + 1);
		}
	};
	walk(items, 0);
	return entries;
}

type Section = Pick<BookContentsEntry, "title" | "depth">;

/** Each entry's key: its parents' titles and its own, folded ("/chapitrei/holomorphie"),
 *  with "#2", "#3" for a title its parent holds more than once (each chapter's "Exercices"). */
export function sectionKeys(entries: readonly Section[]): string[] {
	const keys: string[] = [];
	const open: { depth: number; key: string }[] = [];
	const seen = new Map<string, number>();
	for (const entry of entries) {
		while (open.length && open[open.length - 1]!.depth >= entry.depth) open.pop();
		const joined = `${open[open.length - 1]?.key ?? ""}/${foldText(entry.title).slice(0, KEY_PART_CHARS) || "_"}`;
		// Room for "#n"; a key always starts with "/".
		const base = joined.length > SECTION_KEY_MAX_CHARS - 6 ? `/${joined.slice(-(SECTION_KEY_MAX_CHARS - 7))}` : joined;
		const count = (seen.get(base) ?? 0) + 1;
		seen.set(base, count);
		const key = count === 1 ? base : `${base}#${count}`;
		keys.push(key);
		open.push({ depth: entry.depth, key });
	}
	return keys;
}

/** One past the last entry under entry `index`. */
function subtreeEnd(entries: readonly Section[], index: number): number {
	const depth = entries[index]?.depth ?? 0;
	let end = index + 1;
	while (end < entries.length && (entries[end]?.depth ?? 0) > depth) end++;
	return end;
}

/** The entries that hold entry `index`, nearest first. */
function ancestorsOf(entries: readonly Section[], index: number): number[] {
	const out: number[] = [];
	let depth = entries[index]?.depth ?? 0;
	for (let at = index - 1; at >= 0 && depth > 0; at--) {
		const candidate = entries[at]?.depth ?? 0;
		if (candidate < depth) { out.push(at); depth = candidate; }
	}
	return out;
}

/** The finished sections after the learner ticks or unticks entry `index`. Ticking marks
 *  everything under it, and a parent whose sections are now all finished; unticking clears
 *  everything under it and the parents above it. Keys of entries no longer in the contents stay. */
export function toggleSection(entries: readonly Section[], done: readonly string[], index: number): string[] {
	const keys = sectionKeys(entries);
	const key = keys[index];
	if (key === undefined) return [...done];
	const set = new Set(done);
	const end = subtreeEnd(entries, index);
	if (set.has(key)) {
		for (let at = index; at < end; at++) set.delete(keys[at]!);
		for (const parent of ancestorsOf(entries, index)) set.delete(keys[parent]!);
	} else {
		for (let at = index; at < end; at++) set.add(keys[at]!);
		for (const parent of ancestorsOf(entries, index)) {
			const last = subtreeEnd(entries, parent);
			let all = true;
			for (let at = parent + 1; at < last && all; at++) all = set.has(keys[at]!);
			if (!all) break;
			set.add(keys[parent]!);
		}
	}
	const known = new Set(keys);
	return [...keys.filter((candidate) => set.has(candidate)), ...[...set].filter((candidate) => !known.has(candidate))].slice(0, SECTION_KEYS_MAX);
}

/**
 * How far through the book the finished sections go. `read` weighs each section by its
 * pages: from its first page up to the next entry at its level or above, the last one
 * running to the end of the book. Without placed entries it is the share of entries.
 */
export function sectionProgress(entries: readonly BookContentsEntry[], done: readonly string[], pageCount?: number): { read?: number; done: number; total: number } {
	if (entries.length === 0) return { done: 0, total: 0 };
	const keys = sectionKeys(entries);
	const set = new Set(done);
	const finished = keys.filter((key) => set.has(key)).length;
	const placed = entries.map((entry) => entry.page).filter((page): page is number => page !== undefined && page >= 1);
	const last = Math.max(pageCount ?? 0, ...placed);
	if (placed.length === 0 || last < 1) return { read: finished / entries.length, done: finished, total: entries.length };
	const first = Math.min(...placed);
	const covered = new Uint8Array(last + 2);
	entries.forEach((entry, index) => {
		if (entry.page === undefined || !set.has(keys[index]!)) return;
		let end = last + 1;
		for (let at = index + 1; at < entries.length; at++) {
			const next = entries[at]!;
			if (next.depth <= entry.depth && next.page !== undefined) { end = next.page; break; }
		}
		for (let page = entry.page; page < Math.max(end, entry.page + 1) && page <= last; page++) covered[page] = 1;
	});
	let pages = 0;
	for (let page = first; page <= last; page++) pages += covered[page] ?? 0;
	return { read: pages / (last - first + 1), done: finished, total: entries.length };
}

/** The entry (at depth `maxDepth` or above) a page falls under: the last one starting at or before it. */
export function sectionAtPage(entries: readonly BookContentsEntry[], page: number, maxDepth = 0): number | null {
	let found: number | null = null;
	entries.forEach((entry, index) => {
		if (entry.depth <= maxDepth && entry.page !== undefined && entry.page <= page) found = index;
	});
	return found;
}

/** The sections a book's progress is counted over: its bookmarks, else its printed contents. */
export function bookSections(book: { outline?: BookOutline; contents?: BookContents }): BookContentsEntry[] {
	return book.outline?.entries.length ? book.outline.entries : book.contents?.entries ?? [];
}

export function bookProgressSummary(book: { outline?: BookOutline; contents?: BookContents; progress?: BookProgress; pageCount?: number }): BookProgressSummary {
	const progress = book.progress ?? emptyBookProgress();
	const sections = sectionProgress(bookSections(book), progress.sections, book.pageCount);
	return {
		...(sections.read !== undefined ? { read: sections.read } : {}),
		sectionsDone: sections.done,
		sectionsTotal: sections.total,
		exercisesDone: progress.exercises.filter((exercise) => exercise.status !== "todo").length,
		exercisesToReview: progress.exercises.filter((exercise) => exercise.status === "review").length,
		exercisesTotal: progress.exercises.length,
	};
}

// ─── exercises ───────────────────────────────────────────────────────────────

/** Folded words that head an exercise ("Ex." only with its dot). */
const EXERCISE_WORDS = new Set(["exercice", "exercise", "exo", "ex", "probleme", "problem", "aufgabe", "ubung", "ejercicio", "esercizio"]);
/** A capitalized word, an optional "n°", then a number: 3, 2.4, I.2.4, 1.a. */
const HEADING = /^([A-ZÀ-Þ][A-Za-zÀ-ÿ]*)(\.?)\s*(?:[Nn]\s?[°o]\.?\s*)?((?:[IVXLC]+|\d{1,4})(?:\.(?:\d{1,4}|[a-z]))*)(?=$|[\s.:)(\-–—*⋆★[])(.*)$/;
/** A line that opens the solutions: after it, an exercise heading already listed is its solution. */
const SOLUTIONS = /^(corrig[ée]s?|corrections?|solutions?|indications?|r[ée]ponses?|answers?|hints?|[ée]l[ée]ments de (correction|r[ée]ponse)s?)(\s+(des|aux|du|de la|of the|to the|to)\s+(exercices?|exercises?|td|feuille|problems?|probl[eè]mes?))?\s*[.:]?\s*$/i;
const CONTINUED = /^[([]?\s*(suite|fin|cont\.?|continued|continuation)\b/i;

/** A line as the heading detector reads it: Markdown marks and extraction faults gone. */
function cleanLine(line: string): string {
	return repairExtractedAccents(line).replace(/^\s*(?:#+\s+|\\#|[-•]\s+)/, "").replace(/\*\*|__/g, "").trim();
}

function clipTitle(text: string): string {
	const value = text.replace(/\s+/g, " ").trim();
	return value.length > BOOK_EXERCISE_TITLE_MAX_CHARS ? `${value.slice(0, BOOK_EXERCISE_TITLE_MAX_CHARS - 1).trimEnd()}…` : value;
}

/** What follows a label, as a title: a name in parentheses unwrapped, separators and markers dropped. */
function exerciseTitle(rest: string): string {
	let text = rest.replace(/\[\s*\d{3,}\s*\]/g, " ").replace(/[⋆★☆]+|\*+/g, " ").trim().replace(/^[.:\-–—]+\s*/, "").trim();
	if (text.startsWith("(")) {
		let depth = 0;
		for (let at = 0; at < text.length; at++) {
			if (text[at] === "(") depth++;
			else if (text[at] === ")" && --depth === 0) { if (at > 1) text = text.slice(1, at); break; }
		}
	}
	return clipTitle(text.replace(/\s*[.:]\s*$/, ""));
}

/** The exercise a line heads ("Exercice 3 : Distance ultramétrique"), or null. */
export function exerciseHeading(line: string): { label: string; title: string } | null {
	const text = cleanLine(line);
	const match = HEADING.exec(text);
	if (!match) return null;
	const [, word = "", dot = "", number = "", rest = ""] = match;
	const folded = foldText(word);
	if (!EXERCISE_WORDS.has(folded) || (folded === "ex" && !dot)) return null;
	// "Exercice 3, on a vu…" carries on a sentence; "Exercice 3 (suite)" carries on an exercise.
	if (/^\s*,/.test(rest) || CONTINUED.test(rest.replace(/^[\s.:\-–—]+/, ""))) return null;
	const name = `${word.charAt(0).toUpperCase()}${word.slice(1).toLowerCase()}${dot}`;
	return { label: `${name} ${number}`.slice(0, BOOK_EXERCISE_LABEL_MAX_CHARS), title: exerciseTitle(rest) };
}

const ROMAN_VALUES: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 };

function romanValue(numeral: string): number {
	let total = 0;
	for (let at = 0; at < numeral.length; at++) {
		const value = ROMAN_VALUES[numeral[at]!] ?? 0;
		total += value < (ROMAN_VALUES[numeral[at + 1] ?? ""] ?? 0) ? -value : value;
	}
	return total;
}

/** A label folded for comparing and for ids, roman numbers as digits, so an exam's
 *  "Exercice II" and its correction's "Exercice 2" are one: "Exercice I.2.4" → "exercice_1_2_4". */
export function exerciseLabelKey(label: string): string {
	const folded = label.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
	const [word = "", ...number] = folded.split("_");
	return [word, ...number.map((part) => /^[ivxlc]+$/.test(part) ? String(romanValue(part)) : part)].join("_").slice(0, 48) || "_";
}

/** The number part of a label, for a small marker: "Exercice I.2.4" → "I.2.4". */
export function exerciseNumber(label: string): string {
	const space = label.lastIndexOf(" ");
	return space >= 0 ? label.slice(space + 1) : label;
}

export interface FoundExercise {
	id: string;
	label: string;
	title: string;
	page: number;
}

/**
 * The exercises a text heads, in reading order (pages: index 0 = page 1). The contents pages
 * are skipped, and a label met twice on one page counts once. After a solutions heading
 * ("Correction", "Solutions", "Indications"), a label already listed is the solution of that
 * exercise, until each listed one has had its solution: past that, the same label is a new
 * exercise (the next exam paper, the next chapter's numbering). Ids are the label and its
 * occurrence, so a new search finds the same ids.
 */
export function findExercises(pages: readonly string[]): FoundExercise[] {
	const skip = new Set(findContentsPages(pages));
	const found: FoundExercise[] = [];
	const occurrences = new Map<string, number>();
	const solved = new Map<string, number>();
	let inSolutions = false;
	pages.forEach((text, index) => {
		if (skip.has(index + 1) || found.length >= BOOK_EXERCISES_MAX) return;
		const lines = text.split("\n").map(cleanLine).filter(Boolean);
		const onPage = new Set<string>();
		lines.forEach((line, at) => {
			if (found.length >= BOOK_EXERCISES_MAX) return;
			if (line.length <= 60 && /^[A-ZÀ-Þ]/.test(line) && SOLUTIONS.test(line)) { inSolutions = true; return; }
			const heading = exerciseHeading(line);
			if (!heading) return;
			const key = exerciseLabelKey(heading.label);
			if (onPage.has(key)) return;
			if (inSolutions && (solved.get(key) ?? 0) < (occurrences.get(key) ?? 0)) { solved.set(key, (solved.get(key) ?? 0) + 1); return; }
			inSolutions = false;
			onPage.add(key);
			const count = (occurrences.get(key) ?? 0) + 1;
			occurrences.set(key, count);
			// A heading on a line of its own: its statement starts on the next line.
			const next = lines[at + 1];
			const title = heading.title || (next && !exerciseHeading(next) ? clipTitle(next) : "");
			found.push({ id: `x-${key}-${count}`, label: heading.label, title, page: index + 1 });
		});
	});
	return found;
}

/** In page order; on one page, as found, then those added by hand. */
function byPage(exercises: BookExercise[]): BookExercise[] {
	return exercises.map((exercise, index) => ({ exercise, index }))
		.sort((a, b) => a.exercise.page - b.exercise.page || Number(a.exercise.added === true) - Number(b.exercise.added === true) || a.index - b.index)
		.map(({ exercise }) => exercise);
}

/** A new search of the text, over what the learner has marked: statuses follow ids, removed
 *  ones stay out, and an exercise no longer found is kept if it was added by hand or marked. */
export function mergeExercises(previous: readonly BookExercise[], found: readonly FoundExercise[], dismissed: readonly string[]): BookExercise[] {
	const before = new Map(previous.map((exercise) => [exercise.id, exercise]));
	const removed = new Set(dismissed);
	const merged: BookExercise[] = [];
	const ids = new Set<string>();
	for (const exercise of found) {
		if (removed.has(exercise.id) || ids.has(exercise.id)) continue;
		const old = before.get(exercise.id);
		merged.push(old ? { ...old, label: exercise.label, title: exercise.title, page: exercise.page } : { ...exercise, status: "todo" });
		ids.add(exercise.id);
	}
	for (const exercise of previous) if (!ids.has(exercise.id) && (exercise.added || exercise.status !== "todo")) merged.push(exercise);
	return byPage(merged).slice(0, BOOK_EXERCISES_MAX);
}

/** An exercise added by hand joins the list at its page. */
export function insertExercise(exercises: readonly BookExercise[], exercise: BookExercise): BookExercise[] {
	return byPage([...exercises, exercise]);
}

// ─── ids and input ───────────────────────────────────────────────────────────

const FOUND_ID_RE = /^x-[a-z0-9_]{1,48}-\d{1,4}$/;
const ADDED_ID_RE = /^bx_[a-z0-9]{1,16}_[a-f0-9]{8}$/;

export function isBookExerciseId(value: unknown): value is string {
	return typeof value === "string" && (FOUND_ID_RE.test(value) || ADDED_ID_RE.test(value));
}

export function newBookExerciseId(): string {
	return `bx_${Date.now().toString(36)}_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

export function isBookExerciseStatus(value: unknown): value is BookExerciseStatus {
	return typeof value === "string" && (BOOK_EXERCISE_STATUSES as readonly string[]).includes(value);
}

/** The next status when the learner clicks an exercise's box on the page. */
export function nextExerciseStatus(status: BookExerciseStatus): BookExerciseStatus {
	return status === "todo" ? "done" : status === "done" ? "review" : "todo";
}

/** PATCH /api/books/:id/progress: the finished sections, all of them. */
export function parseBookSectionsUpdate(raw: unknown): { sections: string[] } {
	if (!raw || typeof raw !== "object") throw new BookInputError("body must be an object");
	const sections = (raw as Record<string, unknown>).sections;
	if (!Array.isArray(sections) || sections.length > SECTION_KEYS_MAX) throw new BookInputError("sections must be a list of section keys");
	if (!sections.every((key) => typeof key === "string" && key.startsWith("/") && key.length <= SECTION_KEY_MAX_CHARS)) throw new BookInputError("sections must be a list of section keys");
	return { sections: [...new Set(sections as string[])] };
}

/** POST /api/books/:id/progress/exercises: an exercise the text search missed. */
export function parseBookExerciseInput(raw: unknown): { label: string; page: number } {
	if (!raw || typeof raw !== "object") throw new BookInputError("body must be an object");
	const body = raw as Record<string, unknown>;
	const label = typeof body.label === "string" ? body.label.replace(/\s+/g, " ").trim() : "";
	if (!label) throw new BookInputError("An exercise needs a name.");
	if (label.length > BOOK_EXERCISE_LABEL_MAX_CHARS) throw new BookInputError(`An exercise's name is at most ${BOOK_EXERCISE_LABEL_MAX_CHARS} characters.`);
	if (typeof body.page !== "number" || !Number.isSafeInteger(body.page) || body.page < 1 || body.page > 1_000_000) throw new BookInputError("page must be a positive integer");
	return { label, page: body.page };
}

/** PATCH /api/books/:id/progress/exercises/:exerciseId. */
export function parseBookExerciseUpdate(raw: unknown): { status: BookExerciseStatus } {
	if (!raw || typeof raw !== "object") throw new BookInputError("body must be an object");
	const status = (raw as Record<string, unknown>).status;
	if (!isBookExerciseStatus(status)) throw new BookInputError(`status must be one of ${BOOK_EXERCISE_STATUSES.join(", ")}`);
	return { status };
}

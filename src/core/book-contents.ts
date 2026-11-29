/**
 * A BOOK'S CONTENTS read from its printed contents page (books wave). Many
 * PDFs print a table of contents but carry no bookmarks, so the reader has
 * nothing to show. The service finds the contents pages in the extracted
 * text, has the model (or, without one, the line parser here) list the
 * entries, and maps each printed page number to the PDF page that carries it.
 *
 * Everything here is pure: pages are the extracted text, index 0 = page 1.
 */

/** One line of the contents, ready for the reader. */
export interface BookContentsEntry {
	title: string;
	/** 0 for parts and chapters, 1 for their sections, and so on. */
	depth: number;
	/** The page number as printed in the contents ("12", "xiv"), or "". */
	label: string;
	/** The PDF page (1-based) the entry points to; absent when it could not be placed. */
	page?: number;
}

/** Stored on the book record once built. */
export interface BookContents {
	entries: BookContentsEntry[];
	/** The PDF pages the contents were read from. */
	fromPages: number[];
	/** Who listed the entries: the model, or the line parser. */
	by: "model" | "text";
	builtAt: string;
}

/** An entry as listed, before its page is placed. */
export type ListedContentsEntry = Omit<BookContentsEntry, "page">;

export const CONTENTS_SEARCH_PAGES = 40;
export const CONTENTS_MAX_PAGES = 12;
export const CONTENTS_MAX_ENTRIES = 600;
export const CONTENTS_TITLE_MAX_CHARS = 200;
/** The most text sent to the model in one call. */
export const CONTENTS_MAX_CHARS = 40_000;

const HEADINGS = ["contents", "tableofcontents", "tabledesmatieres", "sommaire", "inhaltsverzeichnis", "inhalt", "indice", "indicegeneral", "contenido", "contenidos", "sumario", "sommario"];
const ROMAN = /^[ivxlcdm]{1,8}$/;
const LEADER = /(?:\.\s*){3,}|…|_{3,}/;

/** Lowercase letters and digits only, accents dropped: for comparing text, never for showing it. */
export function foldText(text: string): string {
	return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

const COMBINING: Record<string, string> = { "´": "́", "`": "̀", "ˆ": "̂", "¨": "̈", "˜": "̃" };

/** Mend what a LaTeX font loses on extraction: accents ("d´efinition" → "définition", "c¸a" → "ça")
 *  and the "ff" ligature, which comes out as "↵" ("di↵érentiel" → "différentiel"). */
export function repairExtractedAccents(text: string): string {
	return text
		.replace(/↵/g, "ff")
		.replace(/([´`ˆ¨˜])\s?([A-Za-zı])/g, (_match, mark: string, letter: string) => `${letter === "ı" ? "i" : letter}${COMBINING[mark]}`)
		.replace(/([cC])¸/g, "$1̧")
		.normalize("NFC");
}

function lines(text: string): string[] {
	return text.split("\n").map((line) => line.replace(/^#+\s*/, "").trim()).filter(Boolean);
}

/** A contents line: a title, a run of leader dots or spaces, then a page number. */
function contentsLine(line: string): { title: string; label: string } | null {
	const match = /^(.*?\S)\s*(?:(?:\.\s*){2,}|…+|_{3,}|\s)\s*(\d{1,4}|[ivxlcdm]{1,8})$/.exec(line);
	if (!match) return null;
	const title = (match[1] ?? "").replace(/(?:\s*\.)+$/, "").trim();
	return /[A-Za-zÀ-ÿ]/.test(title) ? { title, label: match[2] ?? "" } : null;
}

function isHeading(line: string): boolean {
	const folded = foldText(line);
	return HEADINGS.includes(folded) || HEADINGS.some((heading) => folded === `${heading}s`);
}

/** How much of a page reads like contents: its lines, and those ending in a page number. */
function contentsShare(text: string): { lines: number; entries: number; leaders: number } {
	const all = lines(text);
	let entries = 0;
	let leaders = 0;
	for (const line of all) {
		if (!contentsLine(line)) continue;
		entries++;
		if (LEADER.test(line)) leaders++;
	}
	return { lines: all.length, entries, leaders };
}

function looksLikeContents(text: string, strict: boolean): boolean {
	const share = contentsShare(text);
	if (share.lines < 4 || share.entries < 3) return false;
	const ratio = share.entries / share.lines;
	// Without a heading, a page of formulas can end lines in numbers too: ask for leaders.
	return strict ? ratio >= 0.6 && share.leaders >= share.entries / 2 : ratio >= 0.4;
}

/**
 * The PDF pages that hold the printed contents, in order, or [] when none is
 * found. Looks in the first pages for a page headed "Contents", "Table des
 * matières" or the like (in its first lines), then takes the pages that
 * follow while they still read like contents. Without such a heading, the
 * first run of pages made mostly of dotted contents lines.
 */
export function findContentsPages(pages: readonly string[]): number[] {
	const limit = Math.min(pages.length, CONTENTS_SEARCH_PAGES);
	const run = (start: number, strict: boolean): number[] => {
		const found = [start + 1];
		for (let index = start + 1; index < limit && found.length < CONTENTS_MAX_PAGES; index++) {
			if (!looksLikeContents(pages[index] ?? "", strict)) break;
			found.push(index + 1);
		}
		return found;
	};
	for (let index = 0; index < limit; index++) {
		const head = lines(pages[index] ?? "").slice(0, 3);
		if (head.some(isHeading) && contentsShare(pages[index] ?? "").entries >= 3) return run(index, false);
	}
	for (let index = 0; index < limit; index++) {
		if (looksLikeContents(pages[index] ?? "", true)) return run(index, true);
	}
	return [];
}

/** The contents pages as one text, accents mended, each page marked; capped for one model call. */
export function contentsText(pages: readonly string[], fromPages: readonly number[]): string {
	const text = fromPages.map((page) => `--- PDF page ${page} ---\n${repairExtractedAccents(pages[page - 1] ?? "")}`).join("\n\n");
	return text.length > CONTENTS_MAX_CHARS ? text.slice(0, CONTENTS_MAX_CHARS) : text;
}

/** The depth a numbering gives: "I", "3", "Chapter 2" → 0; "I.2", "3.1" → 1; "I.2.4" → 2. */
function depthOf(title: string): number {
	if (/^(?:part|partie|chapter|chapitre|teil|kapitel|cap[ií]tulo)\b/i.test(title)) return 0;
	const numbering = /^((?:\d+|[IVXLC]+|[A-Z])(?:\.(?:\d+|[A-Z]))*)\.?\s/.exec(title);
	if (!numbering) return 0;
	return Math.min((numbering[1] ?? "").split(".").length - 1, 4);
}

/** The line parser, used when no model is available: one entry per contents line. */
export function parseContentsText(pages: readonly string[], fromPages: readonly number[]): ListedContentsEntry[] {
	const out: ListedContentsEntry[] = [];
	for (const page of fromPages) {
		for (const raw of lines(repairExtractedAccents(pages[page - 1] ?? ""))) {
			if (isHeading(raw)) continue;
			const line = contentsLine(raw);
			if (!line) continue;
			// A running header ("ii TABLE DES MATIÈRES") is not an entry.
			if (isHeading(line.title.replace(/^(?:\d+|[ivxlcdm]+)\s+/i, ""))) continue;
			out.push({ title: line.title.replace(/\s+/g, " ").slice(0, CONTENTS_TITLE_MAX_CHARS), depth: depthOf(line.title), label: line.label.toLowerCase() });
			if (out.length >= CONTENTS_MAX_ENTRIES) return out;
		}
	}
	return out;
}

/**
 * The model's list, validated: model output is never trusted as is. Null when
 * it is not a list of entries, or when most of its page numbers do not occur
 * in the contents text (an invented list).
 */
export function sanitizeContentsReply(raw: unknown, sourceText: string): ListedContentsEntry[] | null {
	const list = raw && typeof raw === "object" ? (raw as { entries?: unknown }).entries : undefined;
	if (!Array.isArray(list)) return null;
	const out: ListedContentsEntry[] = [];
	for (const item of list.slice(0, CONTENTS_MAX_ENTRIES)) {
		if (!item || typeof item !== "object") continue;
		const { title, level, page } = item as Record<string, unknown>;
		if (typeof title !== "string") continue;
		const clean = title.replace(/\s+/g, " ").trim().slice(0, CONTENTS_TITLE_MAX_CHARS);
		if (!clean) continue;
		const depth = typeof level === "number" && Number.isInteger(level) ? Math.max(0, Math.min(level, 4)) : 0;
		const label = typeof page === "number" && Number.isInteger(page) ? String(page) : typeof page === "string" ? page.trim().toLowerCase() : "";
		out.push({ title: clean, depth, label: /^\d{1,4}$/.test(label) || ROMAN.test(label) ? label : "" });
	}
	const numbers = new Set(sourceText.toLowerCase().match(/\b(?:\d{1,4}|[ivxlcdm]{1,8})\b/g) ?? []);
	const labelled = out.filter((entry) => entry.label);
	if (labelled.length > 0 && labelled.filter((entry) => numbers.has(entry.label)).length < labelled.length / 2) return null;
	return out;
}

function romanValue(text: string): number | null {
	if (!ROMAN.test(text)) return null;
	const values: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
	let total = 0;
	for (let index = 0; index < text.length; index++) {
		const value = values[text[index] ?? ""] ?? 0;
		const next = values[text[index + 1] ?? ""] ?? 0;
		total += value < next ? -value : value;
	}
	return total > 0 ? total : null;
}

type Printed = { kind: "arabic" | "roman"; value: number };

function printedOf(label: string): Printed | null {
	if (/^\d{1,4}$/.test(label)) return { kind: "arabic", value: Number(label) };
	const roman = romanValue(label);
	return roman ? { kind: "roman", value: roman } : null;
}

/** The page numbers a page's first and last lines show: "6 CHAPITRE I", "… 7", "ii TABLE…". */
function numbersOnPage(text: string): Printed[] {
	const all = lines(text);
	const ends = [all[0], all[all.length - 1]].filter((line): line is string => line !== undefined);
	const found: Printed[] = [];
	for (const line of ends) {
		const lead = /^(\d{1,4})(?:\s|$)/.exec(line)?.[1];
		const trail = /(?:^|\s)(\d{1,4})$/.exec(line)?.[1];
		for (const number of [lead, trail]) if (number) found.push({ kind: "arabic", value: Number(number) });
		// Roman page numbers are lowercase; "CHAPITRE I" is a title, not a page.
		const romanLead = /^([ivxlcdm]{1,8})(?:\s|$)/.exec(line)?.[1];
		const romanTrail = /(?:^|\s)([ivxlcdm]{1,8})$/.exec(line)?.[1];
		for (const number of [romanLead, romanTrail]) {
			const value = number ? romanValue(number) : null;
			if (value) found.push({ kind: "roman", value });
		}
	}
	return found;
}

/**
 * Printed page → PDF page, read from the running headers and footers. A page
 * number counts only when a nearby page agrees on the same shift, so a
 * stray number in a formula does not.
 */
export function printedPageMap(pages: readonly string[]): Map<string, number> {
	const shifts = pages.map((text, index) => numbersOnPage(text).map((printed) => ({ ...printed, shift: index + 1 - printed.value })));
	const map = new Map<string, number>();
	shifts.forEach((candidates, index) => {
		for (const candidate of candidates) {
			const agreed = [-4, -3, -2, -1, 1, 2, 3, 4].some((step) =>
				shifts[index + step]?.some((other) => other.kind === candidate.kind && other.shift === candidate.shift));
			const key = `${candidate.kind}:${candidate.value}`;
			if (agreed && !map.has(key)) map.set(key, index + 1);
		}
	});
	return map;
}

/** The shift (PDF page − printed page) that puts the most titles on their page, past the contents
 *  pages (which hold every title); null when none does. */
function shiftFromTitles(entries: readonly ListedContentsEntry[], pages: readonly string[], contentsEnd: number): number | null {
	const folded = pages.map(foldText);
	const probes = entries.flatMap((entry) => {
		const printed = printedOf(entry.label);
		const key = foldText(entry.title.replace(/^(?:\S+\.)*\S*\d\S*\s+|^[IVXLC]+\s+/, "")).slice(0, 18);
		return printed?.kind === "arabic" && key.length >= 6 ? [{ value: printed.value, key }] : [];
	});
	let best: { shift: number; hits: number } | null = null;
	for (let shift = -10; shift <= 80; shift++) {
		let hits = 0;
		for (const probe of probes) {
			const page = probe.value + shift;
			if (page > contentsEnd && folded[page - 1]?.includes(probe.key)) hits++;
		}
		if (hits > (best?.hits ?? 0)) best = { shift, hits };
	}
	return best && best.hits >= Math.min(2, probes.length) ? best.shift : null;
}

/** Place each entry on its PDF page: from the page numbers printed on the pages, else from where the
 *  titles appear. `contentsEnd` is the last contents page. */
export function placeContentsEntries(entries: readonly ListedContentsEntry[], pages: readonly string[], pageCount = pages.length, contentsEnd = 0): BookContentsEntry[] {
	const map = printedPageMap(pages);
	const known = [...map.entries()].map(([key, page]) => {
		const [kind, value] = key.split(":");
		return { kind, value: Number(value), page };
	});
	let titleShift: number | null | undefined;
	return entries.map((entry) => {
		const printed = printedOf(entry.label);
		let page: number | undefined;
		if (printed) {
			page = map.get(`${printed.kind}:${printed.value}`);
			if (page === undefined) {
				// The nearest page whose number is known, moved by the difference.
				let nearest: (typeof known)[number] | undefined;
				for (const candidate of known) {
					if (candidate.kind !== printed.kind) continue;
					if (!nearest || Math.abs(candidate.value - printed.value) < Math.abs(nearest.value - printed.value)) nearest = candidate;
				}
				if (nearest) page = nearest.page + printed.value - nearest.value;
				else if (printed.kind === "arabic") {
					titleShift ??= shiftFromTitles(entries, pages, contentsEnd);
					if (titleShift !== null) page = printed.value + titleShift;
				}
			}
		}
		return { ...entry, ...(page !== undefined && page >= 1 && page <= pageCount ? { page } : {}) };
	});
}

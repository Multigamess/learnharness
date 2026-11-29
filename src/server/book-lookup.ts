/**
 * The rest of a book, for the reading companion (books wave): text search,
 * page text and page pictures over the PDF a book record points at.
 *
 * Extracting a whole book's text takes seconds on a long PDF, so it is done
 * once per file version: kept in memory for the process and in the book's
 * folder across restarts, keyed by the file's size and modification time.
 * A scanned book has no text to search; the companion is told so and can
 * still look at pages.
 */
import * as fs from "node:fs";
import type { BookStore } from "../core/ports.ts";
import type { BookRecord } from "../core/books.ts";
import type { BookContentsEntry } from "../core/book-contents.ts";
import { flattenOutline } from "../core/book-progress.ts";
import type { BookLookup } from "../agent/book-reader.ts";
import { processImage } from "../agent/image-processing/index.ts";
import type { PiEngine } from "../agent/models.ts";
import { getHeadless } from "../agent/subagents/headless.ts";
import { documentToMarkdown } from "../agent/subagents/pdf-markdown.ts";
import { openPdfBytes } from "../agent/subagents/pdf-ops.ts";

/** Above this the whole file is not read into memory just to index its text. */
const MAX_TEXT_INDEX_BYTES = 256 * 1024 * 1024;
/** One read_pages result stays readable and affordable. */
const READ_CHARS_CAP = 24_000;
const VIEW_DPI = 130;

type Pages = string[] | { unavailable: string };
interface LookupGlobal { __lhBookText?: { ready: Map<string, { key: string; pages: string[] }>; loading: Map<string, Promise<Pages>> } }
/** One cache per process: route modules compile separately. */
const cache = ((globalThis as typeof globalThis & LookupGlobal).__lhBookText ??= { ready: new Map(), loading: new Map() });

async function extract(file: string): Promise<string[]> {
	const { doc, task } = await openPdfBytes(new Uint8Array(await fs.promises.readFile(file)));
	try {
		const texts: string[] = Array.from({ length: doc.numPages }, () => "");
		for (const page of await documentToMarkdown(doc)) if (page.kind === "text") texts[page.number - 1] = page.markdown;
		return texts;
	} finally {
		await task.destroy().catch(() => {});
	}
}

/** Every page's extracted text (index 0 = page 1), or why there is none. */
export async function bookPageTexts(book: BookRecord, store: BookStore): Promise<Pages> {
	let stat: fs.Stats;
	try {
		stat = fs.statSync(book.path);
	} catch {
		return { unavailable: "The PDF is no longer at its saved location, so the book cannot be searched." };
	}
	const key = `${stat.size}:${Math.round(stat.mtimeMs)}:${book.path}`;
	const ready = cache.ready.get(book.id);
	if (ready?.key === key) return ready.pages;
	const loading = cache.loading.get(`${book.id}\u0000${key}`);
	if (loading) return loading;
	const work = (async (): Promise<Pages> => {
		const saved = store.readTextCache(book.id);
		if (saved?.key === key) {
			cache.ready.set(book.id, saved);
			return saved.pages;
		}
		if (stat.size > MAX_TEXT_INDEX_BYTES) return { unavailable: "This PDF is too large to index for text search. Use view_pages to look at pages." };
		try {
			const pages = await extract(book.path);
			cache.ready.set(book.id, { key, pages });
			try { store.writeTextCache(book.id, { key, pages }); } catch { /* the in-memory copy still serves this run */ }
			return pages;
		} catch {
			return { unavailable: "The book's text could not be extracted. Use view_pages to look at pages." };
		}
	})().finally(() => cache.loading.delete(`${book.id}\u0000${key}`));
	cache.loading.set(`${book.id}\u0000${key}`, work);
	return work;
}

/** Whether the PDF carries its own bookmarks; false when it cannot be opened. */
export async function bookHasOutline(book: BookRecord): Promise<boolean> {
	try {
		if (fs.statSync(book.path).size > MAX_TEXT_INDEX_BYTES) return false;
		const { doc, task } = await openPdfBytes(new Uint8Array(await fs.promises.readFile(book.path)));
		try {
			const outline = await doc.getOutline();
			return Array.isArray(outline) && outline.length > 0;
		} finally {
			await task.destroy().catch(() => {});
		}
	} catch {
		return false;
	}
}

/** The PDF's own bookmarks, flattened as the reader flattens them, each with its page when its
 *  destination resolves; [] for a PDF without any or one too large to read whole. Throws when the
 *  file cannot be opened. */
export async function bookOutlineEntries(book: BookRecord): Promise<BookContentsEntry[]> {
	if (fs.statSync(book.path).size > MAX_TEXT_INDEX_BYTES) return [];
	const { doc, task } = await openPdfBytes(new Uint8Array(await fs.promises.readFile(book.path)));
	try {
		const entries: BookContentsEntry[] = [];
		for (const { title, dest, depth } of flattenOutline(await doc.getOutline().catch(() => null))) {
			let page: number | undefined;
			try {
				const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
				const target = Array.isArray(explicit) ? explicit[0] as unknown : undefined;
				if (typeof target === "number" && Number.isInteger(target) && target >= 0 && target < doc.numPages) page = target + 1;
				else if (target && typeof target === "object") page = (await doc.getPageIndex(target as Parameters<typeof doc.getPageIndex>[0])) + 1;
			} catch { /* listed without a page */ }
			entries.push({ title, depth, label: "", ...(page !== undefined ? { page } : {}) });
		}
		return entries;
	} finally {
		await task.destroy().catch(() => {});
	}
}

/** The companion's window onto the rest of the book. */
export function createBookLookup(book: BookRecord, store: BookStore, engine: Pick<PiEngine, "model">, pageCount: number): BookLookup {
	return {
		pageCount,
		async search(query) {
			const pages = await bookPageTexts(book, store);
			if (!Array.isArray(pages)) return pages;
			if (pages.every((text) => !text.trim())) return { unavailable: "This PDF has no searchable text (it looks like a scan). Use view_pages to look at pages." };
			const needle = query.toLowerCase();
			const hits: { page: number; context: string }[] = [];
			let total = 0;
			pages.forEach((text, index) => {
				const lines = text.split("\n");
				lines.forEach((line, at) => {
					if (!line.toLowerCase().includes(needle)) return;
					total++;
					if (hits.length >= 60) return;
					const context = [lines[at - 1], `>>> ${line}`, lines[at + 1]].filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "").join("\n");
					hits.push({ page: index + 1, context });
				});
			});
			return { hits, total };
		},
		async text(wanted) {
			const pages = await bookPageTexts(book, store);
			if (!Array.isArray(pages)) return pages.unavailable;
			const body = wanted.map((page) => `--- PDF page ${page} ---\n${pages[page - 1]?.trim() || "(no extractable text on this page: use view_pages)"}`).join("\n\n");
			return body.length > READ_CHARS_CAP ? `${body.slice(0, READ_CHARS_CAP)}\n\n[Truncated: ask for fewer pages at a time.]` : body;
		},
		async images(wanted) {
			const rendered = await getHeadless().renderPdfPages(book.path, [...wanted], { dpi: VIEW_DPI });
			const out: { page: number; data: string; mimeType: string }[] = [];
			for (const page of rendered) {
				const image = await processImage(page.png, "image/png", { resizeOptions: engine.model.inputLimits?.images?.resize });
				if (image.ok) out.push({ page: page.page, data: image.data, mimeType: image.mimeType });
			}
			return out;
		},
	};
}

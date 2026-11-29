/**
 * The LIBRARY service (books wave): books referenced by path, the PDF byte
 * route the in-app reader loads from, and the pinned question threads.
 *
 * A thread's answer is a server-owned run, the side-question lifecycle:
 * the ask response streams NDJSON, closing or reloading the view detaches
 * without stopping the call, Stop keeps the partial reply, and the settled
 * answer is saved to the book record. One run per thread; different threads
 * answer independently.
 *
 * A book keeps its own copy of the PDF by default, or only points at the
 * learner's file. Either way the learner's path passes the learner-file guard
 * (sensitive locations refused, optional allowed-folder policy honored) and
 * the file must begin with a PDF header. A PDF can also arrive from the
 * browser in pieces; it then becomes the book's copy.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import type { BookStore } from "../core/ports.ts";
import {
	BOOK_ENTRY_FIRST_INTERVAL_DAYS, BOOK_FINGERPRINT_BYTES, bookContextBlock, bookEntryName, bookThreadAwaitsAnswer, bookThreadPreamble, bookTitleFromPath, CURRENT_BOOK_VERSION,
	isBookEntryId, isEntryDue, newBookEntryId, nextEntrySchedule, sanitizeBookEntryDescription,
	BOOK_NOTE_MAX_IMAGES, isBookNoteId, newBookNoteId, type BookNote, type BookNoteUpdate, type BookRegion,
	type BookEntry, type BookEntryInput, type BookEntryRating, type BookEntryUpdate,
	isBookHighlightId, isBookId, isBookImageId, isBookThreadId, newBookHighlightId, newBookId, newBookMessageId, newBookThreadId, parseByteRange,
	type BookAddInput, type BookAskInput, type BookDetail, type BookFingerprint, type BookHighlight, type BookHighlightColor, type BookUploadInput,
	type BookHighlightInput, type BookImageInput, type BookRecord,
	type BookSummary, type BookThread, type BookThreadMessage, type BookUpdateInput,
} from "../core/books.ts";
import {
	contentsText, findContentsPages, parseContentsText, placeContentsEntries, sanitizeContentsReply,
	type BookContents, type BookContentsEntry, type ListedContentsEntry,
} from "../core/book-contents.ts";
import {
	BOOK_EXERCISES_MAX, bookProgressSummary, bookSections, emptyBookProgress, findExercises, insertExercise, isBookExerciseId, mergeExercises, newBookExerciseId,
	type BookExercise, type BookExerciseStatus, type BookProgress, type BookProgressDetail,
} from "../core/book-progress.ts";
import { resolveSlot } from "../core/settings-resolution.ts";
import type { Locale } from "../core/i18n.ts";
import { modelsNotConfigured, providerKeyMissing as providerKeyMissingEnvelope } from "../core/settings.ts";
import { composeBookReaderInstructions, describeBookEntry, listBookContents, streamBookAnswer, type BookLookup, type BookModelImage, type BookModelTurn } from "../agent/book-reader.ts";
import { bookHasOutline, bookOutlineEntries, bookPageTexts, createBookLookup } from "./book-lookup.ts";
import { detectSupportedImageMimeType, processImage } from "../agent/image-processing/index.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { resolveSourcePath } from "../agent/tools/fs-shared.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";

export type BookStreamEvent =
	| { type: "thread"; thread: BookThread }
	| { type: "text"; text: string }
	/** The companion is consulting the rest of the book ("Reading page 12"). */
	| { type: "activity"; text: string }
	| { type: "done"; thread: BookThread }
	| { type: "error"; error: string };

export interface BookServiceDeps {
	bookStore: BookStore;
	engineFor: () => Promise<PiEngine | Response>;
	/** `lookup`: the companion can consult the rest of the book on this call. */
	instructions: (lookup: boolean) => string;
	/** The rest of the book for the companion; null = answer from the page alone.
	 *  Defaults to the PDF at the book's saved path. */
	lookupFor?: (book: BookRecord, engine: PiEngine) => Promise<BookLookup | null>;
	/** Read a saved region and describe it (kind, label, title, statement). The
	 *  result is validated before use; a throw just leaves the entry untitled. */
	describeEntry?: (engine: PiEngine, image: { data: string; mimeType: string }) => Promise<unknown>;
	/** Checked canonical location for a learner-supplied path; throws to refuse. */
	resolvePath?: (input: string) => string;
	/** The interface language, for what the model writes with no words of the learner's to follow. */
	locale?: () => Locale;
	/** The model that lists a printed table of contents (the Cheap slot); a Response when there is none. */
	contentsEngineFor?: () => Promise<PiEngine | Response>;
	/** List a table of contents from its text; the result is validated before use. */
	listContents?: (engine: PiEngine, text: string) => Promise<unknown>;
	/** Whether the PDF carries its own bookmarks. Defaults to opening it. */
	hasOutline?: (book: BookRecord) => Promise<boolean>;
	/** Read the contents of each new book without bookmarks as soon as it is added. */
	autoContents?: boolean;
	/** The PDF's bookmarks with their pages, for counting progress. Defaults to opening it. */
	readOutline?: (book: BookRecord) => Promise<BookContentsEntry[]>;
	/** Read each new book's bookmarks and look for its exercises as soon as it is added. */
	autoProgress?: boolean;
}

type ContentsOutcome = { ok: true; contents: BookContents } | { ok: false; status: number; error: string };

interface BookRun {
	controller: AbortController;
	text: string;
	answerId: string;
	operationId?: string;
	listeners: Set<(event: BookStreamEvent) => void>;
	settled: Promise<void>;
}

export interface BookService {
	list(): BookSummary[];
	get(id: string): BookDetail | null;
	add(input: BookAddInput): Response;
	update(id: string, input: BookUpdateInput): Response;
	/** One piece of a PDF sent by the browser; the last piece creates the book. */
	upload(input: BookUploadInput, bytes: Uint8Array): Response;
	remove(id: string): boolean;
	file(id: string, request: Request): Response;
	image(id: string, imageId: string): Response;
	ask(id: string, input: BookAskInput): Promise<Response>;
	stop(id: string, threadId: string): boolean;
	deleteThread(id: string, threadId: string): Response;
	addHighlight(id: string, input: BookHighlightInput): Response;
	updateHighlight(id: string, highlightId: string, color: BookHighlightColor): Response;
	deleteHighlight(id: string, highlightId: string): Response;
	/** Save a region to the theorem bank; the model titles and transcribes it when it can. */
	addEntry(id: string, input: BookEntryInput): Promise<Response>;
	updateEntry(id: string, entryId: string, input: BookEntryUpdate): Response;
	deleteEntry(id: string, entryId: string): Response;
	/** Record the learner's verdict on a recall and reschedule the entry. */
	reviewEntry(id: string, entryId: string, review: { rating: BookEntryRating; threadId?: string }): Response;
	/** Pin a new, empty remark to a region. */
	addNote(id: string, input: { page: number; region: BookRegion }): Response;
	updateNote(id: string, noteId: string, input: BookNoteUpdate): Response;
	deleteNote(id: string, noteId: string): Response;
	/** Read the book's printed contents page into a clickable contents; kept on the record. `rebuild` reads it again. */
	buildContents(id: string, options?: { rebuild?: boolean }): Promise<Response>;
	/** The learner's progress and the sections it is counted over; the bookmarks and the exercises
	 *  are read from the PDF the first time. `findAgain` reads them again, the marks kept. */
	progress(id: string, options?: { findAgain?: boolean }): Promise<Response>;
	/** Replace the finished sections. */
	setSections(id: string, sections: string[]): Response;
	markExercise(id: string, exerciseId: string, status: BookExerciseStatus): Response;
	/** An exercise the text search missed. */
	addExercise(id: string, input: { label: string; page: number }): Response;
	/** Take an exercise off the list; one found in the text stays off when the text is searched again. */
	removeExercise(id: string, exerciseId: string): Response;
	/** Resolves when the thread's current answer, if any, has been saved. */
	settled(id: string, threadId: string): Promise<void>;
}

const encoder = new TextEncoder();
const runKey = (bookId: string, threadId: string) => `${bookId}\u0000${threadId}`;
const error = (message: string, status: number) => Response.json({ error: message }, { status });

/** A PDF may carry junk before its header, but the header must appear in
 *  the first 1024 bytes (the tolerance viewers have always applied). */
function hasPdfHeader(head: Uint8Array): boolean {
	return Buffer.from(head.subarray(0, 1024)).includes("%PDF-");
}

function readHead(file: string): Uint8Array {
	const fd = fs.openSync(file, "r");
	try {
		const buffer = Buffer.alloc(BOOK_FINGERPRINT_BYTES);
		const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
		return new Uint8Array(buffer.subarray(0, read));
	} finally {
		fs.closeSync(fd);
	}
}

class BookPathError extends Error {}

/** Guard, stat and fingerprint a learner-supplied PDF path. */
function inspectPdf(input: string, resolvePath: (input: string) => string): { path: string; fingerprint: BookFingerprint } {
	if (!path.isAbsolute(input)) throw new BookPathError("Give the PDF's full path, starting from the drive or root folder.");
	let resolved: string;
	try {
		resolved = resolvePath(input);
	} catch (err) {
		// The guard's refusals explain themselves; a bare filesystem error does not.
		const code = (err as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "ENOTDIR") throw new BookPathError("No file was found at that path.");
		throw new BookPathError(err instanceof Error && !code ? err.message : "This location cannot be opened.");
	}
	let stat: fs.Stats;
	try {
		stat = fs.statSync(resolved);
	} catch {
		throw new BookPathError("No file was found at that path.");
	}
	if (!stat.isFile()) throw new BookPathError("That path is a folder, not a PDF file.");
	if (stat.size === 0) throw new BookPathError("That file is empty.");
	let head: Uint8Array;
	try {
		head = readHead(resolved);
	} catch {
		throw new BookPathError("The file could not be read.");
	}
	if (!hasPdfHeader(head)) throw new BookPathError("That file is not a PDF.");
	return { path: resolved, fingerprint: { size: stat.size, head: createHash("sha256").update(head).digest("hex") } };
}

/** The PDF at the book's saved location, while that location is still the
 *  file's own canonical path. A path that now resolves somewhere else (a link
 *  swapped in after the book was added) counts as missing: pointing the book
 *  at a file again re-runs the learner-file guard. */
function locatePdf(book: BookRecord): fs.Stats | null {
	try {
		// The app's own copy is where the store says it is; only a learner's path can have been swapped.
		if (!book.copied && !samePath(fs.realpathSync.native(book.path), book.path)) return null;
		const stat = fs.statSync(book.path);
		return stat.isFile() ? stat : null;
	} catch {
		return null;
	}
}

function isAvailable(book: BookRecord): boolean {
	return locatePdf(book) !== null;
}

function samePath(a: string, b: string): boolean {
	return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function summarize(book: BookRecord): BookSummary {
	// A recall belongs to its bank entry, not to the questions, unless that entry is gone.
	const questions = book.threads.filter((thread) => thread.mode !== "recall" || !(book.entries ?? []).some((entry) => entry.id === thread.entryId));
	return {
		id: book.id, title: book.title, path: book.path, addedAt: book.addedAt, threadCount: questions.length,
		highlightCount: book.highlights?.length ?? 0, available: isAvailable(book),
		entryCount: book.entries?.length ?? 0, dueCount: (book.entries ?? []).filter((entry) => isEntryDue(entry, new Date())).length,
		noteCount: book.notes?.length ?? 0,
		progress: bookProgressSummary(book),
		copied: book.copied === true,
		...(book.sourcePath !== undefined ? { sourcePath: book.sourcePath } : {}),
		...(book.courseId !== undefined ? { courseId: book.courseId } : {}),
		...(book.pageCount !== undefined ? { pageCount: book.pageCount } : {}),
		...(book.lastPage !== undefined ? { lastPage: book.lastPage } : {}),
		...(book.openedAt !== undefined ? { openedAt: book.openedAt } : {}),
	};
}

/** Decode and verify a captured image: the bytes must be what they claim. */
function decodeImage(image: BookImageInput): Uint8Array | null {
	const bytes = Buffer.from(image.data, "base64");
	if (!bytes.length || bytes.toString("base64") !== image.data) return null;
	const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
	const detected = detectSupportedImageMimeType(bytes) ?? (png ? "image/png" : null);
	return detected === image.mimeType ? new Uint8Array(bytes) : null;
}

function referencedImages(book: BookRecord): Set<string> {
	const keep = new Set<string>();
	for (const item of [...book.threads, ...(book.entries ?? [])]) {
		keep.add(item.cropImage);
		if (item.pageImage) keep.add(item.pageImage);
	}
	for (const note of book.notes ?? []) for (const image of note.images) keep.add(image);
	return keep;
}

export function createBookService(deps: BookServiceDeps): BookService {
	const store = deps.bookStore;
	const resolvePath = deps.resolvePath ?? ((input: string) => resolveSourcePath(input));
	const runs = new Map<string, BookRun>();
	const lookupFor = deps.lookupFor ?? (async (book: BookRecord, engine: PiEngine): Promise<BookLookup | null> => {
		if (!locatePdf(book)) return null;
		// The reader reports the page count when it opens the book; otherwise count from the text.
		let pageCount = book.pageCount;
		if (pageCount === undefined) {
			const pages = await bookPageTexts(book, store);
			if (!Array.isArray(pages)) return null;
			pageCount = pages.length;
		}
		return createBookLookup(book, store, engine, pageCount);
	});

	function list(): BookSummary[] {
		return store.listBooks().map(summarize)
			.sort((a, b) => (b.openedAt ?? b.addedAt).localeCompare(a.openedAt ?? a.addedAt));
	}

	function get(id: string): BookDetail | null {
		const book = store.getBook(id);
		if (!book) return null;
		const answering: Record<string, string> = {};
		for (const thread of book.threads) {
			const run = runs.get(runKey(id, thread.id));
			if (run) answering[thread.id] = run.text;
		}
		return { book, available: isAvailable(book), answering };
	}

	function add(input: BookAddInput): Response {
		let inspected: ReturnType<typeof inspectPdf>;
		try {
			inspected = inspectPdf(input.path, resolvePath);
		} catch (err) {
			if (err instanceof BookPathError) return error(err.message, 400);
			throw err;
		}
		// The same file added twice is the same book: by its location, or, when a copy is kept, by its content.
		const sameContent = (book: BookRecord) => book.fingerprint.size === inspected.fingerprint.size && book.fingerprint.head === inspected.fingerprint.head;
		const existing = store.listBooks().find((book) => samePath(book.path, inspected.path)
			|| (book.sourcePath !== undefined && samePath(book.sourcePath, inspected.path))
			|| (input.copy === true && book.copied === true && sameContent(book)));
		if (existing) {
			// Added from a course page: a book already in the library is filed there.
			const filed = input.courseId !== undefined && existing.courseId !== input.courseId
				? store.updateBook(existing.id, (book) => ({ ...book, courseId: input.courseId })) ?? existing
				: existing;
			return Response.json({ book: summarize(filed), existing: true });
		}
		const id = newBookId();
		if (input.copy) {
			try {
				store.importPdf(id, inspected.path);
			} catch (err) {
				console.error(`[book ${id}] copying the PDF failed:`, err);
				store.deleteBook(id);
				return error("The PDF could not be copied into the app. Check the free space on the disk.", 500);
			}
		}
		const book: BookRecord = {
			version: CURRENT_BOOK_VERSION, id, title: input.title ?? bookTitleFromPath(inspected.path),
			path: input.copy ? store.pdfPath(id) : inspected.path,
			...(input.copy ? { copied: true, sourcePath: inspected.path } : {}),
			fingerprint: inspected.fingerprint, addedAt: new Date().toISOString(), threads: [],
			...(input.courseId !== undefined ? { courseId: input.courseId } : {}),
		};
		store.saveBook(book);
		readContentsInBackground(id);
		readProgressInBackground(id);
		return Response.json({ book: summarize(book), existing: false }, { status: 201 });
	}

	function update(id: string, input: BookUpdateInput): Response {
		const current = store.getBook(id);
		if (!current) return error("Unknown book", 404);
		let relocated: ReturnType<typeof inspectPdf> | undefined;
		if (input.path !== undefined) {
			try {
				relocated = inspectPdf(input.path, resolvePath);
			} catch (err) {
				if (err instanceof BookPathError) return error(err.message, 400);
				throw err;
			}
		}
		const different = relocated !== undefined && (relocated.fingerprint.size !== current.fingerprint.size || relocated.fingerprint.head !== current.fingerprint.head);
		// Bringing the PDF into the app: from its new location when one is given, else from where it is.
		const adopt = (current.copied === true && relocated !== undefined) || (input.copy === true && !current.copied);
		if (adopt) {
			const from = relocated?.path ?? (locatePdf(current) ? current.path : null);
			if (from === null) return error("The PDF is no longer at its saved location. Locate it first.", 409);
			try {
				store.importPdf(id, from);
			} catch (err) {
				console.error(`[book ${id}] copying the PDF failed:`, err);
				return error("The PDF could not be copied into the app. Check the free space on the disk.", 500);
			}
		}
		const saved = store.updateBook(id, (current) => {
			// null takes the book out of its course: the key goes, it is not stored as null.
			const { courseId: filedUnder, ...rest } = current;
			const filed: BookRecord = input.courseId === undefined ? current : input.courseId === null ? rest : { ...rest, courseId: input.courseId };
			void filedUnder;
			// Another file: the contents and bookmarks read from the old one no longer apply, and
			// its exercises are looked for again (the marks are kept).
			const { contents: readFromOld, outline: bookmarksOfOld, ...unread } = filed;
			void readFromOld;
			void bookmarksOfOld;
			const book: BookRecord = !different ? filed : unread.progress ? { ...unread, progress: { ...unread.progress, foundAt: undefined } } : unread;
			return {
			...book,
			...(input.title !== undefined ? { title: input.title } : {}),
			...(relocated ? { path: relocated.path, fingerprint: relocated.fingerprint } : {}),
			...(adopt ? { copied: true, path: store.pdfPath(id), sourcePath: relocated?.path ?? current.sourcePath ?? current.path } : {}),
			...(input.lastPage !== undefined ? { lastPage: input.lastPage } : {}),
			...(input.pageCount !== undefined ? { pageCount: input.pageCount } : {}),
			...(input.opened ? { openedAt: new Date().toISOString() } : {}),
			};
		});
		if (!saved) return error("Unknown book", 404);
		return Response.json({
			book: summarize(saved),
			...(different ? { notice: "This file differs from the one originally added. Saved threads may no longer line up with its pages." } : {}),
		});
	}

	function upload(input: BookUploadInput, bytes: Uint8Array): Response {
		if (bytes.length === 0 || input.offset + bytes.length > input.total) return error("This piece does not fit the file being sent.", 400);
		let received: number;
		try {
			received = store.appendUpload(input.uploadId, input.offset, bytes);
		} catch {
			store.discardUpload(input.uploadId);
			return error("The upload got out of step. Add the file again.", 409);
		}
		if (received < input.total) return Response.json({ received });
		// The last piece: the file is whole. It must be a PDF, and it may be a book the library already has.
		const part = store.uploadPath(input.uploadId);
		let fingerprint: BookFingerprint;
		try {
			const head = readHead(part);
			if (!hasPdfHeader(head)) { store.discardUpload(input.uploadId); return error("That file is not a PDF.", 400); }
			fingerprint = { size: fs.statSync(part).size, head: createHash("sha256").update(head).digest("hex") };
		} catch {
			store.discardUpload(input.uploadId);
			return error("The file could not be read.", 500);
		}
		const existing = store.listBooks().find((book) => book.fingerprint.size === fingerprint.size && book.fingerprint.head === fingerprint.head);
		if (existing) {
			store.discardUpload(input.uploadId);
			const filed = input.courseId !== undefined && existing.courseId !== input.courseId
				? store.updateBook(existing.id, (book) => ({ ...book, courseId: input.courseId })) ?? existing
				: existing;
			return Response.json({ book: summarize(filed), existing: true });
		}
		const id = newBookId();
		try {
			store.adoptUpload(input.uploadId, id);
		} catch (err) {
			console.error(`[book ${id}] keeping the uploaded PDF failed:`, err);
			store.discardUpload(input.uploadId);
			store.deleteBook(id);
			return error("The PDF could not be kept in the app. Check the free space on the disk.", 500);
		}
		const book: BookRecord = {
			version: CURRENT_BOOK_VERSION, id, title: bookTitleFromPath(input.name), path: store.pdfPath(id), copied: true,
			fingerprint, addedAt: new Date().toISOString(), threads: [],
			...(input.courseId !== undefined ? { courseId: input.courseId } : {}),
		};
		store.saveBook(book);
		readContentsInBackground(id);
		readProgressInBackground(id);
		return Response.json({ book: summarize(book), existing: false }, { status: 201 });
	}

	// ── contents read from the printed contents page ───────────────────────
	const buildingContents = new Map<string, Promise<ContentsOutcome>>();
	const contentsEngineFor = deps.contentsEngineFor ?? (() => productionEngineFor("cheap"));
	const listContents = deps.listContents ?? ((engine: PiEngine, text: string) => listBookContents({ engine, text, signal: AbortSignal.timeout(120_000) }));
	const hasOutline = deps.hasOutline ?? bookHasOutline;

	async function readContents(id: string, onlyWithoutOutline: boolean): Promise<ContentsOutcome> {
		const book = store.getBook(id);
		if (!book) return { ok: false, status: 404, error: "Unknown book" };
		if (!locatePdf(book)) return { ok: false, status: 409, error: "The PDF is no longer at its saved location. Locate it first." };
		if (onlyWithoutOutline && await hasOutline(book)) return { ok: false, status: 409, error: "This PDF has its own table of contents." };
		const pages = await bookPageTexts(book, store);
		if (!Array.isArray(pages)) return { ok: false, status: 422, error: "The book's text could not be read, so its contents page cannot be found." };
		if (pages.every((text) => !text.trim())) return { ok: false, status: 422, error: "This PDF has no text to read (it looks like a scan), so its contents page cannot be read." };
		const fromPages = findContentsPages(pages);
		if (fromPages.length === 0) return { ok: false, status: 422, error: "No contents page was found in the first 40 pages." };
		const text = contentsText(pages, fromPages);
		let listed: ListedContentsEntry[] | null = null;
		let by: BookContents["by"] = "text";
		try {
			const engine = await contentsEngineFor();
			if (engine instanceof Response) console.info(`[book ${id}] no Cheap model is available (${engine.status}); reading the contents lines without one`);
			else {
				listed = sanitizeContentsReply(await listContents(engine, text), text);
				if (listed?.length) by = "model";
				else {
					console.error(`[book ${id}] the model's list of the contents was refused; reading the lines instead`);
					listed = null;
				}
			}
		} catch (err) {
			console.error(`[book ${id}] the model could not list the contents; reading the lines instead:`, err);
		}
		listed ??= parseContentsText(pages, fromPages);
		if (listed.length === 0) return { ok: false, status: 422, error: "The contents page could not be read." };
		const contents: BookContents = { entries: placeContentsEntries(listed, pages, pages.length, fromPages[fromPages.length - 1] ?? 0), fromPages, by, builtAt: new Date().toISOString() };
		return store.updateBook(id, (current) => ({ ...current, contents })) ? { ok: true, contents } : { ok: false, status: 404, error: "Unknown book" };
	}

	/** One reading per book at a time: a second caller waits for the first. */
	function contentsOnce(id: string, onlyWithoutOutline: boolean): Promise<ContentsOutcome> {
		const running = buildingContents.get(id);
		if (running) return running;
		const work = readContents(id, onlyWithoutOutline)
			.catch((err): ContentsOutcome => {
				console.error(`[book ${id}] reading the contents failed:`, err);
				return { ok: false, status: 500, error: "The contents page could not be read." };
			})
			.finally(() => buildingContents.delete(id));
		buildingContents.set(id, work);
		return work;
	}

	async function buildContents(id: string, options: { rebuild?: boolean } = {}): Promise<Response> {
		const book = store.getBook(id);
		if (!book) return error("Unknown book", 404);
		if (book.contents && !options.rebuild && !buildingContents.has(id)) return Response.json({ contents: book.contents });
		const outcome = await contentsOnce(id, false);
		return outcome.ok ? Response.json({ contents: outcome.contents }) : error(outcome.error, outcome.status);
	}

	/** A new book's contents are read while the learner gets to it; only for a PDF without bookmarks. */
	function readContentsInBackground(id: string): void {
		if (deps.autoContents) void contentsOnce(id, true);
	}

	// ── progress: finished sections, done exercises ───────────────────────
	const readOutline = deps.readOutline ?? bookOutlineEntries;
	const preparingProgress = new Map<string, Promise<void>>();

	/** What progress is counted over, read once: the PDF's bookmarks, and the exercises its text heads. */
	async function prepareProgress(id: string, findAgain: boolean): Promise<void> {
		const book = store.getBook(id);
		if (!book || !locatePdf(book)) return;
		const now = new Date().toISOString();
		if (book.outline === undefined || findAgain) {
			try {
				const entries = await readOutline(book);
				store.updateBook(id, (current) => ({ ...current, outline: { entries, readAt: now } }));
			} catch (err) {
				console.error(`[book ${id}] reading the bookmarks failed:`, err);
			}
		}
		if (book.progress?.foundAt === undefined || findAgain) {
			// A scan, or a PDF too large to index, has no text: nothing is found, and nothing is retried until asked.
			const pages = await bookPageTexts(book, store);
			const found = Array.isArray(pages) ? findExercises(pages) : [];
			store.updateBook(id, (current) => {
				const progress = current.progress ?? emptyBookProgress();
				return { ...current, progress: { ...progress, exercises: mergeExercises(progress.exercises, found, progress.dismissed), foundAt: now } };
			});
		}
	}

	/** One preparation per book at a time; a search asked for during one runs after it. */
	function progressOnce(id: string, findAgain = false): Promise<void> {
		const running = preparingProgress.get(id);
		if (running) return findAgain ? running.then(() => progressOnce(id, true)) : running;
		const work = prepareProgress(id, findAgain)
			.catch((err) => console.error(`[book ${id}] preparing the progress failed:`, err))
			.finally(() => preparingProgress.delete(id));
		preparingProgress.set(id, work);
		return work;
	}

	function readProgressInBackground(id: string): void {
		if (deps.autoProgress) void progressOnce(id);
	}

	async function progress(id: string, options: { findAgain?: boolean } = {}): Promise<Response> {
		if (!store.getBook(id)) return error("Unknown book", 404);
		await progressOnce(id, options.findAgain === true);
		const book = store.getBook(id);
		if (!book) return error("Unknown book", 404);
		const detail: BookProgressDetail = { progress: book.progress ?? emptyBookProgress(), sections: bookSections(book) };
		return Response.json(detail);
	}

	/** Apply a change to a book's progress; a Response from the change refuses it. */
	function saveProgress(id: string, change: (current: BookProgress) => BookProgress | Response): Response {
		let refusal: Response | undefined;
		let saved: BookProgress | undefined;
		const book = store.updateBook(id, (current) => {
			const outcome = change(current.progress ?? emptyBookProgress());
			if (outcome instanceof Response) { refusal = outcome; return current; }
			saved = outcome;
			return { ...current, progress: outcome };
		});
		if (!book) return error("Unknown book", 404);
		return refusal ?? Response.json({ progress: saved });
	}

	function setSections(id: string, sections: string[]): Response {
		return saveProgress(id, (current) => ({ ...current, sections }));
	}

	function markExercise(id: string, exerciseId: string, status: BookExerciseStatus): Response {
		if (!isBookExerciseId(exerciseId)) return error("Unknown exercise", 404);
		const at = new Date().toISOString();
		return saveProgress(id, (current) => current.exercises.some((exercise) => exercise.id === exerciseId)
			? { ...current, exercises: current.exercises.map((exercise) => exercise.id === exerciseId ? { ...exercise, status, markedAt: at } : exercise) }
			: error("Unknown exercise", 404));
	}

	function addExercise(id: string, input: { label: string; page: number }): Response {
		const book = store.getBook(id);
		if (!book) return error("Unknown book", 404);
		if (book.pageCount !== undefined && input.page > book.pageCount) return error("That page is not in the book.", 400);
		const exercise: BookExercise = { id: newBookExerciseId(), label: input.label, title: "", page: input.page, status: "todo", added: true };
		return saveProgress(id, (current) => current.exercises.length >= BOOK_EXERCISES_MAX
			? error(`A book lists at most ${BOOK_EXERCISES_MAX} exercises.`, 400)
			: { ...current, exercises: insertExercise(current.exercises, exercise) });
	}

	function removeExercise(id: string, exerciseId: string): Response {
		if (!isBookExerciseId(exerciseId)) return error("Unknown exercise", 404);
		return saveProgress(id, (current) => {
			const exercise = current.exercises.find((candidate) => candidate.id === exerciseId);
			if (!exercise) return error("Unknown exercise", 404);
			return {
				...current,
				exercises: current.exercises.filter((candidate) => candidate.id !== exerciseId),
				dismissed: exercise.added ? current.dismissed : [...new Set([...current.dismissed, exerciseId])],
			};
		});
	}

	function remove(id: string): boolean {
		if (!store.getBook(id)) return false;
		for (const [key, run] of runs) if (key.startsWith(`${id}\u0000`)) run.controller.abort();
		store.deleteBook(id);
		return true;
	}

	function file(id: string, request: Request): Response {
		const book = store.getBook(id);
		if (!book) return error("Unknown book", 404);
		const stat = locatePdf(book);
		if (!stat) return error("The PDF is no longer at its saved location.", 404);
		const headers = new Headers({
			"Content-Type": "application/pdf",
			"Accept-Ranges": "bytes",
			"Cache-Control": "private, no-store",
		});
		const range = parseByteRange(request.headers.get("range"), stat.size);
		if (range.kind === "unsatisfiable") {
			headers.set("Content-Range", `bytes */${stat.size}`);
			return new Response(null, { status: 416, headers });
		}
		const start = range.kind === "partial" ? range.start : 0;
		const end = range.kind === "partial" ? range.end : stat.size - 1;
		// Next strips Content-Length from route responses, so the reader takes the
		// file's size from Content-Range and asks for every byte it needs by range.
		headers.set("Content-Length", String(end - start + 1));
		if (range.kind === "partial") headers.set("Content-Range", `bytes ${start}-${end}/${stat.size}`);
		const status = range.kind === "partial" ? 206 : 200;
		if (request.method.toUpperCase() === "HEAD") return new Response(null, { status, headers });
		const stream = fs.createReadStream(book.path, { start, end });
		// A view that goes away mid-read cancels the web stream, which destroys the file stream.
		return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers });
	}

	function image(id: string, imageId: string): Response {
		if (!isBookId(id) || !isBookImageId(imageId)) return error("Not found", 404);
		const stored = store.readImage(id, imageId);
		if (!stored) return error("Not found", 404);
		// Content-addressed: the bytes behind an id never change.
		return new Response(Buffer.from(stored.bytes), { headers: { "Content-Type": stored.mimeType, "Cache-Control": "private, max-age=31536000, immutable" } });
	}

	function responseFor(bookId: string, thread: BookThread, run?: BookRun): Response {
		let detach = () => {};
		const body = new ReadableStream<Uint8Array>({
			start(stream) {
				let closed = false;
				const write = (event: BookStreamEvent) => {
					if (!closed) { try { stream.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)); } catch { closed = true; } }
				};
				const close = () => {
					if (closed) return;
					closed = true;
					try { stream.close(); } catch { /* detached view */ }
				};
				write({ type: "thread", thread });
				if (!run) { write({ type: "done", thread }); close(); return; }
				const listener = (event: BookStreamEvent) => {
					write(event);
					if (event.type === "done" || event.type === "error") { run.listeners.delete(listener); close(); }
				};
				write({ type: "text", text: run.text });
				run.listeners.add(listener);
				detach = () => { closed = true; run.listeners.delete(listener); };
				void run.settled.then(() => {
					if (closed) return;
					const latest = store.getBook(bookId)?.threads.find((entry) => entry.id === thread.id);
					write(latest ? { type: "done", thread: latest } : { type: "error", error: "The thread is gone." });
					run.listeners.delete(listener);
					close();
				});
			},
			cancel() { detach(); }, // closing or reloading the view does not stop the answer
		});
		return new Response(body, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform" } });
	}

	/** The thread as the companion sees it: opening images and context in the
	 *  first user turn, then plain question/answer text. Consecutive learner
	 *  messages (an answer that never saved) merge so roles alternate. */
	async function modelTurns(book: BookRecord, thread: BookThread, engine: PiEngine): Promise<BookModelTurn[] | Response> {
		const resizeOptions = engine.model.inputLimits?.images?.resize;
		const prepare = async (imageId: string | undefined, label: string): Promise<BookModelImage | null> => {
			const stored = imageId ? store.readImage(book.id, imageId) : null;
			if (!stored) return null;
			const processed = await processImage(stored.bytes, stored.mimeType, { resizeOptions });
			return processed.ok ? { label, data: processed.data, mimeType: processed.mimeType } : null;
		};
		const crop = await prepare(thread.cropImage, "The region the learner selected on that page:");
		if (!crop) return error("The selected region's image is missing or could not be prepared. Select the region again.", 409);
		const page = await prepare(thread.pageImage, "The whole page, for context:");
		const images = page ? [page, crop] : [crop];
		const turns: BookModelTurn[] = [];
		for (const message of thread.messages) {
			if (message.role === "user") {
				const previous = turns.at(-1);
				if (previous?.role === "user") { previous.text += `\n\n${message.text}`; continue; }
				if (turns.length === 0) {
					const context = bookContextBlock(thread);
					turns.push({ role: "user", lead: bookThreadPreamble(book, thread), images,
						text: `${context ? `${context}\n\n` : ""}${thread.mode === "recall"
							? `The learner was asked to state from memory: "${bookEntryName(book.entries?.find((entry) => entry.id === thread.entryId) ?? { label: "", title: "", page: thread.page })}". The selected region is the book's own statement and is the reference. They wrote, without seeing the page:`
							: thread.mode === "teaser"
								? "The learner asks for a brain teaser about the selected region, to build intuition for it. Pose one and stop; do not solve it. Their request:"
							: thread.mode === "explain"
								? "The learner's own explanation of the selected region, written to test their understanding. Check it; do not explain the region yourself:"
								: "The learner's question about the selected region:"}\n${message.text}` });
				} else turns.push({ role: "user", text: message.text });
			} else {
				const notes: string[] = [];
				if (message.stopped) notes.push("(The learner stopped this answer here.)");
				if (message.error !== undefined) notes.push("(This answer failed before it finished.)");
				turns.push({ role: "assistant", text: [message.text.trim(), ...notes].filter(Boolean).join("\n\n") || "(No answer was produced.)" });
			}
		}
		return turns;
	}

	async function ask(id: string, input: BookAskInput): Promise<Response> {
		if (!store.getBook(id)) return error("Unknown book", 404);
		const engine = await deps.engineFor();
		if (engine instanceof Response) return engine;
		if (!engine.model.input.includes("image")) {
			return error("The Strong model does not accept images, and the reader sends the selected region as an image. Choose an image-capable Strong model in Settings.", 400);
		}
		// No awaits between reading, deduplicating, saving and registration.
		const book = store.getBook(id);
		if (!book) return error("Unknown book", 404);
		let thread: BookThread;
		/** What the model sees; a retry omits the failed last answer. */
		let modelThread: BookThread;
		if (input.kind === "recall") {
			const duplicate = input.requestId ? book.threads.find((entry) => entry.messages.some((message) => message.requestId === input.requestId)) : undefined;
			if (duplicate) return responseFor(id, duplicate, runs.get(runKey(id, duplicate.id)));
			const entry = book.entries?.find((candidate) => candidate.id === input.entryId);
			if (!entry) return error("Unknown bank entry", 404);
			const at = new Date().toISOString();
			// The thread carries the entry's own images: the region is the reference the attempt is checked against.
			thread = {
				id: newBookThreadId(), page: entry.page, region: entry.region, cropImage: entry.cropImage,
				...(entry.pageImage ? { pageImage: entry.pageImage } : {}),
				mode: "recall", entryId: entry.id, createdAt: at,
				messages: [{ id: newBookMessageId(), role: "user", text: input.text, at, ...(input.requestId ? { requestId: input.requestId } : {}) }],
			};
			modelThread = thread;
		} else if (input.kind === "open") {
			const duplicate = input.requestId ? book.threads.find((entry) => entry.messages.some((message) => message.requestId === input.requestId)) : undefined;
			if (duplicate) return responseFor(id, duplicate, runs.get(runKey(id, duplicate.id)));
			const cropBytes = decodeImage(input.crop);
			if (!cropBytes) return error("The selected region's image is not a valid PNG or JPEG.", 400);
			const pageBytes = input.pageImage ? decodeImage(input.pageImage) : null;
			if (input.pageImage && !pageBytes) return error("The page image is not a valid PNG or JPEG.", 400);
			const at = new Date().toISOString();
			const question: BookThreadMessage = { id: newBookMessageId(), role: "user", text: input.text, at, ...(input.requestId ? { requestId: input.requestId } : {}) };
			thread = {
				id: newBookThreadId(), page: input.page, region: input.region,
				cropImage: store.saveImage(id, cropBytes, input.crop.mimeType),
				...(pageBytes && input.pageImage ? { pageImage: store.saveImage(id, pageBytes, input.pageImage.mimeType) } : {}),
				...(input.context ? { context: input.context } : {}),
				...(input.mode ? { mode: input.mode } : {}),
				createdAt: at, messages: [question],
			};
			modelThread = thread;
		} else {
			const target = book.threads.find((entry) => entry.id === input.threadId);
			if (!target) return error("Unknown thread", 404);
			const active = runs.get(runKey(id, target.id));
			if (input.requestId && (active?.operationId === input.requestId || target.messages.some((message) => message.requestId === input.requestId))) {
				return responseFor(id, target, active);
			}
			if (active) return error("This thread is still being answered", 409);
			if (input.kind === "retry") {
				const last = target.messages.at(-1);
				if (last?.role === "assistant" && last.error !== undefined) {
					// Keep the failed attempt in the saved thread; omit it from this request only.
					modelThread = { ...target, messages: target.messages.slice(0, target.messages.findLastIndex((message) => message.role === "user") + 1) };
				} else if (bookThreadAwaitsAnswer(target)) modelThread = target;
				else return error("Nothing to retry", 409);
				thread = target;
			} else {
				const question: BookThreadMessage = { id: newBookMessageId(), role: "user", text: input.text, at: new Date().toISOString(), ...(input.requestId ? { requestId: input.requestId } : {}) };
				thread = { ...target, messages: [...target.messages, question] };
				modelThread = thread;
			}
		}
		const saved = store.updateBook(id, (current) => ({
			...current,
			threads: current.threads.some((entry) => entry.id === thread.id)
				? current.threads.map((entry) => entry.id === thread.id ? thread : entry)
				: [...current.threads, thread],
		}));
		if (!saved) return error("Unknown book", 404);
		const key = runKey(id, thread.id);
		const run: BookRun = {
			controller: new AbortController(), text: "", answerId: newBookMessageId(), operationId: input.requestId,
			listeners: new Set(), settled: Promise.resolve(),
		};
		runs.set(key, run);
		const broadcast = (event: BookStreamEvent) => {
			for (const listener of [...run.listeners]) { try { listener(event); } catch { /* detached view */ } }
		};
		const model = `${engine.model.provider}:${engine.model.id}`;
		run.settled = (async () => {
			let settledThread: BookThread | undefined;
			let failure: string | undefined;
			try {
				const turns = await modelTurns(saved, modelThread, engine);
				// A recall is checked against the saved region alone: nothing to look up.
				const lookup = turns instanceof Response || modelThread.mode === "recall" ? null : await lookupFor(saved, engine).catch(() => null);
				const result = turns instanceof Response
					? { text: "", outcome: "error" as const, errorMessage: ((await turns.json()) as { error?: string }).error ?? "The question could not be prepared.", usage: undefined, pages: [] as number[] }
					: await streamBookAnswer({ engine, instructions: deps.instructions(lookup !== null), turns, signal: run.controller.signal, sessionId: id,
						...(lookup ? { lookup } : {}),
						onActivity: (line) => broadcast({ type: "activity", text: line }),
						onText: (text) => { run.text = text; broadcast({ type: "text", text }); } });
				const answer: BookThreadMessage = {
					id: run.answerId, role: "assistant", text: result.text, at: new Date().toISOString(), model,
					...(input.requestId ? { requestId: input.requestId } : {}),
					...(result.outcome === "aborted" ? { stopped: true } : {}),
					...(result.outcome === "error" ? { error: result.errorMessage ?? "The model call failed." } : {}),
					...(result.pages.length > 0 ? { pages: result.pages } : {}),
					...(result.usage ? { usage: { inputTokens: result.usage.input, outputTokens: result.usage.output, cacheReadTokens: result.usage.cacheRead, cacheWriteTokens: result.usage.cacheWrite } } : {}),
				};
				store.updateBook(id, (current) => ({
					...current,
					threads: current.threads.map((entry) => {
						if (entry.id !== thread.id) return entry;
						settledThread = { ...entry, messages: [...entry.messages, answer] };
						return settledThread;
					}),
				}));
			} catch (err) {
				console.error(`[book ${id}] answer failed to save:`, err);
				failure = "The answer could not be saved.";
			} finally {
				runs.delete(key);
				if (settledThread) broadcast({ type: "done", thread: settledThread });
				else broadcast({ type: "error", error: failure ?? "The thread is gone." });
				run.listeners.clear();
			}
		})();
		return responseFor(id, thread, run);
	}

	function stop(id: string, threadId: string): boolean {
		const run = runs.get(runKey(id, threadId));
		if (!run) return false;
		run.controller.abort();
		return true;
	}

	function deleteThread(id: string, threadId: string): Response {
		if (!isBookThreadId(threadId)) return error("Unknown thread", 404);
		const book = store.getBook(id);
		if (!book) return error("Unknown book", 404);
		if (!book.threads.some((entry) => entry.id === threadId)) return error("Unknown thread", 404);
		runs.get(runKey(id, threadId))?.controller.abort();
		const saved = store.updateBook(id, (current) => ({ ...current, threads: current.threads.filter((entry) => entry.id !== threadId) }));
		if (saved) store.pruneImages(id, referencedImages(saved));
		return Response.json({ ok: true });
	}

	function addHighlight(id: string, input: BookHighlightInput): Response {
		const book = store.getBook(id);
		if (!book) return error("Unknown book", 404);
		// Marking the same region in the same ink twice is one highlight: a
		// repeated request (a double click, a retried save) returns the first.
		const same = (book.highlights ?? []).find((entry) => entry.page === input.page && entry.color === input.color
			&& entry.region.x === input.region.x && entry.region.y === input.region.y
			&& entry.region.width === input.region.width && entry.region.height === input.region.height);
		if (same) return Response.json({ highlight: same });
		const highlight: BookHighlight = { id: newBookHighlightId(), page: input.page, region: input.region, color: input.color, createdAt: new Date().toISOString() };
		const saved = store.updateBook(id, (current) => ({ ...current, highlights: [...(current.highlights ?? []), highlight] }));
		return saved ? Response.json({ highlight }, { status: 201 }) : error("Unknown book", 404);
	}

	function updateHighlight(id: string, highlightId: string, color: BookHighlightColor): Response {
		const book = isBookHighlightId(highlightId) ? store.getBook(id) : null;
		if (!book?.highlights?.some((entry) => entry.id === highlightId)) return error("Unknown highlight", 404);
		let changed: BookHighlight | undefined;
		store.updateBook(id, (current) => ({
			...current,
			highlights: (current.highlights ?? []).map((entry) => entry.id === highlightId ? (changed = { ...entry, color }) : entry),
		}));
		return changed ? Response.json({ highlight: changed }) : error("Unknown highlight", 404);
	}

	function deleteHighlight(id: string, highlightId: string): Response {
		const book = isBookHighlightId(highlightId) ? store.getBook(id) : null;
		if (!book?.highlights?.some((entry) => entry.id === highlightId)) return error("Unknown highlight", 404);
		store.updateBook(id, (current) => ({ ...current, highlights: (current.highlights ?? []).filter((entry) => entry.id !== highlightId) }));
		return Response.json({ ok: true });
	}

	async function addEntry(id: string, input: BookEntryInput): Promise<Response> {
		if (!store.getBook(id)) return error("Unknown book", 404);
		const cropBytes = decodeImage(input.crop);
		if (!cropBytes) return error("The selected region's image is not a valid PNG or JPEG.", 400);
		const pageBytes = input.pageImage ? decodeImage(input.pageImage) : null;
		if (input.pageImage && !pageBytes) return error("The page image is not a valid PNG or JPEG.", 400);
		// Best effort: without a model, or when it fails, the entry is saved untitled and can be named by hand.
		let description: ReturnType<typeof sanitizeBookEntryDescription> = null;
		try {
			const engine = await deps.engineFor();
			if (!(engine instanceof Response) && engine.model.input.includes("image")) {
				const prepared = await processImage(cropBytes, input.crop.mimeType, { resizeOptions: engine.model.inputLimits?.images?.resize });
				if (prepared.ok) {
					const describe = deps.describeEntry ?? ((model: PiEngine, picture: { data: string; mimeType: string }) => describeBookEntry({ engine: model, image: picture, locale: deps.locale?.() ?? "en" }));
					description = sanitizeBookEntryDescription(await describe(engine, { data: prepared.data, mimeType: prepared.mimeType }));
				}
			}
		} catch { /* saved untitled below */ }
		const now = new Date();
		const entry: BookEntry = {
			id: newBookEntryId(), page: input.page, region: input.region,
			cropImage: store.saveImage(id, cropBytes, input.crop.mimeType),
			...(pageBytes && input.pageImage ? { pageImage: store.saveImage(id, pageBytes, input.pageImage.mimeType) } : {}),
			kind: description?.kind ?? "other", label: description?.label ?? "", title: description?.title ?? "", statement: description?.statement ?? "",
			createdAt: now.toISOString(), intervalDays: BOOK_ENTRY_FIRST_INTERVAL_DAYS,
			due: new Date(now.getTime() + BOOK_ENTRY_FIRST_INTERVAL_DAYS * 24 * 60 * 60 * 1000).toISOString(),
			reviews: [],
		};
		const saved = store.updateBook(id, (current) => ({ ...current, entries: [...(current.entries ?? []), entry] }));
		return saved ? Response.json({ entry, described: description !== null }, { status: 201 }) : error("Unknown book", 404);
	}

	/** Apply a change to one entry; null when the book or the entry is unknown. */
	function changeEntry(id: string, entryId: string, change: (entry: BookEntry) => BookEntry): BookEntry | null {
		if (!isBookEntryId(entryId) || !store.getBook(id)?.entries?.some((entry) => entry.id === entryId)) return null;
		let changed: BookEntry | null = null;
		store.updateBook(id, (current) => ({
			...current,
			entries: (current.entries ?? []).map((entry) => entry.id === entryId ? (changed = change(entry)) : entry),
		}));
		return changed;
	}

	function updateEntry(id: string, entryId: string, input: BookEntryUpdate): Response {
		const entry = changeEntry(id, entryId, (current) => ({ ...current, ...input }));
		return entry ? Response.json({ entry }) : error("Unknown bank entry", 404);
	}

	function deleteEntry(id: string, entryId: string): Response {
		if (!isBookEntryId(entryId) || !store.getBook(id)?.entries?.some((entry) => entry.id === entryId)) return error("Unknown bank entry", 404);
		const saved = store.updateBook(id, (current) => ({ ...current, entries: (current.entries ?? []).filter((entry) => entry.id !== entryId) }));
		if (saved) store.pruneImages(id, referencedImages(saved));
		return Response.json({ ok: true });
	}

	function reviewEntry(id: string, entryId: string, review: { rating: BookEntryRating; threadId?: string }): Response {
		const now = new Date();
		const entry = changeEntry(id, entryId, (current) => {
			// One verdict per recall thread: a repeated click must not stretch the gap twice.
			if (review.threadId && current.reviews.some((past) => past.threadId === review.threadId)) return current;
			return { ...current, ...nextEntrySchedule(current, review.rating, now), reviews: [...current.reviews, { at: now.toISOString(), rating: review.rating, ...(review.threadId ? { threadId: review.threadId } : {}) }] };
		});
		return entry ? Response.json({ entry }) : error("Unknown bank entry", 404);
	}

	function addNote(id: string, input: { page: number; region: BookRegion }): Response {
		const at = new Date().toISOString();
		const note: BookNote = { id: newBookNoteId(), page: input.page, region: input.region, text: "", images: [], createdAt: at, updatedAt: at };
		const saved = store.updateBook(id, (current) => ({ ...current, notes: [...(current.notes ?? []), note] }));
		return saved ? Response.json({ note }, { status: 201 }) : error("Unknown book", 404);
	}

	function updateNote(id: string, noteId: string, input: BookNoteUpdate): Response {
		const existing = isBookNoteId(noteId) ? store.getBook(id)?.notes?.find((note) => note.id === noteId) : undefined;
		if (!existing) return error("Unknown note", 404);
		const pictures: { bytes: Uint8Array; mimeType: BookImageInput["mimeType"] }[] = [];
		for (const image of input.addImages ?? []) {
			const bytes = decodeImage(image);
			if (!bytes) return error("A picture is not a valid PNG or JPEG.", 400);
			pictures.push({ bytes, mimeType: image.mimeType });
		}
		const kept = existing.images.filter((image) => !input.removeImages?.includes(image));
		if (kept.length + pictures.length > BOOK_NOTE_MAX_IMAGES) return error(`A note holds at most ${BOOK_NOTE_MAX_IMAGES} pictures.`, 400);
		const added = pictures.map((picture) => store.saveImage(id, picture.bytes, picture.mimeType));
		let changed: BookNote | undefined;
		const saved = store.updateBook(id, (current) => ({
			...current,
			notes: (current.notes ?? []).map((note) => {
				if (note.id !== noteId) return note;
				const images = note.images.filter((image) => !input.removeImages?.includes(image));
				// The same picture added twice is one picture.
				for (const image of added) if (!images.includes(image)) images.push(image);
				changed = { ...note, ...(input.text !== undefined ? { text: input.text } : {}), images, updatedAt: new Date().toISOString() };
				return changed;
			}),
		}));
		if (saved && input.removeImages?.length) store.pruneImages(id, referencedImages(saved));
		return changed ? Response.json({ note: changed }) : error("Unknown note", 404);
	}

	function deleteNote(id: string, noteId: string): Response {
		if (!isBookNoteId(noteId) || !store.getBook(id)?.notes?.some((note) => note.id === noteId)) return error("Unknown note", 404);
		const saved = store.updateBook(id, (current) => ({ ...current, notes: (current.notes ?? []).filter((note) => note.id !== noteId) }));
		if (saved) store.pruneImages(id, referencedImages(saved));
		return Response.json({ ok: true });
	}

	return { list, get, add, update, upload, remove, file, image, ask, stop, deleteThread, addHighlight, updateHighlight, deleteHighlight,
		addEntry, updateEntry, deleteEntry, reviewEntry, addNote, updateNote, deleteNote, buildContents,
		progress, setSections, markExercise, addExercise, removeExercise,
		settled: (id, threadId) => runs.get(runKey(id, threadId))?.settled ?? Promise.resolve() };
}

/** The companion answers on the Strong slot: explanation quality is the
 *  point. Listing a table of contents is clerical work for the Cheap slot.
 *  A missing model or connection refuses honestly, like every other role;
 *  nothing falls back to another provider. */
async function productionEngineFor(slotName: "strong" | "cheap" = "strong"): Promise<PiEngine | Response> {
	const slot = resolveSlot(stores.settingsStore.readSettings()?.models?.[slotName]);
	if (!slot) return Response.json(modelsNotConfigured([slotName]), { status: 503 });
	if (isSubscriptionProvider(slot.provider)) await refreshConnectionCatalog(slot.provider);
	if (!providerKeyPresent(slot.provider)) return Response.json(providerKeyMissingEnvelope(slot.provider, [slotName]), { status: 503 });
	try {
		return piEngineForSpec({ provider: slot.provider, id: slot.id, thinkingLevel: slot.thinkingLevel }, false,
			{ captured() {}, beforeDispatch() {}, noDispatch() {} },
			() => stores.settingsStore.readSettings()?.models?.[slotName]?.cacheRetention);
	} catch {
		return Response.json({ error: "The selected model is unavailable." }, { status: 503 });
	}
}

interface BookGlobal { __lhBookService?: BookService }
/** One service per process: route modules compile separately, runs must not. */
export const books: BookService = ((globalThis as typeof globalThis & BookGlobal).__lhBookService ??= createBookService({
	bookStore: stores.bookStore, engineFor: () => productionEngineFor("strong"), autoContents: true, autoProgress: true,
	instructions: (lookup) => composeBookReaderInstructions(effectiveSettings().agent.prompts, lookup, effectiveSettings().general.language),
	locale: () => effectiveSettings().general.language,
}));

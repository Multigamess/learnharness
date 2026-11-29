/**
 * THE LIBRARY (books wave): PDFs the learner reads inside the app, and the
 * questions they pin to regions of a page.
 *
 * A book is a PDF on disk: by default the app keeps its OWN COPY of the file
 * beside the record, so the book survives the original being moved; a book
 * can instead be a REFERENCE to a file left where it is (path + fingerprint).
 * A thread is one region of one page plus the learner's
 * questions about it; the region travels to the model as an image, because
 * extracted PDF text garbles formulas and scanned pages have none.
 *
 * This module is the pure half: record shapes, ids, input validation and
 * byte-range parsing. Browser-safe: no node builtins.
 */
import type { BookContents } from "./book-contents.ts";
import type { BookOutline, BookProgress, BookProgressSummary } from "./book-progress.ts";

/** The book record format this build writes and understands. */
export const CURRENT_BOOK_VERSION = 1;

/** The longest question the ask route accepts (characters). */
export const BOOK_QUESTION_MAX_CHARS = 8_000;
/** Each extracted-text block that rides a new thread is clipped to this. */
export const BOOK_CONTEXT_MAX_CHARS = 12_000;
/** Largest accepted image payload, as base64 characters (about 4.5 MB of bytes). */
export const BOOK_IMAGE_MAX_BASE64_CHARS = 6 * 1024 * 1024;
/** The longest title a book may carry. */
export const BOOK_TITLE_MAX_CHARS = 300;
/** The longest note a page remark may carry (characters). */
export const BOOK_NOTE_MAX_CHARS = 20_000;
/** Pictures one note may hold, and how many one request may add. */
export const BOOK_NOTE_MAX_IMAGES = 12;
export const BOOK_NOTE_MAX_IMAGES_PER_REQUEST = 4;
/** What a teaser thread opens with when the learner adds nothing of their own. */
export const BOOK_TEASER_REQUEST = "Give me a brain teaser about this.";
/** A PDF sent by the browser arrives in pieces of at most this many bytes. */
export const BOOK_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
/** The largest PDF the browser may send. */
export const BOOK_UPLOAD_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** The smallest region side, as a fraction of the page. */
export const BOOK_REGION_MIN_FRACTION = 0.005;

/** Size plus a hash of the file's head: cheap on very large scans, and
 *  enough to notice that a relocated path holds a different document. */
export interface BookFingerprint {
	size: number;
	/** SHA-256 (hex) of the first BOOK_FINGERPRINT_BYTES of the file. */
	head: string;
}
export const BOOK_FINGERPRINT_BYTES = 1024 * 1024;

/** A rectangle on a page, as fractions of the DISPLAYED page (rotation
 *  applied), origin at the top-left corner. Resolution independent. */
export interface BookRegion {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Text the reader extracted around the selection when the thread opened.
 *  Formulas in it are unreliable; the images are the source of truth. */
export interface BookThreadContext {
	page?: string;
	previous?: string;
	next?: string;
}

export interface BookThreadUsage {
	inputTokens?: number;
	outputTokens?: number;
	cacheReadTokens?: number;
	cacheWriteTokens?: number;
}

/** One message in a book thread. Plain text, replayed to the model as
 *  user/assistant turns after the thread's opening images. */
export interface BookThreadMessage {
	id: string;
	role: "user" | "assistant";
	text: string;
	/** ISO time the message was saved. */
	at: string;
	/** assistant only: provider-qualified model ("provider:id"). */
	model?: string;
	/** Idempotency identity of the ask/retry producing this message. */
	requestId?: string;
	/** assistant only: the learner stopped the answer; text is partial. */
	stopped?: boolean;
	/** assistant only: the call failed; text keeps whatever arrived. */
	error?: string;
	usage?: BookThreadUsage;
	/** assistant only: PDF pages the companion read or looked at elsewhere in the book. */
	pages?: number[];
}

/** A book's extracted page text, kept beside the record so a long PDF is
 *  indexed once per file version. `key` names that version. */
export interface BookTextCache {
	key: string;
	/** Index 0 is page 1; "" for a page without extractable text. */
	pages: string[];
}

/** One pinned conversation: a region of a page and the questions about it. */
export interface BookThread {
	id: string;
	/** 1-based page number. */
	page: number;
	region: BookRegion;
	/** Image id (SHA-256) of the selected region in the book's image store. */
	cropImage: string;
	/** Image id of the whole page as it was shown, when the reader supplied one. */
	pageImage?: string;
	context?: BookThreadContext;
	/** "explain": the thread opened with the learner's own explanation of the
	 *  region, for the companion to check. "recall": it opened with the learner's
	 *  statement, from memory, of a bank entry. "teaser": it opened with a
	 *  request for a small intuition problem about the region, which the
	 *  companion poses and then checks. Absent = an ordinary question. */
	mode?: "explain" | "recall" | "teaser";
	/** recall only: the bank entry being recalled. */
	entryId?: string;
	createdAt: string;
	messages: BookThreadMessage[];
}

/** What a bank entry states. */
export const BOOK_ENTRY_KINDS = ["definition", "theorem", "lemma", "proposition", "corollary", "example", "other"] as const;
export type BookEntryKind = (typeof BOOK_ENTRY_KINDS)[number];
/** The learner's own verdict after a recall attempt. */
export const BOOK_ENTRY_RATINGS = ["missed", "partly", "got"] as const;
export type BookEntryRating = (typeof BOOK_ENTRY_RATINGS)[number];

export interface BookEntryReview {
	at: string;
	rating: BookEntryRating;
	/** The recall thread this verdict closes. */
	threadId?: string;
}

/**
 * One statement saved from a page to the book's THEOREM BANK: a definition
 * or result the learner wants to be able to state from memory. The region's
 * image is the reference; the transcription is a convenience and may be "".
 */
export interface BookEntry {
	id: string;
	/** 1-based page number. */
	page: number;
	region: BookRegion;
	/** Image ids (SHA-256) in the book's image store. */
	cropImage: string;
	pageImage?: string;
	kind: BookEntryKind;
	/** The book's own label, e.g. "Definition 2.8". */
	label: string;
	/** What it is about, e.g. "Field". Shown as the recall prompt; never the statement itself. */
	title: string;
	/** The statement in Markdown with LaTeX, as transcribed from the image. */
	statement: string;
	createdAt: string;
	/** When it should next be recalled, and the gap that led there. */
	due: string;
	intervalDays: number;
	reviews: BookEntryReview[];
}

/** A new entry is first recalled a day later; each success stretches the gap. */
export const BOOK_ENTRY_FIRST_INTERVAL_DAYS = 1;
const BOOK_ENTRY_MAX_INTERVAL_DAYS = 180;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The next gap and due time after a self-rated recall. Deliberately simple:
 *  a success multiplies the gap, a partial one halves it, a miss comes back
 *  in ten minutes and starts over. */
export function nextEntrySchedule(entry: Pick<BookEntry, "intervalDays">, rating: BookEntryRating, now: Date): { intervalDays: number; due: string } {
	if (rating === "missed") return { intervalDays: 0, due: new Date(now.getTime() + 10 * 60 * 1000).toISOString() };
	const base = Math.max(entry.intervalDays, BOOK_ENTRY_FIRST_INTERVAL_DAYS);
	const intervalDays = rating === "got"
		? Math.min(BOOK_ENTRY_MAX_INTERVAL_DAYS, Math.max(BOOK_ENTRY_FIRST_INTERVAL_DAYS, Math.round(base * 2.5)))
		: Math.max(BOOK_ENTRY_FIRST_INTERVAL_DAYS, Math.round(base * 0.5));
	return { intervalDays, due: new Date(now.getTime() + intervalDays * DAY_MS).toISOString() };
}

export function isEntryDue(entry: Pick<BookEntry, "due">, now: Date): boolean {
	return Date.parse(entry.due) <= now.getTime();
}

/** How the recall prompt names an entry: "Definition 2.8 — Field". */
export function bookEntryName(entry: Pick<BookEntry, "label" | "title" | "page">): string {
	const parts = [entry.label.trim(), entry.title.trim()].filter(Boolean);
	return parts.length ? parts.join(" — ") : `Saved statement, page ${entry.page}`;
}

/** The highlighter's inks. */
export const BOOK_HIGHLIGHT_COLORS = ["yellow", "green", "blue", "pink"] as const;
export type BookHighlightColor = (typeof BOOK_HIGHLIGHT_COLORS)[number];

/** A region of a page the learner marked to find again. Independent of
 *  threads: a highlight carries no question, and a question needs none. */
export interface BookHighlight {
	id: string;
	/** 1-based page number. */
	page: number;
	region: BookRegion;
	color: BookHighlightColor;
	createdAt: string;
}

/**
 * A remark the learner pinned to a region of a page: their own words
 * (Markdown with LaTeX) and pictures (a photo of a handwritten derivation, a
 * figure from elsewhere). Never sent to a model.
 */
export interface BookNote {
	id: string;
	/** 1-based page number. */
	page: number;
	region: BookRegion;
	text: string;
	/** Image ids (SHA-256) in the book's image store, in the order added. */
	images: string[];
	createdAt: string;
	updatedAt: string;
}

export interface BookRecord {
	version: number;
	id: string;
	title: string;
	/** Absolute path of the PDF: the app's own copy when `copied`, else the learner's file, left where it is. */
	path: string;
	/** The app keeps its own copy of the PDF in the book's folder. */
	copied?: boolean;
	/** copied only: where the PDF came from, for the learner's reference. */
	sourcePath?: string;
	fingerprint: BookFingerprint;
	/** Reported by the reader after the document opens. */
	pageCount?: number;
	addedAt: string;
	openedAt?: string;
	/** Reading position: the 1-based page last in view. */
	lastPage?: number;
	threads: BookThread[];
	/** Absent on records written before highlights existed. */
	highlights?: BookHighlight[];
	/** The theorem bank. Absent on records written before it existed. */
	entries?: BookEntry[];
	/** The learner's remarks. Absent on records written before notes existed. */
	notes?: BookNote[];
	/** The course this book is material for: the id of a session folder. */
	courseId?: string;
	/** Contents read from the book's printed contents page, for a PDF without bookmarks. */
	contents?: BookContents;
	/** The PDF's own bookmarks with their pages, read by the server to count progress. */
	outline?: BookOutline;
	/** Finished sections and done exercises. Absent until the book is first read for progress. */
	progress?: BookProgress;
}

/** The library list's row. */
export interface BookSummary {
	id: string;
	title: string;
	path: string;
	pageCount?: number;
	lastPage?: number;
	addedAt: string;
	openedAt?: string;
	threadCount: number;
	highlightCount: number;
	/** Bank entries, and how many of them are due for recall. */
	entryCount: number;
	dueCount: number;
	noteCount: number;
	/** Finished sections and done exercises. */
	progress: BookProgressSummary;
	courseId?: string;
	/** The app keeps its own copy of the PDF. */
	copied: boolean;
	sourcePath?: string;
	/** False when the PDF is no longer readable at its path. */
	available: boolean;
}

/** GET /api/books/:id. */
export interface BookDetail {
	book: BookRecord;
	available: boolean;
	/** threadId → text streamed so far, for answers still being generated. */
	answering: Record<string, string>;
}

// ─── browsing the computer for a PDF ─────────────────────────────────────────

export interface BookBrowseEntry {
	name: string;
	/** Absolute path. */
	path: string;
}

/** GET /api/books/browse: what one folder holds for the Library. */
export interface BookBrowseListing {
	/** The folder listed; null when only the starting places are shown. */
	path: string | null;
	/** Its parent; null at the top of a drive (going up then shows the places). */
	parent: string | null;
	/** Where browsing can start: the usual folders, then the drives. */
	places: BookBrowseEntry[];
	folders: BookBrowseEntry[];
	files: (BookBrowseEntry & { size: number; modified: string; inLibrary: boolean })[];
	/** The folder holds more entries than were listed. */
	truncated: boolean;
}

// ─── courses ─────────────────────────────────────────────────────────────────

/** A session of a course, as the course page lists it. */
export interface CourseSession {
	id: string;
	title: string;
	kind: "teach" | "practice";
	createdAt: string | null;
}

/** A COURSE is a top-level session folder seen from the Library: the same
 *  folder the sidebar shows, plus the books filed under it. */
export interface CourseSummary {
	id: string;
	name: string;
	bookCount: number;
	sessionCount: number;
	entryCount: number;
	dueCount: number;
}

/** GET /api/courses/:id. */
export interface CourseDetail {
	course: { id: string; name: string };
	books: BookSummary[];
	sessions: CourseSession[];
	/** Sessions in no course, which can be filed here. */
	unfiled: CourseSession[];
	/** The learner's own page about the course: links and notes. */
	info: CourseInfo;
}

/** A link on a course's page: the teacher's site, the course's page, a forum. */
export interface CourseLink {
	/** What the learner calls it; empty shows the address instead. */
	label: string;
	/** An http, https or mailto address. */
	url: string;
}

/** What the learner writes about a course, the one thing stored for it
 *  (`<data>/courses/<id>.json`). Never sent to a model. */
export interface CourseInfo {
	links: CourseLink[];
	/** Free notes: Markdown with $LaTeX$. */
	notes: string;
	/** When it was last saved; null when it never was. */
	updatedAt: string | null;
}

/** PATCH /api/courses/:id. A field left out keeps its value. */
export interface CourseInfoUpdate {
	links?: CourseLink[];
	notes?: string;
}

export const CURRENT_COURSE_INFO_VERSION = 1;
export const COURSE_LINKS_MAX = 40;
export const COURSE_LINK_LABEL_MAX_CHARS = 120;
export const COURSE_LINK_URL_MAX_CHARS = 2048;
export const COURSE_NOTES_MAX_CHARS = 20_000;

export function emptyCourseInfo(): CourseInfo {
	return { links: [], notes: "", updatedAt: null };
}

/**
 * A typed address as a link, or null when it is not one. An address without
 * a scheme is read as a web address ("prof.example.org/x" gains https://) or,
 * when it looks like one, an email address. Only http, https and mailto
 * pass: anything else could run in the page when clicked.
 */
export function normalizeCourseLinkUrl(raw: string): string | null {
	const value = raw.trim();
	if (!value || value.length > COURSE_LINK_URL_MAX_CHARS || /\s/.test(value)) return null;
	const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^mailto:/i.test(value)
		? value
		: /^[^@/]+@[^@/]+\.[^@/]+$/.test(value) ? `mailto:${value}` : `https://${value}`;
	let url: URL;
	try {
		url = new URL(candidate);
	} catch {
		return null;
	}
	if (url.protocol === "mailto:") return /^[^@]+@[^@]+\.[^@]+$/.test(url.pathname) ? url.href : null;
	if (url.protocol !== "http:" && url.protocol !== "https:") return null;
	// A bare word is a typo more often than an intranet host.
	if (!url.hostname.includes(".") && url.hostname !== "localhost") return null;
	return url.href;
}

/** How a link reads on the page: its label, else the address without its scheme. */
export function courseLinkText(link: CourseLink): string {
	if (link.label) return link.label;
	if (link.url.startsWith("mailto:")) return link.url.slice("mailto:".length);
	try {
		const url = new URL(link.url);
		const rest = `${url.pathname}${url.search}`;
		return `${url.host}${rest === "/" ? "" : rest}`;
	} catch {
		return link.url;
	}
}

export function parseCourseInfoUpdate(raw: unknown): CourseInfoUpdate {
	if (!raw || typeof raw !== "object") throw new BookInputError("body must be an object");
	const body = raw as Record<string, unknown>;
	const out: CourseInfoUpdate = {};
	if (body.links !== undefined) {
		if (!Array.isArray(body.links)) throw new BookInputError("links must be a list");
		if (body.links.length > COURSE_LINKS_MAX) throw new BookInputError(`A course holds at most ${COURSE_LINKS_MAX} links.`);
		out.links = body.links.map((entry: unknown): CourseLink => {
			if (!entry || typeof entry !== "object") throw new BookInputError("each link must be an object");
			const { label, url } = entry as Record<string, unknown>;
			if (typeof url !== "string") throw new BookInputError("each link needs an address");
			const href = normalizeCourseLinkUrl(url);
			if (!href) throw new BookInputError("A link's address is not a web address.");
			if (label !== undefined && typeof label !== "string") throw new BookInputError("a link's label must be text");
			const text = (label ?? "").replace(/\s+/g, " ").trim();
			if (text.length > COURSE_LINK_LABEL_MAX_CHARS) throw new BookInputError(`A link's name exceeds ${COURSE_LINK_LABEL_MAX_CHARS} characters.`);
			return { label: text, url: href };
		});
	}
	if (body.notes !== undefined) {
		if (typeof body.notes !== "string") throw new BookInputError("notes must be text");
		if (body.notes.length > COURSE_NOTES_MAX_CHARS) throw new BookInputError(`The notes exceed ${COURSE_NOTES_MAX_CHARS} characters.`);
		out.notes = body.notes;
	}
	if (Object.keys(out).length === 0) throw new BookInputError("nothing to update");
	return out;
}

export function applyCourseInfoUpdate(current: CourseInfo, update: CourseInfoUpdate, now: string): CourseInfo {
	return {
		links: update.links ?? current.links,
		notes: update.notes ?? current.notes,
		updatedAt: now,
	};
}

/** A stored file as course info: unreadable parts are dropped, never trusted. */
export function readCourseInfoFile(parsed: unknown): CourseInfo {
	if (!parsed || typeof parsed !== "object") return emptyCourseInfo();
	const file = parsed as Record<string, unknown>;
	const links = Array.isArray(file.links)
		? file.links.flatMap((entry: unknown): CourseLink[] => {
			if (!entry || typeof entry !== "object") return [];
			const { label, url } = entry as Record<string, unknown>;
			const href = typeof url === "string" ? normalizeCourseLinkUrl(url) : null;
			return href ? [{ label: typeof label === "string" ? label.slice(0, COURSE_LINK_LABEL_MAX_CHARS) : "", url: href }] : [];
		}).slice(0, COURSE_LINKS_MAX)
		: [];
	return {
		links,
		notes: typeof file.notes === "string" ? file.notes.slice(0, COURSE_NOTES_MAX_CHARS) : "",
		updatedAt: typeof file.updatedAt === "string" ? file.updatedAt : null,
	};
}

// ─── ids ─────────────────────────────────────────────────────────────────────

const BOOK_ID_RE = /^book_[a-z0-9]{1,16}_[a-f0-9]{8}$/;
const THREAD_ID_RE = /^bt_[a-z0-9]{1,16}_[a-f0-9]{8}$/;
const HIGHLIGHT_ID_RE = /^bh_[a-z0-9]{1,16}_[a-f0-9]{8}$/;
const ENTRY_ID_RE = /^be_[a-z0-9]{1,16}_[a-f0-9]{8}$/;
const NOTE_ID_RE = /^bn_[a-z0-9]{1,16}_[a-f0-9]{8}$/;
/** Session folder ids, as the source organization mints them. */
const COURSE_ID_RE = /^folder_[A-Za-z0-9-]{1,64}$/;
const IMAGE_ID_RE = /^[a-f0-9]{64}$/;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function isBookId(value: unknown): value is string {
	return typeof value === "string" && BOOK_ID_RE.test(value);
}
export function isBookThreadId(value: unknown): value is string {
	return typeof value === "string" && THREAD_ID_RE.test(value);
}
export function isBookImageId(value: unknown): value is string {
	return typeof value === "string" && IMAGE_ID_RE.test(value);
}
export function isBookHighlightId(value: unknown): value is string {
	return typeof value === "string" && HIGHLIGHT_ID_RE.test(value);
}
export function isBookEntryId(value: unknown): value is string {
	return typeof value === "string" && ENTRY_ID_RE.test(value);
}
export function isBookNoteId(value: unknown): value is string {
	return typeof value === "string" && NOTE_ID_RE.test(value);
}
export function isCourseId(value: unknown): value is string {
	return typeof value === "string" && COURSE_ID_RE.test(value);
}
export function isBookHighlightColor(value: unknown): value is BookHighlightColor {
	return typeof value === "string" && (BOOK_HIGHLIGHT_COLORS as readonly string[]).includes(value);
}

function suffix(): string {
	return crypto.randomUUID().replace(/-/g, "").slice(0, 8);
}
export function newBookId(): string {
	return `book_${Date.now().toString(36)}_${suffix()}`;
}
export function newBookThreadId(): string {
	return `bt_${Date.now().toString(36)}_${suffix()}`;
}
export function newBookMessageId(): string {
	return `bm_${Date.now().toString(36)}_${suffix()}`;
}
export function newBookEntryId(): string {
	return `be_${Date.now().toString(36)}_${suffix()}`;
}
export function newBookNoteId(): string {
	return `bn_${Date.now().toString(36)}_${suffix()}`;
}
export function newBookHighlightId(): string {
	return `bh_${Date.now().toString(36)}_${suffix()}`;
}

// ─── input ───────────────────────────────────────────────────────────────────

export class BookInputError extends Error {}

/** The default title: the file name without its directory or `.pdf`. */
export function bookTitleFromPath(filePath: string): string {
	const name = filePath.split(/[\\/]/).filter(Boolean).pop() ?? "";
	const stem = name.replace(/\.pdf$/i, "").replace(/[_]+/g, " ").trim();
	return (stem || name || "Untitled book").slice(0, BOOK_TITLE_MAX_CHARS);
}

function parseTitle(raw: unknown): string {
	if (typeof raw !== "string" || !raw.trim()) throw new BookInputError("title must be a non-empty string");
	const title = raw.trim().replace(/\s+/g, " ");
	if (title.length > BOOK_TITLE_MAX_CHARS) throw new BookInputError(`title exceeds ${BOOK_TITLE_MAX_CHARS} characters`);
	return title;
}

function parsePath(raw: unknown): string {
	if (typeof raw !== "string" || !raw.trim()) throw new BookInputError("path must be a non-empty string");
	// Pasted paths often arrive wrapped in quotes (Explorer's "Copy as path").
	const value = raw.trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1").trim();
	if (!value || value.includes("\0")) throw new BookInputError("path is invalid");
	if (value.length > 4096) throw new BookInputError("path is too long");
	return value;
}

export interface BookAddInput {
	path: string;
	title?: string;
	/** File the book under this course. */
	courseId?: string;
	/** Keep the app's own copy of the PDF (the default over HTTP), or only point at the file. */
	copy?: boolean;
}

function parseCourseId(raw: unknown): string {
	if (!isCourseId(raw)) throw new BookInputError("courseId is invalid");
	return raw;
}

export function parseBookAddInput(raw: unknown): BookAddInput {
	if (!raw || typeof raw !== "object") throw new BookInputError("body must be an object");
	const body = raw as Record<string, unknown>;
	return {
		path: parsePath(body.path),
		...(body.title !== undefined ? { title: parseTitle(body.title) } : {}),
		...(body.courseId !== undefined && body.courseId !== null ? { courseId: parseCourseId(body.courseId) } : {}),
		copy: parseFlag(body.copy, "copy", true),
	};
}

function parseFlag(raw: unknown, name: string, fallback: boolean): boolean {
	if (raw === undefined) return fallback;
	if (typeof raw !== "boolean") throw new BookInputError(`${name} must be a boolean`);
	return raw;
}

/** One piece of a PDF sent by the browser. The last piece completes the book. */
export interface BookUploadInput {
	uploadId: string;
	/** The file's name, for the book's title. */
	name: string;
	offset: number;
	total: number;
	courseId?: string;
}

/** The query of POST /api/books/upload. */
export function parseBookUploadInput(query: URLSearchParams): BookUploadInput {
	const uploadId = query.get("id") ?? "";
	if (!/^[a-z0-9]{8,40}$/.test(uploadId)) throw new BookInputError("id is invalid");
	const name = (query.get("name") ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, BOOK_TITLE_MAX_CHARS);
	if (!name) throw new BookInputError("name must be a non-empty string");
	const number = (key: string) => { const value = Number(query.get(key)); if (!Number.isSafeInteger(value) || value < 0) throw new BookInputError(`${key} must be a non-negative integer`); return value; };
	const offset = number("offset");
	const total = number("total");
	if (total === 0) throw new BookInputError("That file is empty.");
	if (total > BOOK_UPLOAD_MAX_BYTES) throw new BookInputError("That file is too large.");
	if (offset >= total) throw new BookInputError("offset is past the end of the file");
	const courseId = query.get("courseId");
	return { uploadId, name, offset, total, ...(courseId ? { courseId: parseCourseId(courseId) } : {}) };
}

export interface BookUpdateInput {
	title?: string;
	/** Point the book at the PDF's new location. */
	path?: string;
	lastPage?: number;
	pageCount?: number;
	/** Stamp openedAt with the current time. */
	opened?: boolean;
	/** File the book under a course; null takes it out of its course. */
	courseId?: string | null;
	/** Bring the PDF into the app: from now on the book reads its own copy. */
	copy?: true;
}

function parsePageNumber(raw: unknown, name: string): number {
	if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1 || raw > 1_000_000) {
		throw new BookInputError(`${name} must be a positive integer`);
	}
	return raw;
}

export function parseBookUpdateInput(raw: unknown): BookUpdateInput {
	if (!raw || typeof raw !== "object") throw new BookInputError("body must be an object");
	const body = raw as Record<string, unknown>;
	const out: BookUpdateInput = {};
	if (body.title !== undefined) out.title = parseTitle(body.title);
	if (body.path !== undefined) out.path = parsePath(body.path);
	if (body.lastPage !== undefined) out.lastPage = parsePageNumber(body.lastPage, "lastPage");
	if (body.pageCount !== undefined) out.pageCount = parsePageNumber(body.pageCount, "pageCount");
	if (body.opened !== undefined) {
		if (typeof body.opened !== "boolean") throw new BookInputError("opened must be a boolean");
		out.opened = body.opened;
	}
	if (body.courseId !== undefined) out.courseId = body.courseId === null ? null : parseCourseId(body.courseId);
	if (body.copy !== undefined) {
		if (body.copy !== true) throw new BookInputError("copy can only be true");
		out.copy = true;
	}
	if (Object.keys(out).length === 0) throw new BookInputError("nothing to update");
	return out;
}

/** Clamp a rectangle into the page and reject degenerate ones. */
export function parseBookRegion(raw: unknown): BookRegion {
	if (!raw || typeof raw !== "object") throw new BookInputError("region must be an object");
	const r = raw as Record<string, unknown>;
	const numbers = [r.x, r.y, r.width, r.height];
	if (numbers.some((n) => typeof n !== "number" || !Number.isFinite(n))) throw new BookInputError("region needs finite x, y, width and height");
	const [rx, ry, rw, rh] = numbers as [number, number, number, number];
	const x = Math.min(Math.max(rx, 0), 1);
	const y = Math.min(Math.max(ry, 0), 1);
	const width = Math.min(Math.max(rw, 0), 1 - x);
	const height = Math.min(Math.max(rh, 0), 1 - y);
	if (width < BOOK_REGION_MIN_FRACTION || height < BOOK_REGION_MIN_FRACTION) throw new BookInputError("region is too small");
	const round = (n: number) => Math.round(n * 1e5) / 1e5;
	return { x: round(x), y: round(y), width: round(width), height: round(height) };
}

export interface BookHighlightInput {
	page: number;
	region: BookRegion;
	color: BookHighlightColor;
}

function parseHighlightColor(raw: unknown): BookHighlightColor {
	if (!isBookHighlightColor(raw)) throw new BookInputError(`color must be one of ${BOOK_HIGHLIGHT_COLORS.join(", ")}`);
	return raw;
}

/** POST body: mark a region. An absent color is the first ink. */
export function parseBookHighlightInput(raw: unknown): BookHighlightInput {
	if (!raw || typeof raw !== "object") throw new BookInputError("body must be an object");
	const body = raw as Record<string, unknown>;
	return {
		page: parsePageNumber(body.page, "page"),
		region: parseBookRegion(body.region),
		color: body.color === undefined ? BOOK_HIGHLIGHT_COLORS[0] : parseHighlightColor(body.color),
	};
}

/** PATCH body: the only thing a highlight can change is its ink. */
export function parseBookHighlightUpdate(raw: unknown): { color: BookHighlightColor } {
	if (!raw || typeof raw !== "object") throw new BookInputError("body must be an object");
	return { color: parseHighlightColor((raw as Record<string, unknown>).color) };
}

/** An image exactly as the reader captured it. The server verifies the
 *  bytes against the declared format before storing anything. */
export interface BookImageInput {
	mimeType: "image/png" | "image/jpeg";
	/** Base64, no data-URL prefix. */
	data: string;
}

function parseImage(raw: unknown, name: string): BookImageInput {
	if (!raw || typeof raw !== "object") throw new BookInputError(`${name} must be an object`);
	const image = raw as Record<string, unknown>;
	if (image.mimeType !== "image/png" && image.mimeType !== "image/jpeg") throw new BookInputError(`${name}.mimeType must be image/png or image/jpeg`);
	if (typeof image.data !== "string" || !image.data) throw new BookInputError(`${name}.data must be base64 text`);
	if (image.data.length > BOOK_IMAGE_MAX_BASE64_CHARS) throw new BookInputError(`${name} is too large`);
	if (!/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) throw new BookInputError(`${name}.data is not base64`);
	return { mimeType: image.mimeType, data: image.data };
}

function clipContext(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const text = raw.replace(/\u0000/g, "").trim();
	if (!text) return undefined;
	return text.length > BOOK_CONTEXT_MAX_CHARS ? `${text.slice(0, BOOK_CONTEXT_MAX_CHARS)}…` : text;
}

function parseContext(raw: unknown): BookThreadContext | undefined {
	if (raw === undefined || raw === null) return undefined;
	if (typeof raw !== "object") throw new BookInputError("context must be an object");
	const c = raw as Record<string, unknown>;
	const out: BookThreadContext = {};
	const page = clipContext(c.page);
	const previous = clipContext(c.previous);
	const next = clipContext(c.next);
	if (page) out.page = page;
	if (previous) out.previous = previous;
	if (next) out.next = next;
	return Object.keys(out).length > 0 ? out : undefined;
}

/** POST body: pin a new, empty remark to a region. */
export function parseBookNoteInput(raw: unknown): { page: number; region: BookRegion } {
	if (!raw || typeof raw !== "object") throw new BookInputError("body must be an object");
	const body = raw as Record<string, unknown>;
	return { page: parsePageNumber(body.page, "page"), region: parseBookRegion(body.region) };
}

export interface BookNoteUpdate {
	text?: string;
	addImages?: BookImageInput[];
	/** Image ids to take out of the note. */
	removeImages?: string[];
}

/** PATCH body: rewrite a remark's text, add pictures to it, or remove some. */
export function parseBookNoteUpdate(raw: unknown): BookNoteUpdate {
	if (!raw || typeof raw !== "object") throw new BookInputError("body must be an object");
	const body = raw as Record<string, unknown>;
	const out: BookNoteUpdate = {};
	if (body.text !== undefined) {
		if (typeof body.text !== "string") throw new BookInputError("text must be a string");
		if (body.text.length > BOOK_NOTE_MAX_CHARS) throw new BookInputError(`text exceeds ${BOOK_NOTE_MAX_CHARS} characters`);
		out.text = body.text.replace(/\u0000/g, "");
	}
	if (body.addImages !== undefined) {
		if (!Array.isArray(body.addImages) || body.addImages.length === 0 || body.addImages.length > BOOK_NOTE_MAX_IMAGES_PER_REQUEST) {
			throw new BookInputError(`addImages must hold 1 to ${BOOK_NOTE_MAX_IMAGES_PER_REQUEST} images`);
		}
		out.addImages = body.addImages.map((image, index) => parseImage(image, `addImages[${index}]`));
	}
	if (body.removeImages !== undefined) {
		if (!Array.isArray(body.removeImages) || body.removeImages.length === 0 || !body.removeImages.every(isBookImageId)) throw new BookInputError("removeImages must list image ids");
		out.removeImages = body.removeImages as string[];
	}
	if (Object.keys(out).length === 0) throw new BookInputError("nothing to update");
	return out;
}

/** POST body: save a region of a page to the theorem bank. */
export interface BookEntryInput {
	page: number;
	region: BookRegion;
	crop: BookImageInput;
	pageImage?: BookImageInput;
}

export function parseBookEntryInput(raw: unknown): BookEntryInput {
	if (!raw || typeof raw !== "object") throw new BookInputError("body must be an object");
	const body = raw as Record<string, unknown>;
	const pageImage = body.pageImage === undefined || body.pageImage === null ? undefined : parseImage(body.pageImage, "pageImage");
	return { page: parsePageNumber(body.page, "page"), region: parseBookRegion(body.region), crop: parseImage(body.crop, "crop"), ...(pageImage ? { pageImage } : {}) };
}

export interface BookEntryUpdate {
	kind?: BookEntryKind;
	label?: string;
	title?: string;
	statement?: string;
}

function shortText(raw: unknown, name: string, max: number): string {
	if (typeof raw !== "string") throw new BookInputError(`${name} must be a string`);
	const value = raw.trim().replace(/\s+/g, " ");
	if (value.length > max) throw new BookInputError(`${name} exceeds ${max} characters`);
	return value;
}

/** PATCH body: correct what the transcription got wrong. */
export function parseBookEntryUpdate(raw: unknown): BookEntryUpdate {
	if (!raw || typeof raw !== "object") throw new BookInputError("body must be an object");
	const body = raw as Record<string, unknown>;
	const out: BookEntryUpdate = {};
	if (body.kind !== undefined) {
		if (!(BOOK_ENTRY_KINDS as readonly unknown[]).includes(body.kind)) throw new BookInputError(`kind must be one of ${BOOK_ENTRY_KINDS.join(", ")}`);
		out.kind = body.kind as BookEntryKind;
	}
	if (body.label !== undefined) out.label = shortText(body.label, "label", 80);
	if (body.title !== undefined) out.title = shortText(body.title, "title", 200);
	if (body.statement !== undefined) {
		if (typeof body.statement !== "string" || body.statement.length > BOOK_CONTEXT_MAX_CHARS) throw new BookInputError("statement is invalid or too long");
		out.statement = body.statement.trim();
	}
	if (Object.keys(out).length === 0) throw new BookInputError("nothing to update");
	return out;
}

/** POST body: the learner's verdict on one recall. */
export function parseBookEntryReview(raw: unknown): { rating: BookEntryRating; threadId?: string } {
	if (!raw || typeof raw !== "object") throw new BookInputError("body must be an object");
	const body = raw as Record<string, unknown>;
	if (!(BOOK_ENTRY_RATINGS as readonly unknown[]).includes(body.rating)) throw new BookInputError(`rating must be one of ${BOOK_ENTRY_RATINGS.join(", ")}`);
	if (body.threadId !== undefined && !isBookThreadId(body.threadId)) throw new BookInputError("threadId is invalid");
	return { rating: body.rating as BookEntryRating, ...(typeof body.threadId === "string" ? { threadId: body.threadId } : {}) };
}

/** What a model's description of a saved region must look like before it is
 *  trusted: unknown kinds fall back to "other", strings are trimmed and capped. */
export function sanitizeBookEntryDescription(raw: unknown): { kind: BookEntryKind; label: string; title: string; statement: string } | null {
	if (!raw || typeof raw !== "object") return null;
	const value = raw as Record<string, unknown>;
	const text = (field: unknown, max: number) => typeof field === "string" ? field.trim().slice(0, max) : "";
	const kind = (BOOK_ENTRY_KINDS as readonly unknown[]).includes(value.kind) ? value.kind as BookEntryKind : "other";
	const description = { kind, label: text(value.label, 80).replace(/\s+/g, " "), title: text(value.title, 200).replace(/\s+/g, " "), statement: text(value.statement, BOOK_CONTEXT_MAX_CHARS) };
	return description.label || description.title || description.statement ? description : null;
}

/** One ask: the first question on a freshly selected region, a follow-up
 *  in an existing thread, a retry of a thread's failed last answer, or a
 *  bank entry stated from memory. */
export type BookAskInput =
	| { kind: "recall"; entryId: string; text: string; requestId?: string }
	| { kind: "open"; page: number; region: BookRegion; crop: BookImageInput; pageImage?: BookImageInput; context?: BookThreadContext; mode?: "explain" | "teaser"; text: string; requestId?: string }
	| { kind: "follow-up"; threadId: string; text: string; requestId?: string }
	| { kind: "retry"; threadId: string; requestId?: string };

export function parseBookAskInput(raw: unknown): BookAskInput {
	if (!raw || typeof raw !== "object") throw new BookInputError("body must be an object");
	const body = raw as Record<string, unknown>;
	if (body.requestId !== undefined && (typeof body.requestId !== "string" || !REQUEST_ID_RE.test(body.requestId))) throw new BookInputError("requestId is invalid");
	const request = typeof body.requestId === "string" ? { requestId: body.requestId } : {};
	if (body.retry === true) {
		if (!isBookThreadId(body.threadId)) throw new BookInputError("retry needs a valid threadId");
		return { kind: "retry", threadId: body.threadId, ...request };
	}
	// A teaser needs no words from the learner: the request itself is the ask.
	const teaser = body.mode === "teaser" && body.threadId === undefined && body.entryId === undefined;
	const text = (typeof body.text === "string" ? body.text.trim() : "") || (teaser ? BOOK_TEASER_REQUEST : "");
	if (!text) throw new BookInputError("text must be a non-empty string");
	if (text.length > BOOK_QUESTION_MAX_CHARS) throw new BookInputError(`text exceeds ${BOOK_QUESTION_MAX_CHARS} characters`);
	if (body.threadId !== undefined) {
		if (!isBookThreadId(body.threadId)) throw new BookInputError("threadId is invalid");
		return { kind: "follow-up", threadId: body.threadId, text, ...request };
	}
	if (body.entryId !== undefined) {
		if (!isBookEntryId(body.entryId)) throw new BookInputError("entryId is invalid");
		return { kind: "recall", entryId: body.entryId, text, ...request };
	}
	const pageImage = body.pageImage === undefined || body.pageImage === null ? undefined : parseImage(body.pageImage, "pageImage");
	const context = parseContext(body.context);
	if (body.mode !== undefined && body.mode !== "ask" && body.mode !== "explain" && body.mode !== "teaser") throw new BookInputError("mode must be ask, explain or teaser");
	return {
		kind: "open",
		...(body.mode === "explain" || body.mode === "teaser" ? { mode: body.mode } : {}),
		page: parsePageNumber(body.page, "page"),
		region: parseBookRegion(body.region),
		crop: parseImage(body.crop, "crop"),
		...(pageImage ? { pageImage } : {}),
		...(context ? { context } : {}),
		text,
		...request,
	};
}

/** Does the thread end in a question still waiting for an answer? */
export function bookThreadAwaitsAnswer(thread: BookThread): boolean {
	return thread.messages.at(-1)?.role === "user";
}

// ─── the model's view of a thread ────────────────────────────────────────────

/** The text that frames a thread's opening images for the model. */
export function bookThreadPreamble(book: Pick<BookRecord, "title" | "pageCount">, thread: Pick<BookThread, "page">): string {
	const of = book.pageCount ? ` of ${book.pageCount}` : "";
	return `The learner is reading "${book.title}" and is on page ${thread.page}${of} of the PDF. (PDF page numbers can differ from the numbers printed on the pages.)`;
}

/** The extracted text near the selection, as one tagged block, or "". */
export function bookContextBlock(thread: Pick<BookThread, "page" | "context">): string {
	const c = thread.context;
	if (!c) return "";
	const parts: string[] = [];
	if (c.previous) parts.push(`<page_text page="${thread.page - 1}">\n${c.previous}\n</page_text>`);
	if (c.page) parts.push(`<page_text page="${thread.page}">\n${c.page}\n</page_text>`);
	if (c.next) parts.push(`<page_text page="${thread.page + 1}">\n${c.next}\n</page_text>`);
	if (parts.length === 0) return "";
	return `Text extracted from the PDF around the selection. Extraction garbles formulas and can scramble reading order, so read the mathematics from the images and use this text only for prose, numbering and cross-references.\n\n${parts.join("\n\n")}`;
}

// ─── byte ranges (the PDF file route) ────────────────────────────────────────

export type ByteRange =
	| { kind: "full" }
	| { kind: "partial"; start: number; end: number }
	| { kind: "unsatisfiable" };

/** Parse a single-range `Range` header against a file of `size` bytes.
 *  Multi-range and malformed headers fall back to the whole file, which
 *  HTTP permits; a range entirely past the end is unsatisfiable. */
export function parseByteRange(header: string | null | undefined, size: number): ByteRange {
	if (!header) return { kind: "full" };
	const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
	if (!match) return { kind: "full" };
	const [, first, last] = match as unknown as [string, string, string];
	if (first === "" && last === "") return { kind: "full" };
	if (size <= 0) return { kind: "unsatisfiable" };
	if (first === "") {
		const length = Number(last);
		if (!Number.isSafeInteger(length) || length <= 0) return { kind: "unsatisfiable" };
		return { kind: "partial", start: Math.max(0, size - length), end: size - 1 };
	}
	const start = Number(first);
	if (!Number.isSafeInteger(start) || start >= size) return { kind: "unsatisfiable" };
	const requestedEnd = last === "" ? size - 1 : Number(last);
	if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) return { kind: "full" };
	return { kind: "partial", start, end: Math.min(requestedEnd, size - 1) };
}

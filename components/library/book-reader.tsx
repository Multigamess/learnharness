"use client";

/**
 * THE READER (books wave): a book's PDF beside the questions pinned to it.
 *
 * Drag a rectangle over anything on a page — a formula, a proof step, a
 * figure — and a small toolbar offers to ask about it or highlight it. A
 * question opens a thread in the panel on the right; the region travels to
 * the model as an image, so mathematics and scanned pages work the same.
 * Threads and highlights stay pinned to their page.
 */
import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BookmarkIcon, CheckIcon, LightbulbIcon, ListChecksIcon, ListTreeIcon, MessageCircleQuestionIcon, MinusIcon, PlusIcon, RefreshCwIcon, XIcon } from "lucide-react";
import {
	BOOK_CONTEXT_MAX_CHARS, isEntryDue, sectionKeys, sectionProgress, toggleSection, type BookContents, type BookContentsEntry, type BookExercise, type BookDetail, type BookEntry, type BookEntryRating, type BookEntryUpdate, type BookHighlight, type BookHighlightColor, type BookImageInput, type BookRegion,
	type BookNote, type BookNoteUpdate, type BookThread, type BookThreadContext,
} from "@/src/core";
import { TopBar } from "@/components/top-bar";
import { BrailleSpinner } from "@/components/braille-spinner";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { capturePage, captureRegion, exerciseSpots, openBookPdf, outlinePage, pageSize, pageText, readOutline, type OutlineEntry, type PageSize, type PDFDocumentProxy } from "./pdf";
import { ExerciseList } from "./exercise-list";
import { ProgressBar } from "./progress-bar";
import { useBookProgress } from "./use-book-progress";
import { PdfPage, type ReaderSelection } from "./pdf-page";
import { PdfPathPicker } from "./pick-pdf";
import { ThreadPanel, type PanelView, type ReaderDraft } from "./thread-panel";
import { useBookThreads } from "./use-book-threads";
import { t } from "@/components/i18n";

/** Room beside the page for the thread markers. */
const GUTTER_PX = 44;
const FIT_MAX_PX = 1100;
const FIT_MIN_PX = 320;
/** Below this reader width there is no room for a side panel next to a readable page:
 *  questions dock under the PDF and the contents list floats over it. */
const WIDE_READER_PX = 1000;
const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const ZOOM_MIN = ZOOM_STEPS[0] ?? 0.5;
const ZOOM_MAX = ZOOM_STEPS[ZOOM_STEPS.length - 1] ?? 3;
/** Zoom per pixel of wheel travel when pinching. A touchpad pinch sends a few pixels per
 *  event; one notch of a mouse wheel (with Ctrl) is capped so it moves one modest step. */
const PINCH_SPEED = 0.01;
const PINCH_EVENT_CAP_PX = 25;
const NO_THREADS: readonly BookThread[] = [];
const NO_HIGHLIGHTS: readonly BookHighlight[] = [];
const NO_ENTRIES: readonly BookEntry[] = [];
const NO_NOTES: readonly BookNote[] = [];
const NO_EXERCISES: readonly BookExercise[] = [];
/** A teaser asked from the top bar is about the page as a whole. */
const FULL_PAGE: BookRegion = { x: 0, y: 0, width: 1, height: 1 };
/** A note is saved this long after the last keystroke. */
const NOTE_SAVE_DELAY_MS = 700;

type PageSelection = ReaderSelection & { page: number };

async function failureOf(res: Response): Promise<string> {
	try {
		const body = await res.json() as { error?: unknown };
		// Server messages are English sources too: shown in the interface language when the dictionary knows them.
		if (typeof body.error === "string" && body.error) return t(body.error);
	} catch { /* not JSON */ }
	return t("The request failed ({0}).", [res.status]);
}

function describePdfError(error: unknown): string {
	const name = (error as { name?: string } | null)?.name;
	if (name === "PasswordException") return t("This PDF is password protected. Remove the password to read it here.");
	if (name === "InvalidPDFException") return t("This file is not a readable PDF.");
	if (name === "ResponseException" || name === "BookFileError") return t("The PDF could not be read from its saved location.");
	return t("The PDF could not be opened.");
}

function clip(text: string): string | undefined {
	const value = text.trim();
	if (!value) return undefined;
	return value.length > BOOK_CONTEXT_MAX_CHARS ? value.slice(0, BOOK_CONTEXT_MAX_CHARS) : value;
}

export function BookReader({ bookId }: { bookId: string }) {
	const api = `/api/books/${encodeURIComponent(bookId)}`;

	// ── the record ──────────────────────────────────────────────────────────
	const [detail, setDetail] = useState<BookDetail | null>(null);
	const [recordError, setRecordError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [highlights, setHighlights] = useState<BookHighlight[]>([]);
	const highlightsRef = useRef(highlights);
	highlightsRef.current = highlights;
	const [entries, setEntries] = useState<BookEntry[]>([]);
	/** Regions being saved to the bank right now (the model is reading them). */
	const [savingEntries, setSavingEntries] = useState(0);
	const [notes, setNotes] = useState<BookNote[]>([]);
	const notesRef = useRef(notes);
	notesRef.current = notes;
	/** Contents read from the printed contents page, for a PDF without bookmarks. */
	const [printedContents, setPrintedContents] = useState<BookContents | null>(null);
	const loadRecord = useCallback(async () => {
		try {
			const res = await fetch(api, { cache: "no-store" });
			if (!res.ok) { setRecordError(res.status === 404 ? t("This book is no longer in the library.") : await failureOf(res)); return; }
			const loaded = await res.json() as BookDetail;
			setDetail(loaded);
			setHighlights(loaded.book.highlights ?? []);
			setEntries(loaded.book.entries ?? []);
			setNotes(loaded.book.notes ?? []);
			setPrintedContents(loaded.book.contents ?? null);
			setRecordError(null);
		} catch {
			setRecordError(t("The book could not be loaded. Check that the app is still running."));
		}
	}, [api]);
	useEffect(() => { void loadRecord(); }, [loadRecord]);
	const threads = useBookThreads(bookId, detail);
	// Stable across renders, unlike the `threads` object itself: callbacks handed to the
	// memoized pages must not change identity on every scroll.
	const { open: openThread, clearOpenError } = threads;
	const patch = useCallback((body: Record<string, unknown>, keepalive = false) => fetch(api, {
		method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive,
	}), [api]);
	/** Finished sections and done exercises. */
	const tracking = useBookProgress(bookId, failureOf, setNotice);
	// Stable, unlike the `tracking` object itself.
	const { reload: reloadProgress, cycleExercise } = tracking;

	// ── the document ────────────────────────────────────────────────────────
	const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
	const [baseSize, setBaseSize] = useState<PageSize | null>(null);
	const [pdfError, setPdfError] = useState<string | null>(null);
	const [sizes, setSizes] = useState<ReadonlyMap<number, PageSize>>(new Map());
	const available = detail?.available === true;
	const savedPath = detail?.book.path;
	/** Bumped by "Try again" to reopen the document. */
	const [openAttempt, setOpenAttempt] = useState(0);
	useEffect(() => {
		if (!available) return;
		let cancelled = false;
		let destroy: (() => Promise<void>) | undefined;
		setPdfError(null);
		void (async () => {
			try {
				// A range that fails after opening: the file moved or the server stopped. Show why,
				// and re-read the record, which says whether the PDF is still at its path.
				const opened = await openBookPdf(bookId, (error) => {
					if (cancelled) return;
					setPdfError(describePdfError(error));
					setDoc(null);
					void loadRecord();
				});
				if (cancelled) { void opened.destroy(); return; }
				destroy = opened.destroy;
				const first = pageSize(await opened.doc.getPage(1));
				if (cancelled) return;
				setSizes(new Map());
				setBaseSize(first);
				setDoc(opened.doc);
				void patch({ opened: true, pageCount: opened.doc.numPages }).catch(() => {});
			} catch (error) {
				if (!cancelled) setPdfError(describePdfError(error));
			}
		})();
		return () => {
			cancelled = true;
			setDoc(null);
			void destroy?.().catch(() => {});
		};
		// savedPath: a relocated book reopens from its new file.
	}, [bookId, available, savedPath, patch, loadRecord, openAttempt]);
	const numPages = doc?.numPages ?? 0;

	const onSize = useCallback((pageNumber: number, size: PageSize) => {
		setSizes((current) => {
			const known = current.get(pageNumber);
			if (known && Math.abs(known.width - size.width) < 0.5 && Math.abs(known.height - size.height) < 0.5) return current;
			const next = new Map(current);
			next.set(pageNumber, size);
			return next;
		});
	}, []);

	// ── layout ──────────────────────────────────────────────────────────────
	const scroller = useRef<HTMLDivElement>(null);
	const elements = useRef(new Map<number, HTMLDivElement>());
	const observer = useRef<IntersectionObserver | null>(null);
	const [containerWidth, setContainerWidth] = useState(0);
	const [zoom, setZoom] = useState(1);
	const [visible, setVisible] = useState<ReadonlySet<number>>(new Set());
	const [currentPage, setCurrentPage] = useState(1);
	/** Where the reader is, as a page and a fraction of it: survives zoom and resize. */
	const anchor = useRef<{ page: number; offset: number } | null>(null);
	const zoomRef = useRef(zoom);
	zoomRef.current = zoom;
	/** The zoom a pinch has asked for and the screen has not shown yet. */
	const pinchZoom = useRef<number | null>(null);
	/** Under the pointer during a pinch: a page, where on it (fractions), and where in the view. */
	const pinchAnchor = useRef<{ page: number; fx: number; fy: number; x: number; y: number } | null>(null);
	const ready = doc !== null && baseSize !== null;
	const body = useRef<HTMLDivElement>(null);
	const [bodyWidth, setBodyWidth] = useState(0);
	useEffect(() => {
		const element = body.current;
		if (!element) return;
		setBodyWidth(element.clientWidth);
		const resize = new ResizeObserver(() => setBodyWidth(element.clientWidth));
		resize.observe(element);
		return () => resize.disconnect();
	}, []);
	/** Unmeasured counts as wide, so a wide window never flashes the narrow layout. */
	const wide = bodyWidth === 0 || bodyWidth >= WIDE_READER_PX;

	useEffect(() => {
		const element = scroller.current;
		if (!element || !ready) return;
		let frame = 0;
		const measure = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => setContainerWidth(element.clientWidth)); };
		setContainerWidth(element.clientWidth);
		const resize = new ResizeObserver(measure);
		resize.observe(element);
		return () => { cancelAnimationFrame(frame); resize.disconnect(); };
	}, [ready]);

	const fit = Math.min(FIT_MAX_PX, Math.max(FIT_MIN_PX, containerWidth - 2 * GUTTER_PX));
	/** CSS pixels per PDF point. */
	const pageScale = baseSize && containerWidth > 0 ? (fit / baseSize.width) * zoom : 0;

	useEffect(() => {
		const root = scroller.current;
		if (!root || !ready) return;
		const watcher = new IntersectionObserver((entries) => {
			setVisible((current) => {
				let next: Set<number> | null = null;
				for (const entry of entries) {
					const page = Number((entry.target as HTMLElement).dataset.page);
					if (entry.isIntersecting === current.has(page)) continue;
					next ??= new Set(current);
					if (entry.isIntersecting) next.add(page); else next.delete(page);
				}
				return next ?? current;
			});
		}, { root, rootMargin: "100% 0px" });
		observer.current = watcher;
		for (const element of elements.current.values()) watcher.observe(element);
		return () => { watcher.disconnect(); observer.current = null; setVisible(new Set()); };
	}, [ready]);

	const register = useCallback((pageNumber: number, element: HTMLDivElement | null) => {
		const previous = elements.current.get(pageNumber);
		if (previous === (element ?? undefined)) return;
		if (previous) observer.current?.unobserve(previous);
		if (element) { elements.current.set(pageNumber, element); observer.current?.observe(element); }
		else elements.current.delete(pageNumber);
	}, []);

	/** The page at a height in the scrolled content: the last one starting at or above it. */
	const pageAt = useCallback((contentY: number) => {
		let low = 1;
		let high = Math.max(numPages, 1);
		while (low < high) {
			const middle = (low + high + 1) >> 1;
			const element = elements.current.get(middle);
			if (element && element.offsetTop <= contentY) low = middle; else high = middle - 1;
		}
		return low;
	}, [numPages]);

	const locate = useCallback(() => {
		const root = scroller.current;
		if (!root || numPages === 0) return;
		const low = pageAt(root.scrollTop + root.clientHeight * 0.3);
		const element = elements.current.get(low);
		if (element && element.offsetHeight > 0) anchor.current = { page: low, offset: (root.scrollTop - element.offsetTop) / element.offsetHeight };
		setCurrentPage(low);
	}, [numPages, pageAt]);

	/** The reading position the record holds; null until the book has opened. */
	const savedPage = useRef<number | null>(null);
	// Open at the saved reading position; keep the place across zoom and resize.
	const restored = useRef(false);
	useLayoutEffect(() => {
		const root = scroller.current;
		if (!root || pageScale <= 0 || numPages === 0) return;
		if (!restored.current) {
			restored.current = true;
			const last = detail?.book.lastPage;
			anchor.current = { page: Math.min(Math.max(last ?? 1, 1), numPages), offset: 0 };
			// The position the record already holds: only a move away from it is worth saving.
			savedPage.current = anchor.current.page;
		}
		const pinch = pinchAnchor.current;
		pinchAnchor.current = null;
		pinchZoom.current = null;
		const pinched = pinch ? elements.current.get(pinch.page) : undefined;
		if (pinch && pinched) {
			// A pinch keeps the point under the pointer where it was, in both directions.
			root.scrollTop = pinched.offsetTop + pinch.fy * pinched.offsetHeight - pinch.y;
			root.scrollLeft = pinched.offsetLeft + pinch.fx * pinched.offsetWidth - pinch.x;
		} else {
			const place = anchor.current;
			const element = place ? elements.current.get(place.page) : undefined;
			if (place && element) root.scrollTop = element.offsetTop + place.offset * element.offsetHeight - (place.offset === 0 ? 12 : 0);
		}
		locate();
		// The saved page is read once, on the first layout, so `detail` is deliberately not a dependency.
	}, [pageScale, numPages, locate]);

	// ── pinch to zoom ───────────────────────────────────────────────────────
	// A touchpad pinch reaches the page as wheel events with ctrlKey set, as does Ctrl + a
	// mouse wheel. Over the PDF they zoom the PDF, not the whole window, around the pointer.
	useEffect(() => {
		const root = scroller.current;
		if (!root || !ready) return;
		let frame = 0;
		const onWheel = (event: WheelEvent) => {
			if (!event.ctrlKey) return;
			event.preventDefault();
			const pixels = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY;
			const travel = Math.max(-PINCH_EVENT_CAP_PX, Math.min(PINCH_EVENT_CAP_PX, pixels));
			const from = pinchZoom.current ?? zoomRef.current;
			const to = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, from * Math.exp(-travel * PINCH_SPEED)));
			if (Math.abs(to - from) < 1e-4) return;
			pinchZoom.current = to;
			const view = root.getBoundingClientRect();
			const x = event.clientX - view.left;
			const y = event.clientY - view.top;
			const page = pageAt(root.scrollTop + y);
			const element = elements.current.get(page);
			if (element && element.offsetWidth > 0 && element.offsetHeight > 0) {
				pinchAnchor.current = {
					page, x, y,
					fx: (root.scrollLeft + x - element.offsetLeft) / element.offsetWidth,
					fy: (root.scrollTop + y - element.offsetTop) / element.offsetHeight,
				};
			}
			// One layout per frame, however many events the touchpad sends.
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => setZoom(to));
		};
		root.addEventListener("wheel", onWheel, { passive: false });
		return () => { root.removeEventListener("wheel", onWheel); cancelAnimationFrame(frame); };
	}, [ready, pageAt]);

	const scrollFrame = useRef(0);
	const onScroll = useCallback(() => {
		cancelAnimationFrame(scrollFrame.current);
		scrollFrame.current = requestAnimationFrame(locate);
	}, [locate]);
	useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);

	const scrollToPage = useCallback((page: number, region?: BookRegion) => {
		const root = scroller.current;
		const element = elements.current.get(Math.min(Math.max(page, 1), Math.max(numPages, 1)));
		if (!root || !element) return;
		root.scrollTop = region
			? element.offsetTop + region.y * element.offsetHeight - root.clientHeight * 0.25
			: element.offsetTop - 12;
	}, [numPages]);

	/** Bring a region into view if a panel that just opened pushed it out. Called a
	 *  moment later, once the panel has taken its space and the pages have settled. */
	const reveal = useCallback((page: number, region: BookRegion) => {
		const show = () => {
			const root = scroller.current;
			const element = elements.current.get(page);
			if (!root || !element) return;
			const top = element.offsetTop + region.y * element.offsetHeight;
			const bottom = top + region.height * element.offsetHeight;
			if (top >= root.scrollTop + 8 && bottom <= root.scrollTop + root.clientHeight - 8) return;
			root.scrollTop = top - Math.min(root.clientHeight * 0.2, 80);
		};
		requestAnimationFrame(() => requestAnimationFrame(show));
		setTimeout(show, 250);
	}, []);

	// Remember the reading position, a moment after it settles.
	useEffect(() => {
		if (savedPage.current === null || savedPage.current === currentPage) return;
		const timer = setTimeout(() => { savedPage.current = currentPage; void patch({ lastPage: currentPage }).catch(() => {}); }, 1200);
		return () => clearTimeout(timer);
	}, [currentPage, patch]);
	const latestPage = useRef(currentPage);
	latestPage.current = currentPage;
	useEffect(() => () => {
		if (savedPage.current !== null && savedPage.current !== latestPage.current) void patch({ lastPage: latestPage.current }, true).catch(() => {});
	}, [patch]);

	// ── selection, highlights, questions ────────────────────────────────────
	const [selection, setSelection] = useState<PageSelection | null>(null);
	const selectionRef = useRef(selection);
	selectionRef.current = selection;
	const [panelOpen, setPanelOpen] = useState(false);
	const [view, setView] = useState<PanelView>({ kind: "list" });
	const [draft, setDraft] = useState<ReaderDraft | null>(null);
	const draftKey = useRef(0);
	const captures = useRef<{ key: number; crop: Promise<BookImageInput>; pageImage: Promise<BookImageInput | undefined>; context: Promise<BookThreadContext | undefined> } | null>(null);

	const onSelect = useCallback((page: number, picked: ReaderSelection) => setSelection({ page, ...picked }), []);
	const onClearSelection = useCallback(() => setSelection(null), []);

	/** Capture a region and open the panel on it. Returns the draft's key, or null without a document. */
	const beginDraft = useCallback((mode: ReaderDraft["mode"], page: number, region: BookRegion, whole = false): number | null => {
		if (!doc) return null;
		const key = ++draftKey.current;
		const crop = captureRegion(doc, page, region);
		// When the region is the page itself, a second picture of the page adds nothing.
		const pageImage = whole ? Promise.resolve(undefined) : capturePage(doc, page).catch(() => undefined);
		const context = Promise.all([pageText(doc, page - 1), pageText(doc, page), pageText(doc, page + 1)]).then(([previous, current, next]): BookThreadContext | undefined => {
			const block: BookThreadContext = {};
			const here = clip(current);
			const before = clip(previous);
			const after = clip(next);
			if (here) block.page = here;
			if (before) block.previous = before;
			if (after) block.next = after;
			return Object.keys(block).length ? block : undefined;
		}).catch(() => undefined);
		captures.current = { key, crop, pageImage, context };
		crop.then(
			(image) => setDraft((current) => current?.key === key ? { ...current, crop: image } : current),
			() => setDraft((current) => current?.key === key ? { ...current, failed: true } : current),
		);
		clearOpenError();
		setDraft({ key, page, region, crop: null, mode });
		setSelection(null);
		setView({ kind: "draft" });
		setPanelOpen(true);
		if (!whole) reveal(page, region);
		return key;
	}, [doc, clearOpenError, reveal]);
	const startDraft = useCallback((mode: "ask" | "explain") => {
		const picked = selectionRef.current;
		if (picked) beginDraft(mode, picked.page, picked.region);
	}, [beginDraft]);
	const onAsk = useCallback(() => startDraft("ask"), [startDraft]);
	const onExplain = useCallback(() => startDraft("explain"), [startDraft]);
	const setDraftMode = useCallback((mode: "ask" | "explain") => setDraft((current) => current ? { ...current, mode } : current), []);

	const sendDraft = useCallback(async (target: Pick<ReaderDraft, "key" | "page" | "region" | "mode">, text: string): Promise<boolean> => {
		const pending = captures.current;
		if (!pending || pending.key !== target.key) return false;
		let crop: BookImageInput;
		try {
			crop = await pending.crop;
		} catch {
			return false;
		}
		const [pageImage, context] = await Promise.all([pending.pageImage, pending.context]);
		const id = await openThread({ page: target.page, region: target.region, crop, ...(pageImage ? { pageImage } : {}), ...(context ? { context } : {}), ...(target.mode !== "ask" ? { mode: target.mode } : {}), text });
		if (!id) return false;
		setDraft((current) => current?.key === target.key ? null : current);
		// A learner who moved on while a teaser was being found is not pulled back to it.
		setView((current) => current.kind === "draft" && draftKey.current === target.key ? { kind: "thread", id } : current);
		return true;
	}, [openThread]);
	const askDraft = useCallback((text: string): Promise<boolean> => draft ? sendDraft(draft, text) : Promise.resolve(false), [draft, sendDraft]);

	/** One click: the companion poses a small problem about the region, with nothing to write first. */
	const teaser = useCallback((page: number, region: BookRegion, whole: boolean) => {
		const key = beginDraft("teaser", page, region, whole);
		if (key !== null) void sendDraft({ key, page, region, mode: "teaser" }, "");
	}, [beginDraft, sendDraft]);
	const onTeaser = useCallback(() => {
		const picked = selectionRef.current;
		if (picked) teaser(picked.page, picked.region, false);
	}, [teaser]);

	const cancelDraft = useCallback(() => {
		setDraft(null);
		captures.current = null;
		setView({ kind: "list" });
	}, []);

	const highlighting = useRef(false);
	const onHighlight = useCallback((color: BookHighlightColor) => {
		const picked = selectionRef.current;
		if (!picked) return;
		const json = { "Content-Type": "application/json" };
		if (picked.highlightId) {
			// Recolor: shown at once, put back if the server refuses.
			const id = picked.highlightId;
			const before = highlightsRef.current.find((entry) => entry.id === id)?.color;
			if (before === undefined || before === color) return;
			const paint = (ink: BookHighlightColor) => setHighlights((current) => current.map((entry) => entry.id === id ? { ...entry, color: ink } : entry));
			paint(color);
			void (async () => {
				try {
					const res = await fetch(`${api}/highlights/${encodeURIComponent(id)}`, { method: "PATCH", headers: json, body: JSON.stringify({ color }) });
					// 404: the highlight was removed while this was in flight. Nothing to report.
					if (!res.ok && res.status !== 404) { paint(before); setNotice(await failureOf(res)); }
				} catch {
					paint(before);
					setNotice(t("The highlight could not be saved. Check that the app is still running."));
				}
			})();
			return;
		}
		// A second click before the first lands must not mark the region twice.
		if (highlighting.current) return;
		highlighting.current = true;
		setSelection((current) => current === picked ? null : current);
		void (async () => {
			try {
				const res = await fetch(`${api}/highlights`, { method: "POST", headers: json, body: JSON.stringify({ page: picked.page, region: picked.region, color }) });
				if (!res.ok) { setNotice(await failureOf(res)); return; }
				const { highlight } = await res.json() as { highlight: BookHighlight };
				setHighlights((current) => current.some((entry) => entry.id === highlight.id) ? current : [...current, highlight]);
			} catch {
				setNotice(t("The highlight could not be saved. Check that the app is still running."));
			} finally {
				highlighting.current = false;
			}
		})();
	}, [api]);

	const onRemoveHighlight = useCallback(() => {
		const id = selectionRef.current?.highlightId;
		if (!id) return;
		const removed = highlightsRef.current.find((entry) => entry.id === id);
		setSelection(null);
		// Gone from the page at once; put back only if the server refuses.
		setHighlights((current) => current.filter((entry) => entry.id !== id));
		const restore = (message: string) => {
			setNotice(message);
			if (removed) setHighlights((current) => current.some((entry) => entry.id === id) ? current : [...current, removed]);
		};
		void (async () => {
			try {
				const res = await fetch(`${api}/highlights/${encodeURIComponent(id)}`, { method: "DELETE" });
				if (!res.ok && res.status !== 404) restore(await failureOf(res));
			} catch {
				restore(t("The highlight could not be removed. Check that the app is still running."));
			}
		})();
	}, [api]);

	const threadsRef = useRef(threads.threads);
	threadsRef.current = threads.threads;

	// ── notes ───────────────────────────────────────────────────────────────
	/** Notes whose text changed since it was last saved, each with the timer that will save it. */
	const noteTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
	const saveNoteText = useCallback((id: string, keepalive = false) => {
		const timer = noteTimers.current.get(id);
		if (timer === undefined) return;
		clearTimeout(timer);
		noteTimers.current.delete(id);
		const note = notesRef.current.find((entry) => entry.id === id);
		if (!note) return;
		void fetch(`${api}/notes/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: note.text }), keepalive })
			.then(async (res) => { if (!res.ok && res.status !== 404) setNotice(await failureOf(res)); })
			.catch(() => setNotice(t("The note could not be saved. Check that the app is still running.")));
	}, [api]);
	const onNoteText = useCallback((id: string, text: string) => {
		setNotes((current) => current.map((note) => note.id === id ? { ...note, text } : note));
		clearTimeout(noteTimers.current.get(id));
		noteTimers.current.set(id, setTimeout(() => saveNoteText(id), NOTE_SAVE_DELAY_MS));
	}, [saveNoteText]);
	// Leaving the book saves what was still waiting.
	useEffect(() => () => { for (const id of [...noteTimers.current.keys()]) saveNoteText(id, true); }, [saveNoteText]);

	const changeNoteImages = useCallback(async (id: string, change: Pick<BookNoteUpdate, "addImages" | "removeImages">): Promise<boolean> => {
		try {
			const res = await fetch(`${api}/notes/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) });
			if (!res.ok) { setNotice(await failureOf(res)); return false; }
			const { note } = await res.json() as { note: BookNote };
			// The text on screen may be ahead of the saved one: keep it.
			setNotes((current) => current.map((entry) => entry.id === id ? { ...note, text: entry.text } : entry));
			return true;
		} catch {
			setNotice(t("The picture could not be saved. Check that the app is still running."));
			return false;
		}
	}, [api]);
	const deleteNote = useCallback(async (id: string, quiet = false) => {
		clearTimeout(noteTimers.current.get(id));
		noteTimers.current.delete(id);
		setNotes((current) => current.filter((note) => note.id !== id));
		try {
			const res = await fetch(`${api}/notes/${encodeURIComponent(id)}`, { method: "DELETE" });
			if (!res.ok && res.status !== 404 && !quiet) setNotice(await failureOf(res));
		} catch {
			if (!quiet) setNotice(t("The note could not be removed. Check that the app is still running."));
		}
	}, [api]);
	const onNote = useCallback(() => {
		const picked = selectionRef.current;
		if (!picked) return;
		setSelection(null);
		void (async () => {
			try {
				const res = await fetch(`${api}/notes`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ page: picked.page, region: picked.region }) });
				if (!res.ok) { setNotice(await failureOf(res)); return; }
				const { note } = await res.json() as { note: BookNote };
				setNotes((current) => [...current, note]);
				setView({ kind: "note", id: note.id });
				setPanelOpen(true);
				reveal(note.page, note.region);
			} catch {
				setNotice(t("The note could not be created. Check that the app is still running."));
			}
		})();
	}, [api, reveal]);
	const onOpenNote = useCallback((id: string) => {
		setSelection(null);
		setView({ kind: "note", id });
		setPanelOpen(true);
		const note = notesRef.current.find((entry) => entry.id === id);
		if (note) reveal(note.page, note.region);
	}, [reveal]);
	// Leaving a note saves it at once. One left with nothing in it was a slip, and goes away.
	const openNoteId = panelOpen && view.kind === "note" ? view.id : null;
	const previousNoteId = useRef<string | null>(null);
	useEffect(() => {
		const left = previousNoteId.current;
		previousNoteId.current = openNoteId;
		if (left === null || left === openNoteId) return;
		const note = notesRef.current.find((entry) => entry.id === left);
		if (!note) return;
		if (!note.text.trim() && note.images.length === 0) void deleteNote(left, true);
		else saveNoteText(left);
	}, [openNoteId, deleteNote, saveNoteText]);
	// ── the theorem bank ────────────────────────────────────────────────────
	const onSave = useCallback(() => {
		const picked = selectionRef.current;
		if (!picked || !doc) return;
		const { page, region } = picked;
		setSelection(null);
		setView({ kind: "bank" });
		setPanelOpen(true);
		setSavingEntries((count) => count + 1);
		void (async () => {
			try {
				const crop = await captureRegion(doc, page, region);
				const pageImage = await capturePage(doc, page).catch(() => undefined);
				const res = await fetch(`${api}/entries`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ page, region, crop, ...(pageImage ? { pageImage } : {}) }) });
				if (!res.ok) { setNotice(await failureOf(res)); return; }
				const { entry, described } = await res.json() as { entry: BookEntry; described: boolean };
				setEntries((current) => [...current, entry]);
				if (!described) setNotice(t("Saved to the bank without a title: no model could read it. Name it in the Bank tab."));
			} catch {
				setNotice(t("The statement could not be saved. Check that the app is still running."));
			} finally {
				setSavingEntries((count) => Math.max(0, count - 1));
			}
		})();
	}, [api, doc]);

	const replaceEntry = useCallback((entry: BookEntry) => setEntries((current) => current.map((existing) => existing.id === entry.id ? entry : existing)), []);
	const entryRequest = useCallback(async (path: string, method: string, body?: unknown): Promise<BookEntry | null> => {
		try {
			const res = await fetch(`${api}/entries/${path}`, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
			if (!res.ok) { setNotice(await failureOf(res)); return null; }
			return ((await res.json()) as { entry?: BookEntry }).entry ?? null;
		} catch {
			setNotice(t("The bank could not be updated. Check that the app is still running."));
			return null;
		}
	}, [api]);
	const updateEntry = useCallback(async (entryId: string, change: BookEntryUpdate): Promise<boolean> => {
		const entry = await entryRequest(encodeURIComponent(entryId), "PATCH", change);
		if (entry) replaceEntry(entry);
		return entry !== null;
	}, [entryRequest, replaceEntry]);
	const reviewEntry = useCallback(async (entryId: string, rating: BookEntryRating, threadId?: string) => {
		const entry = await entryRequest(`${encodeURIComponent(entryId)}/review`, "POST", { rating, ...(threadId ? { threadId } : {}) });
		if (entry) replaceEntry(entry);
	}, [entryRequest, replaceEntry]);
	const deleteEntry = useCallback(async (entryId: string) => {
		try {
			const res = await fetch(`${api}/entries/${encodeURIComponent(entryId)}`, { method: "DELETE" });
			if (!res.ok && res.status !== 404) { setNotice(await failureOf(res)); return; }
			setEntries((current) => current.filter((entry) => entry.id !== entryId));
		} catch {
			setNotice(t("The entry could not be removed. Check that the app is still running."));
		}
	}, [api]);
	const recallEntry = useCallback(async (entryId: string, text: string): Promise<boolean> => {
		const id = await openThread({ entryId, text });
		if (!id) return false;
		setView({ kind: "thread", id });
		return true;
	}, [openThread]);

	const onOpenThread = useCallback((id: string) => {
		setSelection(null);
		setView({ kind: "thread", id });
		setPanelOpen(true);
		const thread = threadsRef.current.find((entry) => entry.id === id);
		if (thread) reveal(thread.page, thread.region);
	}, [reveal]);

	const threadsByPage = useMemo(() => {
		const map = new Map<number, BookThread[]>();
		// A recall has no place of its own on the page: its entry marks the spot.
		for (const thread of threads.threads) if (thread.mode !== "recall") map.set(thread.page, [...(map.get(thread.page) ?? []), thread]);
		return map;
	}, [threads.threads]);
	const highlightsByPage = useMemo(() => {
		const map = new Map<number, BookHighlight[]>();
		for (const highlight of highlights) map.set(highlight.page, [...(map.get(highlight.page) ?? []), highlight]);
		return map;
	}, [highlights]);
	const entriesByPage = useMemo(() => {
		const map = new Map<number, BookEntry[]>();
		for (const entry of entries) map.set(entry.page, [...(map.get(entry.page) ?? []), entry]);
		return map;
	}, [entries]);
	const notesByPage = useMemo(() => {
		const map = new Map<number, BookNote[]>();
		for (const note of notes) map.set(note.page, [...(map.get(note.page) ?? []), note]);
		return map;
	}, [notes]);
	const openNotePage = openNoteId ? notes.find((note) => note.id === openNoteId)?.page ?? null : null;
	/** While a statement is being recalled, its place on the page is covered. */
	const recalling = panelOpen && view.kind === "recall" ? entries.find((entry) => entry.id === view.entryId) ?? null : null;
	/** A recall belongs to its entry; one whose entry is gone is listed with the questions. */
	const questionCount = threads.threads.filter((thread) => thread.mode !== "recall" || !entries.some((entry) => entry.id === thread.entryId)).length;
	/** The panel is showing the bank, a recall being written, or a recall already checked. */
	const inBank = view.kind === "bank" || view.kind === "recall"
		|| (view.kind === "thread" && threads.threads.some((thread) => thread.id === view.id && thread.mode === "recall" && entries.some((entry) => entry.id === thread.entryId)));
	const dueCount = entries.filter((entry) => isEntryDue(entry, new Date())).length;
	const activeThreadId = panelOpen && view.kind === "thread" ? view.id : null;
	/** Only the page that holds the open thread is told about it, so opening one repaints one page. */
	const activeThreadPage = activeThreadId ? threads.threads.find((thread) => thread.id === activeThreadId)?.page ?? null : null;
	/** The draft's region stays outlined on its page while the question is written. */
	const draftSelection = useMemo<ReaderSelection | null>(() => draft && panelOpen && view.kind === "draft" ? { region: draft.region } : null, [draft, panelOpen, view.kind]);

	// ── the side list: the contents, or the exercises ───────────────────────
	const [navTab, setNavTab] = useState<"contents" | "exercises" | null>(null);
	const outlineOpen = navTab !== null;
	const [outline, setOutline] = useState<OutlineEntry[] | null>(null);
	useEffect(() => {
		setOutline(null);
		if (!doc || !outlineOpen) return;
		let cancelled = false;
		void readOutline(doc).then((entries) => { if (!cancelled) setOutline(entries); });
		return () => { cancelled = true; };
	}, [doc, outlineOpen]);
	// Without bookmarks, the contents come from the book's printed contents page:
	// usually read when the book was added, else read now (the model lists the entries).
	const [readingContents, setReadingContents] = useState(false);
	const [contentsProblem, setContentsProblem] = useState<string | null>(null);
	const readPrintedContents = useCallback(async (rebuild: boolean) => {
		setReadingContents(true);
		setContentsProblem(null);
		try {
			const res = await fetch(`${api}/contents`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rebuild }) });
			if (!res.ok) { setContentsProblem(await failureOf(res)); return; }
			setPrintedContents(((await res.json()) as { contents: BookContents }).contents);
			// Progress is counted over the contents: the server's list changed.
			void reloadProgress();
		} catch {
			setContentsProblem(t("The contents page could not be read. Check that the app is still running."));
		} finally {
			setReadingContents(false);
		}
	}, [api, reloadProgress]);
	const askedContents = useRef(false);
	useEffect(() => {
		if (navTab !== "contents" || outline === null || outline.length > 0 || printedContents || askedContents.current) return;
		askedContents.current = true;
		void readPrintedContents(false);
	}, [navTab, outline, printedContents, readPrintedContents]);
	const contentsFrom = printedContents?.fromPages.length
		? printedContents.fromPages.length === 1 ? String(printedContents.fromPages[0]) : `${printedContents.fromPages[0]}–${printedContents.fromPages[printedContents.fromPages.length - 1]}`
		: "";

	// ── progress ────────────────────────────────────────────────────────────
	/** The contents as the list shows them, each with a box to tick once read. */
	const shownSections = useMemo<BookContentsEntry[]>(() => outline?.length
		? outline.map((entry) => ({ title: entry.title, depth: entry.depth, label: "" }))
		: printedContents?.entries ?? [], [outline, printedContents]);
	const shownKeys = useMemo(() => sectionKeys(shownSections), [shownSections]);
	const finishedSections = tracking.progress?.sections;
	const finished = useMemo(() => new Set(finishedSections ?? []), [finishedSections]);
	/** Counted over the server's list, which knows each bookmark's page; the shown one until it has one. */
	const counted = tracking.sections.length ? tracking.sections : shownSections;
	const reading = finishedSections && counted.length ? sectionProgress(counted, finishedSections, numPages || undefined) : null;
	const exerciseList = tracking.progress?.exercises;
	const exercisesByPage = useMemo(() => {
		const map = new Map<number, BookExercise[]>();
		for (const exercise of exerciseList ?? []) map.set(exercise.page, [...(map.get(exercise.page) ?? []), exercise]);
		return map;
	}, [exerciseList]);
	const exerciseTotal = exerciseList?.length ?? 0;
	const exerciseDone = exerciseList?.filter((exercise) => exercise.status !== "todo").length ?? 0;
	const jumpToExercise = useCallback(async (exercise: BookExercise) => {
		const spot = doc ? (await exerciseSpots(doc, exercise.page, [exercise])).get(exercise.id) : undefined;
		scrollToPage(exercise.page, spot !== undefined ? { x: 0, y: Math.max(0, spot - 0.02), width: 1, height: 0.04 } : undefined);
		if (!wide) setNavTab(null);
	}, [doc, scrollToPage, wide]);

	// ── page field ──────────────────────────────────────────────────────────
	const [pageField, setPageField] = useState<string | null>(null);
	const commitPageField = () => {
		const wanted = Number(pageField);
		setPageField(null);
		if (Number.isInteger(wanted) && wanted >= 1) scrollToPage(Math.min(wanted, numPages));
	};

	const stepZoom = (direction: 1 | -1) => setZoom((current) => {
		const index = ZOOM_STEPS.findIndex((step) => step >= current - 0.001);
		const next = ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, (index < 0 ? ZOOM_STEPS.length - 1 : index) + direction))];
		return next ?? current;
	});

	const relocate = async (paths: string[]) => {
		const path = paths[0];
		if (!path) return;
		try {
			const res = await patch({ path });
			if (!res.ok) { setNotice(await failureOf(res)); return; }
			const body = await res.json() as { notice?: string };
			setNotice(body.notice ? t(body.notice) : null);
			await loadRecord();
		} catch {
			setNotice(t("The new location could not be saved. Check that the app is still running."));
		}
	};

	const title = detail?.book.title ?? t("Book");
	const navTabButton = (value: "contents" | "exercises", text: string) => (
		<button type="button" role="tab" aria-selected={navTab === value} data-testid={`reader-nav-${value}`} onClick={() => setNavTab(value)}
			className={`cursor-pointer rounded-md px-2 py-1 font-ui text-xs transition-colors ${navTab === value ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
			{text}
		</button>
	);
	const sectionCheck = (index: number, sectionTitle: string) => {
		const done = finished.has(shownKeys[index] ?? "");
		return (
			<button type="button" role="checkbox" aria-checked={done} data-testid="reader-section-check" disabled={!tracking.progress}
				aria-label={done ? t("{0}: mark it unread", [sectionTitle]) : t("{0}: mark it read", [sectionTitle])}
				title={done ? t("Read. Click to mark it unread.") : t("Mark it read")}
				onClick={() => { if (tracking.progress) tracking.saveSections(toggleSection(shownSections, tracking.progress.sections, index)); }}
				className={`flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded-sm border transition-colors disabled:cursor-default disabled:opacity-40 ${done ? "border-success bg-success text-white" : "border-input hover:border-foreground/50"}`}>
				{done && <CheckIcon className="size-2.5" aria-hidden="true" />}
			</button>
		);
	};
	return (
		<div className="flex h-dvh min-w-0 flex-col" data-testid="book-reader"
			onKeyDown={(event) => {
				if (event.defaultPrevented || !selection) return;
				if (event.key === "Escape") { event.preventDefault(); setSelection(null); return; }
				// Enter asks about the selection, unless the key belongs to a field or a button.
				if (event.key === "Enter" && !event.nativeEvent.isComposing && !(event.target as HTMLElement).closest("input, textarea, button, [contenteditable]")) {
					event.preventDefault();
					onAsk();
				}
			}}>
			<TopBar>
				<h1 className="min-w-0 truncate font-title text-3xl tracking-tight" title={detail?.book.path}>{title}</h1>
				<div className="min-w-4 flex-1" aria-hidden="true" />
				{ready && (
					<>
						<div className="flex shrink-0 items-center gap-1 font-ui text-xs text-muted-foreground">
							<input aria-label={t("Page")} data-testid="reader-page-field" inputMode="numeric" value={pageField ?? String(currentPage)}
								className="h-7 w-12 rounded-md border border-input bg-transparent px-1 text-center text-foreground outline-none focus-visible:border-ring"
								onFocus={(event) => { setPageField(String(currentPage)); event.currentTarget.select(); }}
								onChange={(event) => setPageField(event.target.value.replace(/[^0-9]/g, ""))}
								onBlur={commitPageField}
								onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); else if (event.key === "Escape") { setPageField(null); event.currentTarget.blur(); } }} />
							<span>/ {numPages}</span>
						</div>
						<div className="flex shrink-0 items-center">
							<Hint label={t("Zoom out")} side="bottom"><Button type="button" variant="ghost" size="icon-sm" aria-label={t("Zoom out")} disabled={zoom <= ZOOM_STEPS[0]!} onClick={() => stepZoom(-1)}><MinusIcon /></Button></Hint>
							<Hint label={t("Fit to width")} side="bottom"><button type="button" aria-label={t("Fit to width")} onClick={() => setZoom(1)} className="h-8 w-12 cursor-pointer rounded-md font-ui text-xs text-muted-foreground hover:bg-accent hover:text-foreground">{Math.round(zoom * 100)}%</button></Hint>
							<Hint label={t("Zoom in")} side="bottom"><Button type="button" variant="ghost" size="icon-sm" aria-label={t("Zoom in")} disabled={zoom >= ZOOM_STEPS.at(-1)!} onClick={() => stepZoom(1)}><PlusIcon /></Button></Hint>
						</div>
						<Hint label={t("Contents")} side="bottom">
							<Button type="button" variant={navTab === "contents" ? "secondary" : "ghost"} size="icon-sm" aria-label={t("Contents")} aria-pressed={navTab === "contents"} data-testid="reader-outline-toggle"
								onClick={() => setNavTab((tab) => tab === "contents" ? null : "contents")}><ListTreeIcon /></Button>
						</Hint>
						<Hint label={exerciseTotal > 0 ? t("Exercises · {0} of {1} done", [exerciseDone, exerciseTotal]) : t("Exercises")} side="bottom">
							<Button type="button" variant={navTab === "exercises" ? "secondary" : "ghost"} size="sm" aria-label={t("Exercises")} aria-pressed={navTab === "exercises"} data-testid="reader-exercises-toggle" className="shrink-0 font-ui text-xs"
								onClick={() => setNavTab((tab) => tab === "exercises" ? null : "exercises")}>
								<ListChecksIcon />
								{exerciseTotal > 0 && <span>{exerciseDone}/{exerciseTotal}</span>}
							</Button>
						</Hint>
						<Hint label={t("Brain teaser on this page")} side="bottom">
							<Button type="button" variant="ghost" size="icon-sm" aria-label={t("Brain teaser on this page")} data-testid="reader-page-teaser" disabled={threads.opening}
								onClick={() => teaser(currentPage, FULL_PAGE, true)}><LightbulbIcon /></Button>
						</Hint>
						<Hint label={t("Questions")} side="bottom">
							<Button type="button" variant={panelOpen && !inBank ? "secondary" : "ghost"} size="sm" aria-label={t("Questions")} aria-pressed={panelOpen && !inBank} data-testid="reader-panel-toggle" className="shrink-0 font-ui text-xs"
								onClick={() => {
									if (inBank) { setView({ kind: "list" }); setPanelOpen(true); return; }
									setPanelOpen((open) => !open);
									if (view.kind === "draft" && !draft) setView({ kind: "list" });
								}}>
								<MessageCircleQuestionIcon />
								{questionCount > 0 && <span>{questionCount}</span>}
							</Button>
						</Hint>
						<Hint label={dueCount > 0 ? t("Theorem bank · {0} to recall", [dueCount]) : t("Theorem bank")} side="bottom">
							<Button type="button" variant={panelOpen && inBank ? "secondary" : "ghost"} size="sm" aria-label={t("Theorem bank")} aria-pressed={panelOpen && inBank} data-testid="reader-bank-toggle" className="shrink-0 font-ui text-xs"
								onClick={() => { if (panelOpen && inBank) { setPanelOpen(false); return; } setView({ kind: "bank" }); setPanelOpen(true); }}>
								<BookmarkIcon />
								{entries.length > 0 && <span>{dueCount > 0 ? `${dueCount}/${entries.length}` : entries.length}</span>}
							</Button>
						</Hint>
					</>
				)}
			</TopBar>
			<div ref={body} className={`relative flex min-h-0 min-w-0 flex-1 ${wide ? "flex-row" : "flex-col"}`}>
				{outlineOpen && ready && (
					<nav aria-label={navTab === "exercises" ? t("Exercises") : t("Contents")} data-testid="reader-outline"
						className={`flex flex-col overflow-y-auto border-r border-border bg-background py-2 ${wide ? "w-64 shrink-0" : "absolute inset-y-0 left-0 z-20 w-72 max-w-[85%] shadow-xl"}`}>
						<div role="tablist" className="flex shrink-0 gap-1 px-2 pb-2">
							{navTabButton("contents", t("Contents"))}
							{navTabButton("exercises", exerciseTotal > 0 ? `${t("Exercises")} ${exerciseDone}/${exerciseTotal}` : t("Exercises"))}
						</div>
						{navTab === "exercises" ? (
							<ExerciseList progress={tracking.progress} sections={tracking.sections} finding={tracking.finding} currentPage={currentPage}
								onJump={(exercise) => void jumpToExercise(exercise)} onMark={tracking.markExercise} onRemove={tracking.removeExercise}
								onAdd={tracking.addExercise} onFindAgain={() => void tracking.findAgain()} />
						) : (
						<>
						{reading && (
							<div data-testid="reader-reading-progress" className="flex shrink-0 flex-col gap-1.5 px-3 pb-2">
								<div className="flex items-baseline justify-between gap-2 font-ui text-xs text-muted-foreground">
									<span>{t("Read: {0}%", [Math.round((reading.read ?? 0) * 100)])}</span>
									<span>{t("{0} of {1} sections", [reading.done, reading.total])}</span>
								</div>
								<ProgressBar value={reading.read ?? 0} label={t("Read")} />
							</div>
						)}
						{outline === null && <div className="px-3 py-2"><BrailleSpinner label={t("Loading contents")} /></div>}
						{outline?.length === 0 && (printedContents ? (
							<>
								<div className="flex shrink-0 items-center gap-1 pb-1 pl-3 pr-2 font-ui text-xs text-muted-foreground">
									<span className="min-w-0 flex-1">{t("From the book's contents page (p. {0})", [contentsFrom])}</span>
									<Button type="button" size="icon-xs" variant="ghost" data-testid="reader-contents-reread" disabled={readingContents}
										aria-label={t("Read the contents page again")} title={t("Read the contents page again")} onClick={() => void readPrintedContents(true)}>
										<RefreshCwIcon aria-hidden="true" className={readingContents ? "animate-spin" : undefined} />
									</Button>
								</div>
								{contentsProblem && <p role="alert" className="px-3 pb-1 font-ui text-xs text-destructive">{contentsProblem}</p>}
								{printedContents.entries.map((entry, index) => (
									<div key={index} className="flex shrink-0 items-center gap-1 transition-colors hover:bg-accent/50" style={{ paddingLeft: 10 + entry.depth * 12 }}>
										{sectionCheck(index, entry.title)}
										<button type="button" data-testid="reader-contents-entry" disabled={entry.page === undefined}
											title={entry.page === undefined ? t("{0} (its page was not found)", [entry.title]) : t("{0} (PDF page {1})", [entry.title, entry.page])}
											className={`flex min-w-0 flex-1 cursor-pointer items-baseline gap-2 py-1 pl-1 pr-3 text-left font-prose text-sm text-muted-foreground transition-colors hover:text-foreground disabled:cursor-default disabled:opacity-60 ${entry.depth === 0 ? "font-medium text-foreground/80" : ""}`}
											onClick={() => {
												if (entry.page !== undefined) scrollToPage(entry.page);
												if (!wide) setNavTab(null);
											}}>
											<span className="min-w-0 flex-1 truncate">{entry.title}</span>
											{entry.label && <span className="shrink-0 font-ui text-xs tabular-nums">{entry.label}</span>}
										</button>
									</div>
								))}
							</>
						) : readingContents ? (
							<div className="flex flex-col gap-1 px-3 py-2">
								<BrailleSpinner label={t("Reading the book's contents page")} />
								<p className="font-ui text-xs text-muted-foreground">{t("This PDF has no bookmarks: its printed contents page is being read. It takes a few seconds, once.")}</p>
							</div>
						) : (
							<div className="flex flex-col items-start gap-2 px-3 py-2">
								<p className="font-prose text-sm text-muted-foreground">{t("This PDF has no table of contents.")}</p>
								{contentsProblem && <p className="font-ui text-xs text-muted-foreground">{contentsProblem}</p>}
								<Button type="button" size="xs" variant="secondary" data-testid="reader-contents-read" onClick={() => void readPrintedContents(true)}>{t("Read the contents page")}</Button>
							</div>
						))}
						{outline?.map((entry, index) => (
							<div key={index} className="flex shrink-0 items-center gap-1 transition-colors hover:bg-accent/50" style={{ paddingLeft: 10 + entry.depth * 12 }}>
								{sectionCheck(index, entry.title)}
								<button type="button" title={entry.title}
									className="min-w-0 flex-1 cursor-pointer truncate py-1 pl-1 pr-3 text-left font-prose text-sm text-muted-foreground transition-colors hover:text-foreground"
									onClick={() => {
										if (doc) void outlinePage(doc, entry.dest).then((page) => { if (page) scrollToPage(page); });
										// Floating over the page, the list has done its job once an entry is chosen.
										if (!wide) setNavTab(null);
									}}>
									{entry.title}
								</button>
							</div>
						))}
						</>
						)}
					</nav>
				)}
				<div ref={scroller} tabIndex={0} data-testid="reader-scroll" data-reader-viewport="" onScroll={onScroll}
					onPointerDown={() => scroller.current?.focus({ preventScroll: true })}
					className="relative min-h-0 min-w-0 flex-1 overflow-auto bg-muted/40 outline-none">
					{recordError && (
						<div className="p-6 font-prose text-sm">
							<p role="alert" className="text-destructive">{recordError}</p>
							<Link href="/library" className="mt-3 inline-block underline">{t("Back to the library")}</Link>
						</div>
					)}
					{detail && !detail.available && (
						<div data-testid="reader-missing" className="mx-auto flex max-w-2xl flex-col gap-3 p-6 font-prose text-sm">
							<p>{t("The PDF for this book is no longer at its saved location:")}</p>
							<p className="break-all font-ui text-xs text-muted-foreground">{detail.book.path}</p>
							<p>{t("Point the book at the file's new location. Your questions and highlights are kept.")}</p>
							<PdfPathPicker action={t("Use this file")} onPaths={(paths) => void relocate(paths)} />
						</div>
					)}
					{pdfError && detail?.available && (
						<div className="flex flex-col items-start gap-3 p-6 font-prose text-sm">
							<p role="alert" className="text-destructive">{pdfError}</p>
							<Button type="button" size="sm" variant="secondary" onClick={() => setOpenAttempt((count) => count + 1)}>{t("Try again")}</Button>
						</div>
					)}
					{detail?.available && !ready && !pdfError && <div className="p-6"><BrailleSpinner label={t("Opening the book")} /></div>}
					{ready && doc && baseSize && pageScale > 0 && (
						<div className="flex w-max min-w-full flex-col items-center gap-4 py-6" style={{ paddingInline: GUTTER_PX }}>
							{Array.from({ length: numPages }, (_, index) => {
								const pageNumber = index + 1;
								const size = sizes.get(pageNumber) ?? baseSize;
								return (
									<PdfPage key={pageNumber} doc={doc} pageNumber={pageNumber} width={size.width * pageScale} size={size} visible={visible.has(pageNumber)}
										threads={threadsByPage.get(pageNumber) ?? NO_THREADS} highlights={highlightsByPage.get(pageNumber) ?? NO_HIGHLIGHTS}
										entries={entriesByPage.get(pageNumber) ?? NO_ENTRIES} masked={recalling?.page === pageNumber ? recalling.region : null}
										notes={notesByPage.get(pageNumber) ?? NO_NOTES} activeNoteId={pageNumber === openNotePage ? openNoteId : null}
										exercises={exercisesByPage.get(pageNumber) ?? NO_EXERCISES} onMarkExercise={cycleExercise}
										activeThreadId={pageNumber === activeThreadPage ? activeThreadId : null}
										selection={selection?.page === pageNumber ? selection : draft?.page === pageNumber ? draftSelection : null}
										toolbar={selection?.page === pageNumber}
										onSize={onSize} onSelect={onSelect} onClearSelection={onClearSelection} onAsk={onAsk} onExplain={onExplain} onSave={onSave} onTeaser={onTeaser} onNote={onNote} onOpenNote={onOpenNote} onHighlight={onHighlight}
										onRemoveHighlight={onRemoveHighlight} onOpenThread={onOpenThread} register={register} />
								);
							})}
						</div>
					)}
				</div>
				{panelOpen && ready && (
					<ThreadPanel bookId={bookId} placement={wide ? "side" : "bottom"} view={view} draft={draft} threads={threads} onView={setView}
						onClose={() => setPanelOpen(false)} onJump={scrollToPage} onAskDraft={askDraft} onDraftMode={setDraftMode} onCancelDraft={cancelDraft}
						entries={entries} savingEntries={savingEntries} onRecall={recallEntry} onReviewEntry={reviewEntry} onUpdateEntry={updateEntry} onDeleteEntry={(entryId) => void deleteEntry(entryId)}
						notes={notes} onNoteText={onNoteText} onNoteImages={changeNoteImages} onDeleteNote={(noteId) => void deleteNote(noteId)} />
				)}
				{notice && (
					<div role="status" className="absolute bottom-3 left-1/2 z-20 flex max-w-[90%] -translate-x-1/2 items-center gap-2 rounded-md border bg-card px-3 py-2 font-ui text-xs shadow-sm">
						<span>{notice}</span>
						<button type="button" aria-label={t("Dismiss")} onClick={() => setNotice(null)} className="shrink-0 cursor-pointer rounded-sm p-1 hover:bg-accent"><XIcon className="size-3" aria-hidden="true" /></button>
					</div>
				)}
			</div>
		</div>
	);
}

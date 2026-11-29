"use client";

/**
 * One page of the reader (books wave): the rendered canvas, the rectangle
 * the learner drags to select a region, the highlights and thread markers
 * pinned to the page, and the small toolbar that turns a selection into a
 * question or a highlight.
 *
 * A page paints only while it is near the viewport and drops its canvas
 * when it leaves, so a thousand-page book costs a thousand empty boxes.
 */
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { BookmarkPlusIcon, CheckIcon, LightbulbIcon, MessageCircleQuestionIcon, PenLineIcon, RotateCcwIcon, StickyNoteIcon, Trash2Icon } from "lucide-react";
import { BOOK_HIGHLIGHT_COLORS, type BookEntry, type BookExercise, type BookHighlight, type BookHighlightColor, type BookNote, type BookRegion, type BookThread } from "@/src/core";
import { displayScale, exerciseSpots, pageSize, type PageSize, type PDFDocumentProxy } from "./pdf";
import { t } from "@/components/i18n";

/** A drag shorter than this, in CSS pixels, is a click, not a selection. */
const MIN_DRAG_PX = 8;
const MARKER_SPACING_PX = 28;
/** A drawn page waits this long after its last change of size before it is drawn again. */
const REDRAW_DELAY_MS = 150;
/** The toolbar with every label, and with icons only for all but Ask on a narrow page. */
// Sized for the longer of the two languages: the French labels are the wide ones.
const TOOLBAR_WIDTH_PX = 620;
const TOOLBAR_COMPACT_WIDTH_PX = 340;
const TOOLBAR_HEIGHT_PX = 40;

/** Marks drawn ON the page sit on white paper whatever the app theme, so they use
 *  fixed colors chosen for paper. Theme tokens would vanish there in a dark theme. */
const PAPER_ACCENT = "rgb(37 99 235)";
const PAPER_ACCENT_SOFT = "rgb(37 99 235 / 0.65)";
const PAPER_ACCENT_FILL = "rgb(37 99 235 / 0.10)";
/** Bank entries: a bar in the margin of the statement, quiet enough to read through. */
const PAPER_BANK = "rgb(124 58 237)";
const PAPER_BANK_FILL = "rgb(124 58 237 / 0.05)";
/** The learner's own remarks. */
const PAPER_NOTE = "rgb(217 119 6)";
const PAPER_NOTE_FILL = "rgb(217 119 6 / 0.07)";

/** Highlighter inks. They multiply over the white page, like a real marker. */
export const HIGHLIGHT_INK: Record<BookHighlightColor, string> = {
	yellow: "rgb(255 226 0 / 0.42)",
	green: "rgb(96 226 110 / 0.40)",
	blue: "rgb(90 176 255 / 0.38)",
	pink: "rgb(255 112 186 / 0.36)",
};
/** The same inks, opaque, for the toolbar's swatches. */
const HIGHLIGHT_SWATCH: Record<BookHighlightColor, string> = {
	yellow: "rgb(250 215 30)",
	green: "rgb(94 204 108)",
	blue: "rgb(88 160 240)",
	pink: "rgb(240 110 176)",
};

interface Drag {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

/** What is selected on a page: a freshly dragged region, or an existing highlight. */
export interface ReaderSelection {
	region: BookRegion;
	highlightId?: string;
	/** Put the toolbar above the region: when it was selected, there was no visible room below. */
	toolbarAbove?: boolean;
}

function regionOf(drag: Drag): BookRegion {
	return { x: Math.min(drag.x0, drag.x1), y: Math.min(drag.y0, drag.y1), width: Math.abs(drag.x1 - drag.x0), height: Math.abs(drag.y1 - drag.y0) };
}

function boxStyle(region: BookRegion): React.CSSProperties {
	return { left: `${region.x * 100}%`, top: `${region.y * 100}%`, width: `${region.width * 100}%`, height: `${region.height * 100}%` };
}

function contains(region: BookRegion, point: { x: number; y: number }): boolean {
	return point.x >= region.x && point.x <= region.x + region.width && point.y >= region.y && point.y <= region.y + region.height;
}

/** What the box beside an exercise says it is, and what a click makes it. */
function exerciseHint(exercise: BookExercise): string {
	if (exercise.status === "done") return t("{0} · done. Click: to go over again.", [exercise.label]);
	if (exercise.status === "review") return t("{0} · to go over again. Click: to do.", [exercise.label]);
	return t("{0} · to do. Click: done.", [exercise.label]);
}

export interface PdfPageProps {
	doc: PDFDocumentProxy;
	pageNumber: number;
	/** Displayed width in CSS pixels. */
	width: number;
	/** The page's size in points: exact once it has loaded, an estimate before. */
	size: PageSize;
	/** Near the viewport: paint it. */
	visible: boolean;
	threads: readonly BookThread[];
	highlights: readonly BookHighlight[];
	/** Statements saved to the theorem bank from this page. */
	entries: readonly BookEntry[];
	/** A region covered while the learner states it from memory. */
	masked: BookRegion | null;
	/** The learner's remarks pinned to this page. */
	notes: readonly BookNote[];
	/** The exercises headed on this page: a box beside each, in the left margin. */
	exercises: readonly BookExercise[];
	/** To do → done → to go over again → to do. */
	onMarkExercise: (exerciseId: string) => void;
	activeNoteId: string | null;
	activeThreadId: string | null;
	/** The region outlined on this page: the live selection, or a draft question's region. */
	selection: ReaderSelection | null;
	/** Offer Ask / Highlight on the selection (a draft's outline has none). */
	toolbar: boolean;
	onSize: (pageNumber: number, size: PageSize) => void;
	onSelect: (pageNumber: number, selection: ReaderSelection) => void;
	onClearSelection: () => void;
	/** Ask about the current selection. */
	onAsk: () => void;
	/** Explain the current selection in the learner's own words, to have it checked. */
	onExplain: () => void;
	/** Save the current selection to the theorem bank. */
	onSave: () => void;
	/** Have the companion pose a small problem about the current selection. */
	onTeaser: () => void;
	/** Pin a remark of the learner's own to the current selection. */
	onNote: () => void;
	onOpenNote: (noteId: string) => void;
	/** Highlight the current selection, or recolor the selected highlight. */
	onHighlight: (color: BookHighlightColor) => void;
	/** Remove the selected highlight. */
	onRemoveHighlight: () => void;
	onOpenThread: (threadId: string) => void;
	register: (pageNumber: number, element: HTMLDivElement | null) => void;
}

export const PdfPage = memo(function PdfPage({ doc, pageNumber, width, size, visible, threads, highlights, entries, masked, notes, exercises, onMarkExercise, activeNoteId, activeThreadId, selection, toolbar: showToolbar, onSize, onSelect, onClearSelection, onAsk, onExplain, onSave, onTeaser, onNote, onOpenNote, onHighlight, onRemoveHighlight, onOpenThread, register }: PdfPageProps) {
	const wrapper = useRef<HTMLDivElement | null>(null);
	const holder = useRef<HTMLDivElement>(null);
	const [drag, setDrag] = useState<Drag | null>(null);
	const [hovered, setHovered] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);
	const height = width * (size.height / size.width);
	// Stable, so the reader's page registry is not churned on every repaint.
	const setWrapper = useCallback((element: HTMLDivElement | null) => { wrapper.current = element; register(pageNumber, element); }, [pageNumber, register]);

	useEffect(() => {
		const target = holder.current;
		if (!visible || !target) return;
		let cancelled = false;
		let task: { cancel: () => void; promise: Promise<unknown> } | undefined;
		const draw = async () => {
			try {
				const page = await doc.getPage(pageNumber);
				if (cancelled) return;
				const actual = pageSize(page);
				onSize(pageNumber, actual);
				// Width is fixed by the layout; the page's own shape sets the height.
				const viewport = page.getViewport({ scale: displayScale(actual, width, window.devicePixelRatio) });
				// Paint off-screen and swap, so a re-render at a new zoom never flashes blank.
				const canvas = document.createElement("canvas");
				canvas.width = Math.max(1, Math.round(viewport.width));
				canvas.height = Math.max(1, Math.round(viewport.height));
				canvas.style.cssText = "display:block;width:100%;height:100%";
				task = page.render({ canvas, viewport });
				await task.promise;
				if (cancelled) return;
				target.replaceChildren(canvas);
				setFailed(false);
			} catch (error) {
				if (!cancelled && (error as { name?: string } | null)?.name !== "RenderingCancelledException") setFailed(true);
			}
		};
		// A page already drawn shows its picture stretched to the new size and is redrawn once
		// the size settles: a pinch changes the size every frame, and each redraw would be cancelled.
		const timer = target.firstChild ? setTimeout(() => void draw(), REDRAW_DELAY_MS) : undefined;
		if (!timer) void draw();
		return () => {
			cancelled = true;
			clearTimeout(timer);
			task?.cancel();
		};
	}, [doc, pageNumber, visible, width, onSize]);

	// Out of range: release the bitmap.
	useEffect(() => {
		if (!visible) holder.current?.replaceChildren();
	}, [visible]);

	// Where each exercise is headed on the page, read from its text once it is shown. Only a new
	// exercise or label is worth reading again, not a change of status.
	const [spots, setSpots] = useState<ReadonlyMap<string, number> | null>(null);
	const exercisesRef = useRef(exercises);
	exercisesRef.current = exercises;
	const exerciseLabels = exercises.map((exercise) => `${exercise.id}:${exercise.label}`).join("\n");
	useEffect(() => {
		if (!visible || !exerciseLabels) return;
		let cancelled = false;
		void exerciseSpots(doc, pageNumber, exercisesRef.current).then((found) => { if (!cancelled) setSpots(found); });
		return () => { cancelled = true; };
	}, [doc, pageNumber, visible, exerciseLabels]);

	/** Is the space under the region off-screen while the space above it is in view?
	 *  A toolbar the learner has to scroll to find is not an easy way to ask. */
	const prefersAbove = (region: BookRegion): boolean => {
		const page = wrapper.current?.getBoundingClientRect();
		if (!page) return false;
		const view = (wrapper.current?.closest("[data-reader-viewport]") ?? document.documentElement).getBoundingClientRect();
		const need = TOOLBAR_HEIGHT_PX + 10;
		const top = page.top + region.y * page.height;
		const bottom = page.top + (region.y + region.height) * page.height;
		const fitsBelow = bottom + need <= Math.min(view.bottom, page.bottom);
		const fitsAbove = top - need >= Math.max(view.top, page.top);
		return !fitsBelow && fitsAbove;
	};

	const fraction = (event: React.PointerEvent) => {
		const rect = wrapper.current!.getBoundingClientRect();
		const clamp = (value: number) => Math.min(1, Math.max(0, value));
		return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
	};

	// Questions and notes share the margin: stack pins that would otherwise overlap.
	const pins = [
		...threads.map((thread) => ({ id: thread.id, y: thread.region.y, thread, note: null })),
		...notes.map((note) => ({ id: note.id, y: note.region.y, thread: null, note })),
	].sort((a, b) => a.y - b.y);
	let previousTop = -Infinity;
	const markers = pins.map((pin) => {
		const top = Math.max(pin.y * height, previousTop + MARKER_SPACING_PX);
		previousTop = top;
		return { ...pin, top };
	});
	// One not found on the page sits at its top; boxes that would overlap are stacked.
	let previousBox = -Infinity;
	const exerciseBoxes = spots === null ? [] : exercises
		.map((exercise) => ({ exercise, want: Math.max(0, (spots.get(exercise.id) ?? 0) * height - 12) }))
		.sort((a, b) => a.want - b.want)
		.map((box) => {
			const top = Math.max(box.want, previousBox + MARKER_SPACING_PX);
			previousBox = top;
			return { ...box, top };
		});
	const outlined = threads.filter((thread) => thread.id === activeThreadId || thread.id === hovered);
	const outlinedNotes = notes.filter((note) => note.id === activeNoteId || note.id === hovered);
	/** On a narrow page the toolbar keeps its buttons and drops their labels. */
	const compact = width < TOOLBAR_WIDTH_PX + 8;
	const toolbarWidth = compact ? TOOLBAR_COMPACT_WIDTH_PX : TOOLBAR_WIDTH_PX;

	// The toolbar sits under the selection, or above it at the foot of the page.
	const toolbar = showToolbar && selection && !drag ? (() => {
		const top = selection.region.y * height;
		const bottom = (selection.region.y + selection.region.height) * height;
		const roomBelow = bottom + TOOLBAR_HEIGHT_PX + 8 <= height;
		const roomAbove = top - TOOLBAR_HEIGHT_PX - 8 >= 0;
		const above = (selection.toolbarAbove === true && roomAbove) || !roomBelow;
		return {
			left: Math.max(0, Math.min(selection.region.x * width, width - toolbarWidth)),
			top: above ? Math.max(0, top - TOOLBAR_HEIGHT_PX - 6) : bottom + 6,
		};
	})() : null;
	// A region taller than the window leaves room on neither side: bring the toolbar into view.
	const toolbarElement = useRef<HTMLDivElement>(null);
	const toolbarShown = toolbar !== null;
	useEffect(() => {
		if (toolbarShown) toolbarElement.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [toolbarShown, selection]);
	const selectedColor = selection?.highlightId ? highlights.find((entry) => entry.id === selection.highlightId)?.color : undefined;
	const tool = (testId: string, label: string, title: string, onClick: () => void, icon: React.ReactNode) => (
		<button type="button" data-testid={testId} title={title} aria-label={label} onClick={onClick}
			className={`flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-border transition-colors hover:bg-accent ${compact ? "w-7 justify-center" : "px-2.5"}`}>
			{icon}
			{!compact && label}
		</button>
	);

	return (
		<div
			ref={setWrapper}
			data-page={pageNumber}
			data-testid="reader-page"
			aria-label={t("Page {0}", [pageNumber])}
			style={{ width, height }}
			className="relative shrink-0 cursor-crosshair touch-pan-y select-none bg-white shadow-md"
			onPointerDown={(event) => {
				if (event.button !== 0 || event.pointerType === "touch") return;
				if ((event.target as Element).closest("[data-reader-control]")) return;
				event.preventDefault();
				event.currentTarget.setPointerCapture(event.pointerId);
				const point = fraction(event);
				setDrag({ x0: point.x, y0: point.y, x1: point.x, y1: point.y });
			}}
			onPointerMove={(event) => {
				if (!drag) return;
				const point = fraction(event);
				setDrag({ ...drag, x1: point.x, y1: point.y });
			}}
			onPointerUp={(event) => {
				if (!drag) return;
				const point = fraction(event);
				const region = regionOf({ ...drag, x1: point.x, y1: point.y });
				setDrag(null);
				if (region.width * width >= MIN_DRAG_PX && region.height * height >= MIN_DRAG_PX) {
					onSelect(pageNumber, { region, toolbarAbove: prefersAbove(region) });
					return;
				}
				// A click: pick the highlight under the pointer (the smallest, if they nest), else clear.
				const hit = highlights.filter((entry) => contains(entry.region, point))
					.sort((a, b) => a.region.width * a.region.height - b.region.width * b.region.height)[0];
				if (hit) onSelect(pageNumber, { region: hit.region, highlightId: hit.id, toolbarAbove: prefersAbove(hit.region) });
				else onClearSelection();
			}}
			onPointerCancel={() => setDrag(null)}
		>
			<div ref={holder} className="absolute inset-0 overflow-hidden" />
			{failed && <p role="alert" className="absolute inset-x-0 top-1/3 px-6 text-center font-ui text-xs text-neutral-500">{t("Page {0} could not be drawn.", [pageNumber])}</p>}
			{highlights.map((entry) => (
				<div key={entry.id} data-testid="reader-highlight" data-color={entry.color} aria-hidden="true"
					style={{ ...boxStyle(entry.region), background: HIGHLIGHT_INK[entry.color], mixBlendMode: "multiply" }}
					className="pointer-events-none absolute rounded-xs" />
			))}
			{entries.map((entry) => (
				<div key={entry.id} data-testid="reader-bank-entry" aria-hidden="true"
					style={{ ...boxStyle(entry.region), borderLeft: `3px solid ${PAPER_BANK}`, background: PAPER_BANK_FILL }}
					className="pointer-events-none absolute" />
			))}
			{masked && (
				<div data-testid="reader-recall-mask" style={boxStyle(masked)}
					className="pointer-events-none absolute z-[5] flex items-center justify-center overflow-hidden rounded-xs bg-neutral-200 px-2 text-center font-ui text-xs text-neutral-500">
					{t("Hidden while you recall")}
				</div>
			)}
			{outlinedNotes.map((note) => (
				<div key={note.id} aria-hidden="true" style={{ ...boxStyle(note.region), borderColor: PAPER_NOTE, background: PAPER_NOTE_FILL }} className="pointer-events-none absolute rounded-xs border-2 border-dashed" />
			))}
			{outlined.map((thread) => (
				<div key={thread.id} aria-hidden="true" style={{ ...boxStyle(thread.region), borderColor: PAPER_ACCENT_SOFT, background: "rgb(37 99 235 / 0.06)" }} className="pointer-events-none absolute rounded-xs border-2" />
			))}
			{/* A selected highlight keeps its ink and gains the frame; a fresh selection is tinted. */}
			{selection && !drag && <div data-testid="reader-selection" aria-hidden="true" style={{ ...boxStyle(selection.region), borderColor: PAPER_ACCENT, background: selection.highlightId ? "transparent" : PAPER_ACCENT_FILL }} className="pointer-events-none absolute rounded-xs border-2" />}
			{drag && <div aria-hidden="true" style={{ ...boxStyle(regionOf(drag)), borderColor: PAPER_ACCENT, background: PAPER_ACCENT_FILL }} className="pointer-events-none absolute rounded-xs border-2 border-dashed" />}
			{markers.map(({ id, thread, note, top }) => {
				const active = thread ? id === activeThreadId : id === activeNoteId;
				return (
					<button
						key={id}
						type="button"
						data-reader-control=""
						data-testid={thread ? "reader-thread-marker" : "reader-note-marker"}
						aria-label={thread ? t("Open the question pinned to page {0}", [pageNumber]) : t("Open the note pinned to page {0}", [pageNumber])}
						title={thread ? (thread.mode === "teaser" ? t("Brain teaser") : thread.messages[0]?.text.slice(0, 120)) : (note?.text.trim().slice(0, 120) || t("Note"))}
						style={{ top, ...(note && !active ? { borderColor: PAPER_NOTE, color: PAPER_NOTE } : {}) }}
						onClick={() => thread ? onOpenThread(id) : onOpenNote(id)}
						onPointerEnter={() => setHovered(id)}
						onPointerLeave={() => setHovered((current) => current === id ? null : current)}
						className={`absolute left-full ml-2 flex size-6 cursor-pointer items-center justify-center border transition-colors ${thread ? "rounded-full" : "rounded-md"} ${active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground"}`}
					>
						{thread
							? thread.mode === "teaser" ? <LightbulbIcon className="size-3.5" aria-hidden="true" /> : <MessageCircleQuestionIcon className="size-3.5" aria-hidden="true" />
							: <StickyNoteIcon className="size-3.5" aria-hidden="true" />}
					</button>
				);
			})}
			{exerciseBoxes.map(({ exercise, top }) => (
				<button key={exercise.id} type="button" data-reader-control="" data-testid="reader-exercise-marker" data-status={exercise.status}
					aria-label={exerciseHint(exercise)} title={exerciseHint(exercise)} style={{ top }}
					onClick={() => onMarkExercise(exercise.id)}
					className={`absolute right-full mr-2 flex size-6 cursor-pointer items-center justify-center rounded-md border transition-colors ${
						exercise.status === "done" ? "border-success bg-success text-white"
							: exercise.status === "review" ? "border-warning bg-card text-warning hover:bg-accent"
								: "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground"}`}>
					{exercise.status === "done" ? <CheckIcon className="size-3.5" aria-hidden="true" /> : exercise.status === "review" ? <RotateCcwIcon className="size-3.5" aria-hidden="true" /> : null}
				</button>
			))}
			{toolbar && (
				<div
					ref={toolbarElement}
					data-reader-control=""
					data-testid="reader-selection-toolbar"
					role="toolbar"
					aria-label={t("Selection")}
					style={{ left: toolbar.left, top: toolbar.top, height: TOOLBAR_HEIGHT_PX }}
					className="absolute z-10 flex cursor-default items-center gap-1.5 rounded-lg border border-border bg-card px-1.5 font-ui text-xs text-foreground shadow-lg"
				>
					<button type="button" data-testid="reader-ask" title={t("Ask about this region (Enter)")} onClick={onAsk}
						className="flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-primary px-2.5 text-primary-foreground transition-opacity hover:opacity-90">
						<MessageCircleQuestionIcon className="size-3.5" aria-hidden="true" />
						{t("Ask")}
					</button>
					{tool("reader-explain", t("Explain"), t("Explain it in your own words and have it checked"), onExplain, <PenLineIcon className="size-3.5" aria-hidden="true" />)}
					{tool("reader-teaser", t("Teaser"), t("A small problem about this, to build intuition"), onTeaser, <LightbulbIcon className="size-3.5" aria-hidden="true" />)}
					{tool("reader-save", t("Save##bank"), t("Save this statement to the theorem bank, to recall it later"), onSave, <BookmarkPlusIcon className="size-3.5" aria-hidden="true" />)}
					{tool("reader-note", t("Note"), t("Pin a remark of your own here: text, formulas, pictures"), onNote, <StickyNoteIcon className="size-3.5" aria-hidden="true" />)}
					<span aria-hidden="true" className="mx-0.5 h-5 w-px bg-border" />
					{BOOK_HIGHLIGHT_COLORS.map((color) => (
						<button key={color} type="button" data-testid={`reader-highlight-${color}`}
							aria-label={selection?.highlightId ? t("Change highlight to {0}", [t(color)]) : t("Highlight in {0}", [t(color)])}
							title={selection?.highlightId ? t("Change to {0}", [t(color)]) : t("Highlight in {0}", [t(color)])}
							aria-pressed={selectedColor === color}
							onClick={() => onHighlight(color)}
							style={{ background: HIGHLIGHT_SWATCH[color] }}
							className={`size-5 shrink-0 cursor-pointer rounded-full border transition-transform hover:scale-110 ${selectedColor === color ? "border-foreground ring-2 ring-foreground/30" : "border-black/15"}`} />
					))}
					{selection?.highlightId && (
						<button type="button" data-testid="reader-highlight-remove" aria-label={t("Remove highlight")} title={t("Remove highlight")} onClick={onRemoveHighlight}
							className="ml-0.5 flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
							<Trash2Icon className="size-3.5" aria-hidden="true" />
						</button>
					)}
				</div>
			)}
		</div>
	);
});

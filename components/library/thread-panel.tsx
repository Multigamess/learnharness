"use client";

/**
 * The reader's question panel (books wave), docked right of the PDF: the
 * list of threads pinned to the book, an open thread, or the draft for a
 * region just selected. Answers render through the app's markdown pipeline,
 * so formulas typeset exactly as they do in a lesson.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeftIcon, ChevronDownIcon, ChevronRightIcon, CornerDownLeftIcon, EyeIcon, ImagePlusIcon, PencilIcon, SquareIcon, Trash2Icon, XIcon } from "lucide-react";
import {
	BOOK_ENTRY_KINDS, BOOK_NOTE_MAX_CHARS, BOOK_NOTE_MAX_IMAGES, BOOK_QUESTION_MAX_CHARS, BOOK_TEASER_REQUEST, bookEntryName, isEntryDue, isModelsRefusal, isProviderKeyRefusal,
	type BookEntry, type BookEntryKind, type BookEntryRating, type BookEntryUpdate, type BookImageInput, type BookNote, type BookNoteUpdate, type BookRegion, type BookThread,
} from "@/src/core";
import { MessageResponse } from "@/components/ai-elements/message";
import { BrailleSpinner } from "@/components/braille-spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { DictationBar, joinDictation, useDictation } from "@/components/dictation";
import { claimPluginInputFocus } from "@/components/plugin-input-focus";
import { useFollowBottom } from "@/components/use-follow-bottom";
import { imageInputFromFile } from "./images";
import type { BookThreads } from "./use-book-threads";
import { currentLocale, t, tn } from "@/components/i18n";

/** One click fills the question; the learner still sends it. */
const STARTERS = ["Explain this.", "Why does this step follow?", "What is being assumed here?"];

export type PanelView =
	| { kind: "list" }
	| { kind: "thread"; id: string }
	| { kind: "draft" }
	/** The theorem bank: the statements saved from this book. */
	| { kind: "bank" }
	/** One entry being stated from memory, before it is sent. */
	| { kind: "recall"; entryId: string }
	/** The learner's own remarks, and one of them open for writing. */
	| { kind: "notes" }
	| { kind: "note"; id: string };

/** A region selected for a first question, with its captures in flight. */
export interface ReaderDraft {
	key: number;
	page: number;
	region: BookRegion;
	/** The crop once rendered: the panel's preview. */
	crop: BookImageInput | null;
	/** The crop could not be rendered. */
	failed?: boolean;
	/** Ask a question, write one's own explanation to have it checked, or be
	 *  posed a small problem (sent at once: there is nothing to write first). */
	mode: "ask" | "explain" | "teaser";
}

function imageUrl(bookId: string, imageId: string): string {
	return `/api/books/${encodeURIComponent(bookId)}/images/${imageId}`;
}

const RATING_LABEL: Record<BookEntryRating, string> = { missed: "Missed", partly: "Partly", got: "Got it" };
const VERDICT_RATING: Record<string, BookEntryRating> = { complete: "got", partial: "partly", missed: "missed" };

const capitalized = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** When an entry comes back: "due now", "in 40 min", "in 3 days". */
function dueLabel(entry: BookEntry, now: number): string {
	const ms = Date.parse(entry.due) - now;
	if (ms <= 0) return t("due now");
	const minutes = Math.ceil(ms / 60_000);
	if (minutes < 60) return t("in {0} min", [minutes]);
	const hours = Math.round(minutes / 60);
	if (hours < 24) return t("in {0} h", [hours]);
	const days = Math.round(hours / 24);
	return days === 1 ? t("in 1 day") : t("in {0} days", [days]);
}

/** The clock the bank reads its due dates against; it ticks so "in 10 min" becomes "due now". */
function useNow(): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, []);
	return now;
}

/** A recall whose entry is gone has no home in the bank: it is listed with the questions. */
function isQuestion(thread: BookThread, entries: readonly BookEntry[]): boolean {
	return thread.mode !== "recall" || !entries.some((entry) => entry.id === thread.entryId);
}

function Composer({ placeholder, answering, onSend, onStop, onEscape, starters, focusKey }: {
	placeholder: string;
	answering: boolean;
	onSend: (text: string) => Promise<boolean>;
	onStop?: () => void;
	onEscape?: () => void;
	starters?: readonly string[];
	/** Changes when the composer should take focus again. */
	focusKey: string | number;
}) {
	const [text, setText] = useState("");
	// The field's text, readable the instant it changes: spoken words arrive outside a render,
	// and a send must see them without waiting for one.
	const latest = useRef("");
	const write = useCallback((next: string) => { latest.current = next; setText(next); }, []);
	const [sending, setSending] = useState(false);
	const input = useRef<HTMLTextAreaElement>(null);
	const root = useRef<HTMLDivElement>(null);
	useEffect(() => { input.current?.focus({ preventScroll: true }); }, [focusKey]);

	// Dictation: the app's shared recorder, with this field as its destination and no other.
	const append = useCallback((spoken: string) => write(joinDictation(latest.current, spoken).slice(0, BOOK_QUESTION_MAX_CHARS)), [write]);
	const dictation = useDictation({ append, destination: "explicit", disabled: answering });
	const dictationRef = useRef(dictation);
	dictationRef.current = dictation;
	// The dictation shortcut works while the focus is anywhere in this composer.
	useEffect(() => {
		const element = root.current;
		if (!element) return;
		return claimPluginInputFocus(element, { toggleDictation: () => dictationRef.current.toggle() });
	}, []);

	const submit = async () => {
		if (sending || answering) return;
		// Words still on their way land in the field before it is read; a cancelled dictation sends nothing.
		if (dictation.active) {
			try { await dictation.finish(); } catch { return; }
		}
		const sent = latest.current.trim();
		if (!sent) return;
		setSending(true);
		try {
			if (await onSend(sent) && latest.current.trim() === sent) write("");
		} finally {
			setSending(false);
		}
	};
	return (
		<div ref={root} className="flex flex-col gap-1.5">
			{starters && !text && (
				<div className="flex flex-wrap gap-1.5">
					{starters.map((starter) => (
						<button key={starter} type="button" onClick={() => { write(t(starter)); input.current?.focus(); }}
							className="cursor-pointer rounded-full border border-border px-2.5 py-1 font-ui text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
							{t(starter)}
						</button>
					))}
				</div>
			)}
			<div className="flex items-end gap-1.5">
				<div className="relative min-w-0 flex-1 rounded-[10px] border bg-card focus-within:border-primary/50">
					<Textarea ref={input} aria-label={t("Question")} data-testid="reader-question-input" rows={1} value={text} maxLength={BOOK_QUESTION_MAX_CHARS} placeholder={placeholder}
						className="max-h-48 min-h-9 resize-none border-0 bg-transparent font-prose text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
						onChange={(event) => write(event.target.value)}
						onKeyDown={(event) => {
							if (event.nativeEvent.isComposing) return;
							if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.stopPropagation(); void submit(); }
							// Escape first cancels a dictation in progress; only then does it leave the view.
							else if (event.key === "Escape" && dictation.active) { event.preventDefault(); event.stopPropagation(); dictation.cancel(); }
							else if (event.key === "Escape" && onEscape) { event.preventDefault(); event.stopPropagation(); onEscape(); }
						}} />
				</div>
				<button type="button" data-testid="reader-question-send" aria-label={answering ? t("Stop answer") : t("Send question")}
					disabled={!answering && ((!text.trim() && !dictation.active) || sending)} onClick={answering ? onStop : () => void submit()}
					className={`flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-[10px] transition-colors disabled:cursor-default ${answering ? "bg-secondary text-foreground hover:bg-accent" : "bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-40"}`}>
					{answering ? <SquareIcon aria-hidden="true" className="size-4" /> : <CornerDownLeftIcon aria-hidden="true" className="size-5" />}
				</button>
			</div>
			<div data-testid="reader-dictation" className="flex min-w-0">
				<DictationBar dictation={dictation} disabled={answering} />
			</div>
		</div>
	);
}

/** Why an ask did not go through. A missing model or connection is fixed in
 *  Settings, so that refusal carries the door. */
function AskError({ message, testId }: { message: string; testId?: string }) {
	const { open } = useSettingsDialog();
	const setup = isModelsRefusal(message) || isProviderKeyRefusal(message);
	return (
		<div role="alert" data-testid={testId} className="flex flex-col items-start gap-1.5 text-xs text-destructive">
			<span>{t(message)}</span>
			{setup && <Button type="button" size="xs" variant="secondary" onClick={() => open()}>{t("Open Settings")}</Button>}
		</div>
	);
}

function PanelHeader({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
	return (
		<div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2 font-ui text-xs text-muted-foreground">
			{children}
			<Button type="button" size="icon-xs" variant="ghost" aria-label={t("Close panel")} title={t("Close")} onClick={onClose}><XIcon aria-hidden="true" /></Button>
		</div>
	);
}

function ThreadView({ bookId, thread, entry, threads, onBack, onClose, onJump, onDeleted, onReview }: {
	bookId: string;
	thread: BookThread;
	/** The bank entry this thread recalls, while it still exists. */
	entry: BookEntry | undefined;
	threads: BookThreads;
	onReview: (entryId: string, rating: BookEntryRating, threadId: string) => Promise<void>;
	onBack: () => void;
	onClose: () => void;
	onJump: (page: number, region?: BookRegion) => void;
	onDeleted: () => void;
}) {
	const streamText = threads.answering[thread.id];
	const activity = threads.activity[thread.id];
	const answering = streamText !== undefined;
	const error = threads.errors[thread.id];
	const [confirming, setConfirming] = useState(false);
	const scroller = useRef<HTMLDivElement>(null);
	// Follow the answer while the learner is at the bottom; leave them alone once they scroll up.
	// Their own new message (or another thread) follows again.
	const follow = useFollowBottom(scroller, [thread.messages, streamText, activity],
		`${thread.id}:${thread.messages.filter((message) => message.role === "user").length}`);
	const last = thread.messages.at(-1);
	const retryable = !answering && (last?.role === "user" || (last?.role === "assistant" && last.error !== undefined));
	const recall = thread.mode === "recall";
	const now = useNow();
	const [rating, setRating] = useState(false);
	const rated = entry?.reviews.find((review) => review.threadId === thread.id);
	const checked = !answering && last?.role === "assistant" && last.error === undefined && !last.stopped;
	/** The companion's closing line is a suggestion; the learner's click is the verdict. */
	const suggested = checked ? VERDICT_RATING[/Verdict:\s*(complete|partial|missed)/i.exec(last?.text ?? "")?.[1]?.toLowerCase() ?? ""] : undefined;
	return (
		<>
			<PanelHeader onClose={onClose}>
				<Button type="button" size="icon-xs" variant="ghost" aria-label={recall && entry ? t("Theorem bank") : t("All questions")} title={recall && entry ? t("Theorem bank") : t("All questions")} onClick={onBack}><ArrowLeftIcon aria-hidden="true" /></Button>
				<button type="button" className="min-w-0 flex-1 cursor-pointer truncate text-left hover:text-foreground" title={t("Show on the page")} onClick={() => onJump(thread.page, thread.region)}>
					{recall && entry ? t("{0} · page {1}", [bookEntryName(entry), thread.page]) : thread.mode === "teaser" ? t("Teaser · page {0}", [thread.page]) : t("Page {0}", [thread.page])}
				</button>
				{confirming ? (
					<>
						<span>{t("Delete?")}</span>
						<Button type="button" size="xs" variant="destructive" data-testid="reader-thread-delete-confirm" onClick={() => { void threads.remove(thread.id).then((removed) => { if (removed) onDeleted(); else setConfirming(false); }); }}>{t("Delete")}</Button>
						<Button type="button" size="xs" variant="ghost" onClick={() => setConfirming(false)}>{t("Keep")}</Button>
					</>
				) : (
					<Button type="button" size="icon-xs" variant="ghost" aria-label={t("Delete this question")} title={t("Delete")} onClick={() => setConfirming(true)}><Trash2Icon aria-hidden="true" /></Button>
				)}
			</PanelHeader>
			<div ref={scroller} data-testid="reader-thread" onScroll={follow.onScroll} onWheel={follow.onWheel} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 font-prose">
				{recall && <span className="-mb-1.5 font-ui text-xs text-muted-foreground">{t("The book's statement")}</span>}
				<button type="button" title={t("Show on the page")} onClick={() => onJump(thread.page, thread.region)}
					className="shrink-0 cursor-pointer self-start overflow-hidden rounded-md border border-border bg-white">
					{/* eslint-disable-next-line @next/next/no-img-element -- a stored capture served by the app's own API */}
					<img src={imageUrl(bookId, thread.cropImage)} alt={t("The selected region of page {0}", [thread.page])} className="block max-h-56 max-w-full object-contain" />
				</button>
				{thread.messages.map((message, index) => (
					<div key={message.id} data-testid={message.role === "user" ? "reader-learner-message" : "reader-helper-message"}
						className={message.role === "user" ? "ml-auto flex w-fit max-w-[85%] flex-col gap-1.5 rounded-xl bg-muted px-3 py-2 text-sm [overflow-wrap:anywhere]" : "flex flex-col gap-1.5 text-sm"}>
						{index === 0 && thread.mode === "explain" && <span className="font-ui text-xs text-muted-foreground">{t("Your explanation")}</span>}
						{index === 0 && recall && <span className="font-ui text-xs text-muted-foreground">{t("Your statement, from memory")}</span>}
						{index === 0 && thread.mode === "teaser" && <span className="font-ui text-xs text-muted-foreground">{t("Brain teaser")}</span>}
						{message.role === "user"
							// A teaser asked with one click has no words of the learner's to show.
							? index === 0 && thread.mode === "teaser" && message.text === BOOK_TEASER_REQUEST ? null : <p className="whitespace-pre-wrap font-medium">{message.text}</p>
							: message.text ? <MessageResponse>{message.text}</MessageResponse> : null}
						{message.pages && message.pages.length > 0 && (
							<div data-testid="reader-consulted-pages" className="flex flex-wrap items-center gap-1 font-ui text-xs text-muted-foreground">
								<span>{t("Consulted")}</span>
								{message.pages.map((page) => (
									<button key={page} type="button" title={t("Go to page {0}", [page])} onClick={() => onJump(page)}
										className="cursor-pointer rounded-sm border border-border px-1.5 py-0.5 transition-colors hover:bg-accent hover:text-foreground">
										p. {page}
									</button>
								))}
							</div>
						)}
						{message.stopped && <span className="font-ui text-xs text-muted-foreground">{t("Stopped")}</span>}
						{message.error !== undefined && <span role="alert" className="text-xs text-destructive">{t(message.error)}</span>}
					</div>
				))}
				{answering && (
					<div data-testid="reader-streaming-answer" className="text-sm">
						{streamText ? <MessageResponse>{streamText}</MessageResponse> : (
							<span className="flex items-center gap-2 font-ui text-xs text-muted-foreground">
								<BrailleSpinner label={t("Answering")} />
								{activity && <span data-testid="reader-activity">{activity}…</span>}
							</span>
						)}
					</div>
				)}
				{recall && entry && checked && (
					<div data-testid="reader-recall-rating" className="flex shrink-0 flex-wrap items-center gap-1.5 rounded-md border border-border px-3 py-2 font-ui text-xs">
						{rated ? (
							<span className="text-muted-foreground">{t("You rated this recall: {0}. It comes back {1}.", [t(RATING_LABEL[rated.rating]), dueLabel(entry, now)])}</span>
						) : (
							<>
								<span className="mr-1 text-muted-foreground">{t("How did it go?")}</span>
								{(["missed", "partly", "got"] as const).map((choice) => (
									<Button key={choice} type="button" size="xs" variant={suggested === choice ? "default" : "outline"} disabled={rating} data-testid={`reader-recall-rate-${choice}`}
										title={suggested === choice ? t("The companion's suggestion") : undefined}
										onClick={() => { setRating(true); void onReview(entry.id, choice, thread.id).finally(() => setRating(false)); }}>
										{t(RATING_LABEL[choice])}
									</Button>
								))}
							</>
						)}
					</div>
				)}
				{error && <AskError message={error} />}
				{retryable && (
					<button type="button" className="cursor-pointer self-start font-ui text-xs text-muted-foreground hover:text-foreground" onClick={() => void threads.retry(thread.id)}>{t("Retry answer")}</button>
				)}
			</div>
			<div className="shrink-0 border-t border-border p-3">
				<Composer placeholder={thread.mode === "teaser" ? t("Your answer, or “another”…") : t("Ask a follow-up…")} answering={answering} focusKey={thread.id}
					onSend={(text) => threads.followUp(thread.id, text)} onStop={() => threads.stop(thread.id)} onEscape={onBack} />
			</div>
		</>
	);
}

function DraftView({ draft, threads, onAsk, onMode, onCancel, onClose }: {
	draft: ReaderDraft;
	threads: BookThreads;
	onAsk: (text: string) => Promise<boolean>;
	onMode: (mode: "ask" | "explain") => void;
	onCancel: () => void;
	onClose: () => void;
}) {
	const explaining = draft.mode === "explain";
	const crop = (
		<div className="shrink-0 self-start overflow-hidden rounded-md border border-border bg-white">
			{draft.crop
				/* eslint-disable-next-line @next/next/no-img-element -- an in-memory capture, not a served asset */
				? <img data-testid="reader-draft-crop" src={`data:${draft.crop.mimeType};base64,${draft.crop.data}`} alt={t("The selected region of page {0}", [draft.page])} className="block max-h-64 max-w-full object-contain" />
				: <div className="flex h-20 w-40 items-center justify-center text-neutral-500">{draft.failed ? <span className="px-2 text-center font-ui text-xs">{t("The region could not be captured.")}</span> : <BrailleSpinner label={t("Capturing the region")} />}</div>}
		</div>
	);
	if (draft.mode === "teaser") {
		return (
			<>
				<PanelHeader onClose={onClose}>
					<span className="min-w-0 flex-1 truncate px-1">{t("Brain teaser · page {0}", [draft.page])}</span>
				</PanelHeader>
				<div data-testid="reader-teaser-draft" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
					{crop}
					{threads.openError ? (
						<>
							<AskError message={threads.openError} testId="reader-open-error" />
							<div className="flex gap-1.5">
								<Button type="button" size="xs" variant="secondary" onClick={() => void onAsk("")}>{t("Try again")}</Button>
								<Button type="button" size="xs" variant="ghost" onClick={onCancel}>{t("Cancel")}</Button>
							</div>
						</>
					) : draft.failed ? (
						<Button type="button" size="xs" variant="ghost" className="self-start" onClick={onCancel}>{t("Close")}</Button>
					) : (
						<span className="flex items-center gap-2 font-ui text-xs text-muted-foreground"><BrailleSpinner label={t("Finding a teaser")} />{t("Finding a teaser…")}</span>
					)}
				</div>
			</>
		);
	}
	const tab = (mode: "ask" | "explain", label: string) => (
		<button type="button" aria-pressed={draft.mode === mode} data-testid={`reader-draft-mode-${mode}`} onClick={() => onMode(mode)}
			className={`cursor-pointer rounded-md px-2 py-1 transition-colors ${draft.mode === mode ? "bg-secondary text-foreground" : "hover:bg-accent hover:text-foreground"}`}>
			{label}
		</button>
	);
	return (
		<>
			<PanelHeader onClose={onClose}>
				<span className="flex min-w-0 flex-1 items-center gap-1 px-1">
					{tab("ask", t("Ask"))}
					{tab("explain", t("Explain it myself"))}
					<span className="truncate pl-1">{t("· page {0}", [draft.page])}</span>
				</span>
			</PanelHeader>
			<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
				{crop}
				{explaining && (
					<p className="font-prose text-sm text-muted-foreground">
						{t("Write, in your own words, why each step of this passage follows and what it uses. The companion checks your explanation and points at the first gap instead of explaining it for you.")}
					</p>
				)}
				{threads.opening && <BrailleSpinner label={t("Sending")} />}
				{threads.openError && <AskError message={threads.openError} testId="reader-open-error" />}
			</div>
			<div className="shrink-0 border-t border-border p-3">
				<Composer placeholder={explaining ? t("This step follows because…") : t("Ask about this region…")} answering={false} focusKey={`${draft.key}:${draft.mode}`}
					{...(explaining ? {} : { starters: STARTERS })}
					onSend={onAsk} onEscape={onCancel} />
			</div>
		</>
	);
}

interface PanelCounts {
	questions: number;
	entries: number;
	due: number;
	notes: number;
}

/** The three lists a book keeps: the questions asked about it, the statements to know by heart, and the learner's own remarks. */
function PanelTabs({ active, counts, onView }: { active: "list" | "bank" | "notes"; counts: PanelCounts; onView: (view: PanelView) => void }) {
	const { questions, entries, due, notes } = counts;
	const tab = (kind: "list" | "bank" | "notes", label: string) => (
		<button type="button" aria-pressed={active === kind} data-testid={`reader-tab-${kind}`} onClick={() => onView({ kind })}
			className={`cursor-pointer rounded-md px-2 py-1 transition-colors ${active === kind ? "bg-secondary text-foreground" : "hover:bg-accent hover:text-foreground"}`}>
			{label}
		</button>
	);
	return (
		<span className="flex min-w-0 flex-1 items-center gap-1 px-1">
			{tab("list", `${t("Questions")}${questions ? ` · ${questions}` : ""}`)}
			{tab("bank", `${t("Bank")}${entries ? ` · ${entries}` : ""}`)}
			{tab("notes", `${t("Notes")}${notes ? ` · ${notes}` : ""}`)}
			{due > 0 && <span data-testid="reader-bank-due" className="truncate pl-1 text-foreground">{t("{0} to recall", [due])}</span>}
		</span>
	);
}

function EntryRow({ bookId, entry, now, attempts, onRecall, onJump, onOpenThread, onUpdate, onDelete }: {
	bookId: string;
	entry: BookEntry;
	now: number;
	/** The recalls already written for this entry, latest first. */
	attempts: readonly BookThread[];
	onRecall: () => void;
	onJump: (page: number, region?: BookRegion) => void;
	onOpenThread: (thread: BookThread) => void;
	onUpdate: (change: BookEntryUpdate) => Promise<boolean>;
	onDelete: () => void;
}) {
	const [open, setOpen] = useState(false);
	const [mode, setMode] = useState<"idle" | "edit" | "delete">("idle");
	const [fields, setFields] = useState({ kind: entry.kind, label: entry.label, title: entry.title });
	const [saving, setSaving] = useState(false);
	const due = isEntryDue(entry, new Date(now));
	const save = async () => {
		setSaving(true);
		try {
			if (await onUpdate(fields)) setMode("idle");
		} finally {
			setSaving(false);
		}
	};
	return (
		<li data-testid="reader-bank-row" className="flex flex-col gap-2 border-b border-border px-3 py-2.5">
			<div className="flex items-start gap-1.5">
				<Button type="button" size="icon-xs" variant="ghost" aria-expanded={open} aria-label={open ? t("Hide the statement") : t("Show the statement")} title={open ? t("Hide the statement") : t("Show the statement")} onClick={() => setOpen((shown) => !shown)}>
					{open ? <ChevronDownIcon aria-hidden="true" /> : <ChevronRightIcon aria-hidden="true" />}
				</Button>
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="font-prose text-sm [overflow-wrap:anywhere]">{bookEntryName(entry)}</span>
					<span className="font-ui text-xs text-muted-foreground">
						{capitalized(t(entry.kind))} · {t("page {0}", [entry.page])} · <span className={due ? "text-foreground" : undefined}>{dueLabel(entry, now)}</span>
						{entry.reviews.length > 0 ? t(" · recalled {0}×", [entry.reviews.length]) : ""}
					</span>
				</span>
				<Button type="button" size="xs" variant={due ? "default" : "secondary"} data-testid="reader-bank-recall" onClick={onRecall}>{t("Recall")}</Button>
			</div>
			{open && (
				<div className="flex flex-col gap-2 pl-7">
					<button type="button" title={t("Show on the page")} onClick={() => onJump(entry.page, entry.region)} className="cursor-pointer self-start overflow-hidden rounded-md border border-border bg-white">
						{/* eslint-disable-next-line @next/next/no-img-element -- a stored capture served by the app's own API */}
						<img src={imageUrl(bookId, entry.cropImage)} alt={t("The saved region of page {0}", [entry.page])} loading="lazy" className="block max-h-56 max-w-full object-contain" />
					</button>
					{mode === "idle" && (
						<div className="flex flex-wrap items-center gap-1 font-ui text-xs text-muted-foreground">
							<Button type="button" size="xs" variant="ghost" onClick={() => { setFields({ kind: entry.kind, label: entry.label, title: entry.title }); setMode("edit"); }}><PencilIcon aria-hidden="true" />{t("Rename")}</Button>
							<Button type="button" size="xs" variant="ghost" onClick={() => setMode("delete")}><Trash2Icon aria-hidden="true" />{t("Remove")}</Button>
							{attempts.slice(0, 3).map((thread) => (
								<button key={thread.id} type="button" title={t("Open this recall")} onClick={() => onOpenThread(thread)}
									className="cursor-pointer rounded-sm border border-border px-1.5 py-0.5 transition-colors hover:bg-accent hover:text-foreground">
									{t("Recall of {0}", [new Date(thread.createdAt).toLocaleDateString(currentLocale(), { day: "numeric", month: "short" })])}
								</button>
							))}
						</div>
					)}
					{mode === "edit" && (
						<form className="flex flex-col gap-1.5" onSubmit={(event) => { event.preventDefault(); void save(); }}>
							<div className="flex gap-1.5">
								<select aria-label={t("Kind")} value={fields.kind} onChange={(event) => setFields((current) => ({ ...current, kind: event.target.value as BookEntryKind }))}
									className="h-8 rounded-md border border-input bg-background px-2 font-ui text-xs">
									{BOOK_ENTRY_KINDS.map((kind) => <option key={kind} value={kind}>{capitalized(t(kind))}</option>)}
								</select>
								<Input aria-label={t("Label in the book")} placeholder={t("Theorem 3.1")} value={fields.label} maxLength={80} className="h-8 min-w-0 flex-1 font-prose"
									onChange={(event) => setFields((current) => ({ ...current, label: event.target.value }))} />
							</div>
							<Input aria-label={t("What it is about")} placeholder={t("What it is about, without giving it away")} value={fields.title} maxLength={160} className="h-8 font-prose"
								onChange={(event) => setFields((current) => ({ ...current, title: event.target.value }))} />
							<div className="flex gap-1.5">
								<Button type="submit" size="xs" disabled={saving}>{t("Save")}</Button>
								<Button type="button" size="xs" variant="ghost" onClick={() => setMode("idle")}>{t("Cancel")}</Button>
							</div>
						</form>
					)}
					{mode === "delete" && (
						<div className="flex flex-wrap items-center gap-1.5 font-ui text-xs">
							<span>{t("Remove it from the bank?")}</span>
							<Button type="button" size="xs" variant="destructive" data-testid="reader-bank-delete-confirm" onClick={onDelete}>{t("Remove")}</Button>
							<Button type="button" size="xs" variant="ghost" onClick={() => setMode("idle")}>{t("Keep")}</Button>
						</div>
					)}
				</div>
			)}
		</li>
	);
}

function BankView({ bookId, entries, saving, threads, counts, onView, onClose, onJump, onUpdate, onDelete }: {
	bookId: string;
	entries: readonly BookEntry[];
	saving: number;
	threads: BookThreads;
	counts: PanelCounts;
	onView: (view: PanelView) => void;
	onClose: () => void;
	onJump: (page: number, region?: BookRegion) => void;
	onUpdate: (entryId: string, change: BookEntryUpdate) => Promise<boolean>;
	onDelete: (entryId: string) => void;
}) {
	const now = useNow();
	const at = new Date(now);
	// What is due comes first, longest overdue on top; the rest in the book's order.
	const due = entries.filter((entry) => isEntryDue(entry, at)).sort((a, b) => Date.parse(a.due) - Date.parse(b.due));
	const later = entries.filter((entry) => !isEntryDue(entry, at)).sort((a, b) => a.page - b.page || a.region.y - b.region.y);
	return (
		<>
			<PanelHeader onClose={onClose}>
				<PanelTabs active="bank" counts={counts} onView={onView} />
			</PanelHeader>
			<div data-testid="reader-bank" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
				{entries.length === 0 && saving === 0 && (
					<p className="p-4 font-prose text-sm text-muted-foreground">
						{t("Drag a rectangle over a definition or a theorem and press Save. It comes back here to be stated from memory, at growing intervals, and the companion checks your statement against the book's.")}
					</p>
				)}
				{due.length > 1 && (
					<div className="flex items-center gap-2 border-b border-border px-3 py-2 font-ui text-xs text-muted-foreground">
						<span className="min-w-0 flex-1">{t("{0} statements are due.", [due.length])}</span>
						<Button type="button" size="xs" data-testid="reader-bank-review" onClick={() => onView({ kind: "recall", entryId: due[0]!.id })}>{t("Start with the oldest")}</Button>
					</div>
				)}
				<ul className="flex flex-col">
					{[...due, ...later].map((entry) => (
						<EntryRow key={entry.id} bookId={bookId} entry={entry} now={now}
							attempts={threads.threads.filter((thread) => thread.entryId === entry.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))}
							onRecall={() => onView({ kind: "recall", entryId: entry.id })} onJump={onJump}
							onOpenThread={(thread) => onView({ kind: "thread", id: thread.id })}
							onUpdate={(change) => onUpdate(entry.id, change)} onDelete={() => onDelete(entry.id)} />
					))}
				</ul>
				{saving > 0 && (
					<div data-testid="reader-bank-saving" className="flex items-center gap-2 px-3 py-2.5 font-ui text-xs text-muted-foreground">
						<BrailleSpinner label={t("Saving")} />
						<span>{t("Reading the statement to file it…")}</span>
					</div>
				)}
			</div>
		</>
	);
}

/** One entry, named but not shown, waiting for the learner's statement. */
function RecallView({ entry, threads, onSend, onMissed, onBack, onClose }: {
	entry: BookEntry;
	threads: BookThreads;
	onSend: (text: string) => Promise<boolean>;
	/** The learner gives up before writing anything. */
	onMissed: () => void;
	onBack: () => void;
	onClose: () => void;
}) {
	const { clearOpenError } = threads;
	useEffect(() => { clearOpenError(); }, [clearOpenError, entry.id]);
	return (
		<>
			<PanelHeader onClose={onClose}>
				<Button type="button" size="icon-xs" variant="ghost" aria-label={t("Theorem bank")} title={t("Theorem bank")} onClick={onBack}><ArrowLeftIcon aria-hidden="true" /></Button>
				<span className="min-w-0 flex-1 truncate">{t("Recall · page {0}", [entry.page])}</span>
			</PanelHeader>
			<div data-testid="reader-recall" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
				<span className="font-ui text-xs text-muted-foreground">{t("State from memory")}</span>
				<p className="font-prose text-lg [overflow-wrap:anywhere]">{bookEntryName(entry)}</p>
				<p className="font-prose text-sm text-muted-foreground">
					{t("Write the full statement, with every hypothesis and quantifier. It is covered on the page until you send; the companion then compares yours with the book's and you rate yourself.")}
				</p>
				<button type="button" data-testid="reader-recall-missed" className="cursor-pointer self-start font-ui text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={onMissed}>
					{t("I can't recall it. Show it to me.")}
				</button>
				{threads.opening && <BrailleSpinner label={t("Sending")} />}
				{threads.openError && <AskError message={threads.openError} testId="reader-open-error" />}
			</div>
			<div className="shrink-0 border-t border-border p-3">
				<Composer placeholder={t("State it as precisely as you can…")} answering={false} focusKey={`recall:${entry.id}`} onSend={onSend} onEscape={onBack} />
			</div>
		</>
	);
}

function NotesView({ bookId, notes, counts, onView, onClose, onJump }: {
	bookId: string;
	notes: readonly BookNote[];
	counts: PanelCounts;
	onView: (view: PanelView) => void;
	onClose: () => void;
	onJump: (page: number, region?: BookRegion) => void;
}) {
	const ordered = [...notes].sort((a, b) => a.page - b.page || a.region.y - b.region.y);
	return (
		<>
			<PanelHeader onClose={onClose}>
				<PanelTabs active="notes" counts={counts} onView={onView} />
			</PanelHeader>
			<div data-testid="reader-notes" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
				{ordered.length === 0 && (
					<p className="p-4 font-prose text-sm text-muted-foreground">
						{t("Drag a rectangle on the page and press Note to pin a remark there: your own words, formulas, a photo of a derivation, a figure from elsewhere. Notes are yours alone; they are not sent to the model.")}
					</p>
				)}
				{ordered.map((note) => (
					<button key={note.id} type="button" data-testid="reader-note-row" onClick={() => { onView({ kind: "note", id: note.id }); onJump(note.page, note.region); }}
						className="flex cursor-pointer items-start gap-3 border-b border-border px-3 py-2.5 text-left transition-colors hover:bg-accent/50">
						{note.images[0] && (
							<span className="flex h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded-sm border border-border bg-white">
								{/* eslint-disable-next-line @next/next/no-img-element -- a stored picture served by the app's own API */}
								<img src={imageUrl(bookId, note.images[0])} alt="" loading="lazy" className="max-h-full max-w-full object-contain" />
							</span>
						)}
						<span className="flex min-w-0 flex-1 flex-col gap-0.5">
							<span className="line-clamp-2 font-prose text-sm">{note.text.trim() || (note.images.length ? t("Picture") : t("Empty note"))}</span>
							<span className="font-ui text-xs text-muted-foreground">{t("Page {0}", [note.page])}{note.images.length ? ` · ${tn(note.images.length, "picture", "pictures")}` : ""}</span>
						</span>
					</button>
				))}
			</div>
		</>
	);
}

/** One remark, written in place: the text saves as it is typed, pictures as they are added. */
function NoteView({ bookId, note, onBack, onClose, onJump, onText, onImages, onDelete }: {
	bookId: string;
	note: BookNote;
	onBack: () => void;
	onClose: () => void;
	onJump: (page: number, region?: BookRegion) => void;
	onText: (text: string) => void;
	onImages: (change: Pick<BookNoteUpdate, "addImages" | "removeImages">) => Promise<boolean>;
	onDelete: () => void;
}) {
	// A note with words opens rendered, formulas typeset; an empty one opens ready to type.
	const [editing, setEditing] = useState(!note.text.trim());
	const [adding, setAdding] = useState(0);
	const [problem, setProblem] = useState<string | null>(null);
	const [confirming, setConfirming] = useState(false);
	const input = useRef<HTMLTextAreaElement>(null);
	const picker = useRef<HTMLInputElement>(null);
	useEffect(() => { if (editing) input.current?.focus({ preventScroll: true }); }, [editing]);
	const room = BOOK_NOTE_MAX_IMAGES - note.images.length;
	const add = async (files: File[]) => {
		const pictures = files.filter((file) => file.type.startsWith("image/"));
		if (pictures.length === 0) { if (files.length) setProblem(t("Only pictures can be added to a note.")); return; }
		if (pictures.length > room) { setProblem(t("A note holds at most {0} pictures.", [BOOK_NOTE_MAX_IMAGES])); if (room <= 0) return; }
		else setProblem(null);
		setAdding((count) => count + 1);
		try {
			// One picture per request: several large ones together would exceed what the server accepts.
			for (const file of pictures.slice(0, room)) {
				let image: BookImageInput;
				try {
					image = await imageInputFromFile(file);
				} catch {
					setProblem(t("A picture could not be read."));
					continue;
				}
				await onImages({ addImages: [image] });
			}
		} finally {
			setAdding((count) => count - 1);
		}
	};
	const carriesFiles = (event: React.DragEvent) => Array.from(event.dataTransfer.types).includes("Files");
	return (
		<>
			<PanelHeader onClose={onClose}>
				<Button type="button" size="icon-xs" variant="ghost" aria-label={t("All notes")} title={t("All notes")} onClick={onBack}><ArrowLeftIcon aria-hidden="true" /></Button>
				<button type="button" className="min-w-0 flex-1 cursor-pointer truncate text-left hover:text-foreground" title={t("Show on the page")} onClick={() => onJump(note.page, note.region)}>
					{t("Note · page {0}", [note.page])}
				</button>
				{confirming ? (
					<>
						<span>{t("Delete?")}</span>
						<Button type="button" size="xs" variant="destructive" data-testid="reader-note-delete-confirm" onClick={onDelete}>{t("Delete")}</Button>
						<Button type="button" size="xs" variant="ghost" onClick={() => setConfirming(false)}>{t("Keep")}</Button>
					</>
				) : (
					<Button type="button" size="icon-xs" variant="ghost" aria-label={t("Delete this note")} title={t("Delete")} onClick={() => setConfirming(true)}><Trash2Icon aria-hidden="true" /></Button>
				)}
			</PanelHeader>
			<div data-testid="reader-note" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3"
				// The app's content area turns dropped files into chat attachments; here a dropped picture joins the note.
				onDragOver={(event) => { if (!carriesFiles(event)) return; event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = "copy"; }}
				onDrop={(event) => { if (!carriesFiles(event)) return; event.preventDefault(); event.stopPropagation(); void add(Array.from(event.dataTransfer.files)); }}>
				{editing ? (
					<Textarea ref={input} aria-label={t("Note")} data-testid="reader-note-input" value={note.text} maxLength={BOOK_NOTE_MAX_CHARS}
						placeholder={t("Your remark. Markdown and $LaTeX$ work. Paste or drop a picture to add it.")}
						className="min-h-40 shrink-0 resize-y font-prose text-sm"
						onChange={(event) => onText(event.target.value)}
						onPaste={(event) => {
							const files = Array.from(event.clipboardData.files);
							if (files.some((file) => file.type.startsWith("image/"))) { event.preventDefault(); void add(files); }
						}}
						onKeyDown={(event) => {
							if (event.key !== "Escape") return;
							event.preventDefault();
							event.stopPropagation();
							if (note.text.trim()) setEditing(false); else onBack();
						}} />
				) : (
					<div data-testid="reader-note-text" className="shrink-0 font-prose text-sm" onDoubleClick={() => setEditing(true)}>
						<MessageResponse>{note.text}</MessageResponse>
					</div>
				)}
				<div className="flex shrink-0 flex-wrap items-center gap-1 font-ui text-xs text-muted-foreground">
					<Button type="button" size="xs" variant="ghost" data-testid="reader-note-mode" disabled={editing && !note.text.trim()} onClick={() => setEditing((current) => !current)}>
						{editing ? <><EyeIcon aria-hidden="true" />{t("Preview")}</> : <><PencilIcon aria-hidden="true" />{t("Edit")}</>}
					</Button>
					<Button type="button" size="xs" variant="ghost" data-testid="reader-note-add-picture" disabled={room <= 0 || adding > 0} onClick={() => picker.current?.click()}>
						<ImagePlusIcon aria-hidden="true" />{t("Add picture")}
					</Button>
					<input ref={picker} type="file" accept="image/*" multiple hidden
						onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ""; void add(files); }} />
					{adding > 0 && <BrailleSpinner label={t("Adding the picture")} />}
					{editing && <span className="ml-auto">{t("Saved as you type")}</span>}
				</div>
				{problem && <span role="alert" className="shrink-0 font-ui text-xs text-destructive">{problem}</span>}
				{note.images.map((image) => (
					<div key={image} data-testid="reader-note-picture" className="group relative shrink-0 self-start overflow-hidden rounded-md border border-border bg-white">
						{/* eslint-disable-next-line @next/next/no-img-element -- a stored picture served by the app's own API */}
						<img src={imageUrl(bookId, image)} alt={t("A picture in this note")} className="block max-h-96 max-w-full object-contain" />
						<button type="button" aria-label={t("Remove this picture")} title={t("Remove this picture")} onClick={() => void onImages({ removeImages: [image] })}
							className="absolute right-1 top-1 flex size-6 cursor-pointer items-center justify-center rounded-md bg-black/60 text-white opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100">
							<XIcon className="size-3.5" aria-hidden="true" />
						</button>
					</div>
				))}
			</div>
		</>
	);
}

function ListView({ bookId, threads, entries, counts, onOpen, onView, onClose }: { bookId: string; threads: BookThreads; entries: readonly BookEntry[]; counts: PanelCounts; onOpen: (thread: BookThread) => void; onView: (view: PanelView) => void; onClose: () => void }) {
	const ordered = threads.threads.filter((thread) => isQuestion(thread, entries)).sort((a, b) => a.page - b.page || a.region.y - b.region.y);
	return (
		<>
			<PanelHeader onClose={onClose}>
				<PanelTabs active="list" counts={counts} onView={onView} />
			</PanelHeader>
			<div data-testid="reader-thread-list" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
				{ordered.length === 0 && (
					<p className="p-4 font-prose text-sm text-muted-foreground">
						{t("Drag a rectangle over anything on the page: a formula, a proof step, a figure. Then ask about it, ask for a teaser on it, highlight it to find it again, save a statement to the bank to know it by heart, or pin a note of your own to it.")}
					</p>
				)}
				{ordered.map((thread) => (
					<button key={thread.id} type="button" data-testid="reader-thread-row" onClick={() => onOpen(thread)}
						className="flex cursor-pointer items-start gap-3 border-b border-border px-3 py-2.5 text-left transition-colors hover:bg-accent/50">
						<span className="flex h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded-sm border border-border bg-white">
							{/* eslint-disable-next-line @next/next/no-img-element -- a stored capture served by the app's own API */}
							<img src={imageUrl(bookId, thread.cropImage)} alt="" loading="lazy" className="max-h-full max-w-full object-contain" />
						</span>
						<span className="flex min-w-0 flex-1 flex-col gap-0.5">
							<span className="line-clamp-2 font-prose text-sm">{thread.mode === "teaser" ? thread.messages[1]?.text || t("Brain teaser") : thread.messages[0]?.text ?? t("Question")}</span>
							<span className="font-ui text-xs text-muted-foreground">
								{t("Page {0}", [thread.page])}{thread.mode === "explain" ? t(" · your explanation") : thread.mode === "recall" ? t(" · recall") : thread.mode === "teaser" ? t(" · teaser") : ""}{threads.answering[thread.id] !== undefined ? t(" · answering…") : ""}
							</span>
						</span>
					</button>
				))}
			</div>
		</>
	);
}

export function ThreadPanel({ bookId, placement, view, draft, threads, onView, onClose, onJump, onAskDraft, onDraftMode, onCancelDraft, entries, savingEntries, onRecall, onReviewEntry, onUpdateEntry, onDeleteEntry, notes, onNoteText, onNoteImages, onDeleteNote }: {
	bookId: string;
	/** Beside the PDF when the reader is wide; under it when a side panel would crush the page. */
	placement: "side" | "bottom";
	view: PanelView;
	draft: ReaderDraft | null;
	threads: BookThreads;
	onView: (view: PanelView) => void;
	onClose: () => void;
	onJump: (page: number, region?: BookRegion) => void;
	onAskDraft: (text: string) => Promise<boolean>;
	onDraftMode: (mode: "ask" | "explain") => void;
	onCancelDraft: () => void;
	/** The theorem bank: statements saved from this book. */
	entries: readonly BookEntry[];
	/** Regions being filed into the bank right now. */
	savingEntries: number;
	/** Send a statement written from memory. True once its thread is open. */
	onRecall: (entryId: string, text: string) => Promise<boolean>;
	/** The learner's verdict on a recall; without a thread when they gave up before writing. */
	onReviewEntry: (entryId: string, rating: BookEntryRating, threadId?: string) => Promise<void>;
	onUpdateEntry: (entryId: string, change: BookEntryUpdate) => Promise<boolean>;
	onDeleteEntry: (entryId: string) => void;
	/** The learner's remarks on this book. */
	notes: readonly BookNote[];
	/** The text of a note as it is typed; saving is the reader's business. */
	onNoteText: (noteId: string, text: string) => void;
	onNoteImages: (noteId: string, change: Pick<BookNoteUpdate, "addImages" | "removeImages">) => Promise<boolean>;
	onDeleteNote: (noteId: string) => void;
}) {
	const thread = view.kind === "thread" ? threads.threads.find((entry) => entry.id === view.id) : undefined;
	const threadEntry = thread?.entryId ? entries.find((entry) => entry.id === thread.entryId) : undefined;
	const recalled = view.kind === "recall" ? entries.find((entry) => entry.id === view.entryId) : undefined;
	/** Where a thread's back arrow leads: a recall returns to the bank it came from. */
	const home: PanelView = threadEntry ? { kind: "bank" } : { kind: "list" };
	const note = view.kind === "note" ? notes.find((entry) => entry.id === view.id) : undefined;
	const now = useNow();
	const counts: PanelCounts = {
		questions: threads.threads.filter((entry) => isQuestion(entry, entries)).length,
		entries: entries.length,
		due: entries.filter((entry) => isEntryDue(entry, new Date(now))).length,
		notes: notes.length,
	};
	return (
		<aside aria-label={t("Questions about this book")} data-testid="reader-panel" data-placement={placement}
			className={`flex shrink-0 flex-col border-border bg-background ${placement === "side" ? "w-[26rem] max-w-[45vw] border-l" : "h-[46%] min-h-56 w-full border-t"}`}>
			{view.kind === "draft" && draft
				? <DraftView draft={draft} threads={threads} onAsk={onAskDraft} onMode={onDraftMode} onCancel={onCancelDraft} onClose={onClose} />
				: thread
					? <ThreadView key={thread.id} bookId={bookId} thread={thread} entry={threadEntry} threads={threads} onBack={() => onView(home)} onClose={onClose} onJump={onJump} onDeleted={() => onView(home)} onReview={onReviewEntry} />
					: recalled
						? <RecallView key={recalled.id} entry={recalled} threads={threads} onSend={(text) => onRecall(recalled.id, text)} onBack={() => onView({ kind: "bank" })} onClose={onClose}
							onMissed={() => { void onReviewEntry(recalled.id, "missed"); onView({ kind: "bank" }); onJump(recalled.page, recalled.region); }} />
						: note
							? <NoteView key={note.id} bookId={bookId} note={note} onBack={() => onView({ kind: "notes" })} onClose={onClose} onJump={onJump}
								onText={(text) => onNoteText(note.id, text)} onImages={(change) => onNoteImages(note.id, change)} onDelete={() => { onDeleteNote(note.id); onView({ kind: "notes" }); }} />
						: view.kind === "notes" || view.kind === "note"
							? <NotesView bookId={bookId} notes={notes} counts={counts} onView={onView} onClose={onClose} onJump={onJump} />
						: view.kind === "bank" || view.kind === "recall"
							? <BankView bookId={bookId} entries={entries} saving={savingEntries} threads={threads} counts={counts} onView={onView} onClose={onClose} onJump={onJump} onUpdate={onUpdateEntry} onDelete={onDeleteEntry} />
							: <ListView bookId={bookId} threads={threads} entries={entries} counts={counts} onOpen={(entry) => { onView({ kind: "thread", id: entry.id }); onJump(entry.page, entry.region); }} onView={onView} onClose={onClose} />}
		</aside>
	);
}

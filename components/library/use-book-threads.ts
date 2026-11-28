"use client";

/**
 * A book's question threads in the reader (books wave): the saved threads,
 * the text streaming into each running answer, and the ask/stop/delete
 * calls. Answers are server-owned runs — leaving the page does not stop
 * them — so a view that finds answers already in flight polls the record
 * until they settle instead of re-asking.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { BookDetail, BookImageInput, BookRegion, BookThread, BookThreadContext } from "@/src/core";
import { t } from "@/components/i18n";

export interface BookOpenAsk {
	page: number;
	region: BookRegion;
	crop: BookImageInput;
	pageImage?: BookImageInput;
	context?: BookThreadContext;
	/** "explain": the text is the learner's own explanation, to be checked.
	 *  "teaser": the companion poses a small problem; the text may be empty. */
	mode?: "explain" | "teaser";
	text: string;
}

/** A bank entry stated from memory, to be checked against its saved region. */
export interface BookRecallAsk {
	entryId: string;
	text: string;
}

interface StreamEvent {
	type: "thread" | "text" | "activity" | "done" | "error";
	thread?: BookThread;
	text?: string;
	error?: string;
}

export interface BookThreadsState {
	threads: BookThread[];
	/** threadId → answer text so far, for answers still being generated. */
	answering: Record<string, string>;
	/** threadId → what the companion is consulting in the book right now. */
	activity: Record<string, string>;
	/** threadId → why the last ask on it failed before reaching the model. */
	errors: Record<string, string>;
	/** A first question sent, whose thread the server has not named yet. */
	opening: boolean;
	/** Why opening a new thread failed. */
	openError: string | null;
}

async function failureOf(res: Response): Promise<string> {
	try {
		const body = await res.json() as { error?: unknown };
		if (typeof body.error === "string" && body.error) return body.error;
	} catch { /* not JSON */ }
	return t("The request failed ({0}).", [res.status]);
}

const requestId = () => `ask_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`;

export function useBookThreads(bookId: string, initial: BookDetail | null) {
	const [state, setState] = useState<BookThreadsState>({ threads: [], answering: {}, activity: {}, errors: {}, opening: false, openError: null });
	const alive = useRef(true);
	/** Threads whose answer THIS view is streaming; the poll leaves them alone. */
	const streaming = useRef(new Set<string>());
	useEffect(() => {
		alive.current = true;
		return () => { alive.current = false; };
	}, []);

	// Adopt the record the reader loaded.
	const seeded = useRef<BookDetail | null>(null);
	useEffect(() => {
		if (!initial || seeded.current === initial) return;
		seeded.current = initial;
		setState((current) => ({ ...current, threads: initial.book.threads, answering: initial.answering }));
	}, [initial]);

	const upsert = useCallback((thread: BookThread) => {
		setState((current) => ({
			...current,
			threads: current.threads.some((entry) => entry.id === thread.id)
				? current.threads.map((entry) => entry.id === thread.id ? thread : entry)
				: [...current.threads, thread],
		}));
	}, []);

	/** Read one ask's NDJSON stream to its end. Returns the thread id. */
	const consume = useCallback(async (res: Response, onThread?: (thread: BookThread) => void): Promise<string | null> => {
		const reader = res.body?.getReader();
		if (!reader) return null;
		const decoder = new TextDecoder();
		let buffer = "";
		let threadId: string | null = null;
		const handle = (event: StreamEvent) => {
			if (!alive.current) return;
			if (event.type === "thread" && event.thread) {
				threadId = event.thread.id;
				streaming.current.add(threadId);
				upsert(event.thread);
				const id = threadId;
				setState((current) => ({ ...current, answering: { ...current.answering, [id]: current.answering[id] ?? "" } }));
				onThread?.(event.thread);
			} else if (event.type === "text" && threadId) {
				const id = threadId;
				setState((current) => ({ ...current, answering: { ...current.answering, [id]: event.text ?? "" } }));
			} else if (event.type === "activity" && threadId) {
				const id = threadId;
				setState((current) => ({ ...current, activity: { ...current.activity, [id]: event.text ?? "" } }));
			} else if ((event.type === "done" || event.type === "error") && threadId) {
				const id = threadId;
				streaming.current.delete(id);
				if (event.thread) upsert(event.thread);
				setState((current) => {
					const { [id]: _finished, ...answering } = current.answering;
					const { [id]: _looked, ...activity } = current.activity;
					return { ...current, answering, activity, ...(event.type === "error" ? { errors: { ...current.errors, [id]: event.error ?? t("The answer failed.") } } : {}) };
				});
			}
		};
		try {
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				let newline: number;
				while ((newline = buffer.indexOf("\n")) >= 0) {
					const line = buffer.slice(0, newline).trim();
					buffer = buffer.slice(newline + 1);
					if (line) { try { handle(JSON.parse(line) as StreamEvent); } catch { /* a torn line: the record is the truth */ } }
				}
			}
		} catch { /* connection lost: the run continues server-side and the poll below adopts it */ }
		if (threadId) streaming.current.delete(threadId);
		return threadId;
	}, [upsert]);

	const refresh = useCallback(async () => {
		const res = await fetch(`/api/books/${encodeURIComponent(bookId)}`, { cache: "no-store" });
		if (!res.ok || !alive.current) return;
		const detail = await res.json() as BookDetail;
		if (!alive.current) return;
		setState((current) => {
			// Keep the live text of answers this view is streaming itself.
			const answering = { ...detail.answering };
			for (const id of streaming.current) if (current.answering[id] !== undefined) answering[id] = current.answering[id]!;
			const threads = detail.book.threads.map((thread) => streaming.current.has(thread.id) ? current.threads.find((entry) => entry.id === thread.id) ?? thread : thread);
			return { ...current, threads, answering };
		});
	}, [bookId]);

	// Answers running without a stream attached here (a reload, another window): poll until they settle.
	const detached = Object.keys(state.answering).some((id) => !streaming.current.has(id));
	useEffect(() => {
		if (!detached) return;
		const timer = setInterval(() => { void refresh(); }, 1000);
		return () => clearInterval(timer);
	}, [detached, refresh]);

	const post = useCallback((body: unknown) => fetch(`/api/books/${encodeURIComponent(bookId)}/threads`, {
		method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
	}), [bookId]);

	/** Ask the first question about a freshly selected region. Resolves to
	 *  the new thread's id as soon as the server names it. */
	const open = useCallback((ask: BookOpenAsk | BookRecallAsk): Promise<string | null> => new Promise((resolve) => {
		setState((current) => ({ ...current, opening: true, openError: null }));
		let named = false;
		const finish = (id: string | null) => { if (!named) { named = true; resolve(id); } };
		void (async () => {
			try {
				const res = await post({ ...ask, requestId: requestId() });
				if (!res.ok) {
					const message = await failureOf(res);
					if (alive.current) setState((current) => ({ ...current, opening: false, openError: message }));
					finish(null);
					return;
				}
				await consume(res, (thread) => {
					if (alive.current) setState((current) => ({ ...current, opening: false }));
					finish(thread.id);
				});
			} catch {
				if (alive.current) setState((current) => ({ ...current, opening: false, openError: t("The question could not be sent. Check that the app is still running.") }));
			}
			finish(null);
		})();
	}), [consume, post]);

	const send = useCallback(async (threadId: string, body: Record<string, unknown>): Promise<boolean> => {
		setState((current) => {
			const { [threadId]: _cleared, ...errors } = current.errors;
			return { ...current, errors };
		});
		try {
			const res = await post({ threadId, ...body, requestId: requestId() });
			if (!res.ok) {
				const message = await failureOf(res);
				if (alive.current) setState((current) => ({ ...current, errors: { ...current.errors, [threadId]: message } }));
				return false;
			}
			void consume(res);
			return true;
		} catch {
			if (alive.current) setState((current) => ({ ...current, errors: { ...current.errors, [threadId]: t("The question could not be sent. Check that the app is still running.") } }));
			return false;
		}
	}, [consume, post]);

	const followUp = useCallback((threadId: string, text: string) => send(threadId, { text }), [send]);
	const retry = useCallback((threadId: string) => send(threadId, { retry: true }), [send]);

	const stop = useCallback((threadId: string) => {
		void fetch(`/api/books/${encodeURIComponent(bookId)}/threads/${encodeURIComponent(threadId)}/stop`, { method: "POST" }).catch(() => {});
	}, [bookId]);

	const remove = useCallback(async (threadId: string): Promise<boolean> => {
		try {
			const res = await fetch(`/api/books/${encodeURIComponent(bookId)}/threads/${encodeURIComponent(threadId)}`, { method: "DELETE" });
			if (!res.ok && res.status !== 404) return false;
		} catch {
			return false;
		}
		streaming.current.delete(threadId);
		if (alive.current) setState((current) => {
			const { [threadId]: _answer, ...answering } = current.answering;
			const { [threadId]: _error, ...errors } = current.errors;
			return { ...current, threads: current.threads.filter((thread) => thread.id !== threadId), answering, errors };
		});
		return true;
	}, [bookId]);

	const clearOpenError = useCallback(() => setState((current) => current.openError === null ? current : { ...current, openError: null }), []);

	return { ...state, open, followUp, retry, stop, remove, clearOpenError };
}

export type BookThreads = ReturnType<typeof useBookThreads>;

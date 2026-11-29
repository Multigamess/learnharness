"use client";

/**
 * A book's progress in the reader (books wave): the finished sections and the
 * exercises, loaded with the book and changed on the spot. A change shows at
 * once; when the server refuses it, the saved state is read back.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { nextExerciseStatus, type BookContentsEntry, type BookExerciseStatus, type BookProgress, type BookProgressDetail } from "@/src/core";
import { t } from "@/components/i18n";

const JSON_HEADERS = { "Content-Type": "application/json" };

export interface BookProgressState {
	/** Null until loaded. The first load of a book reads its PDF, which can take a few seconds. */
	progress: BookProgress | null;
	/** The sections progress is counted over, as the server knows them. */
	sections: BookContentsEntry[];
	/** The text is being searched for exercises again. */
	finding: boolean;
	reload: () => Promise<void>;
	saveSections: (keys: string[]) => void;
	markExercise: (exerciseId: string, status: BookExerciseStatus) => void;
	/** To do → done → to go over again → to do: a click on the box beside the exercise on its page. */
	cycleExercise: (exerciseId: string) => void;
	removeExercise: (exerciseId: string) => void;
	addExercise: (label: string, page: number) => Promise<boolean>;
	findAgain: () => Promise<void>;
}

export function useBookProgress(bookId: string, describeFailure: (res: Response) => Promise<string>, notify: (message: string) => void): BookProgressState {
	const api = `/api/books/${encodeURIComponent(bookId)}/progress`;
	const [progress, setProgress] = useState<BookProgress | null>(null);
	const progressRef = useRef(progress);
	progressRef.current = progress;
	const [sections, setSections] = useState<BookContentsEntry[]>([]);
	const [finding, setFinding] = useState(false);

	const load = useCallback(async (find = false) => {
		try {
			const res = await fetch(api, find ? { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ find: true }) } : { cache: "no-store" });
			if (!res.ok) { notify(await describeFailure(res)); return; }
			const detail = await res.json() as BookProgressDetail;
			setProgress(detail.progress);
			setSections(detail.sections);
		} catch {
			notify(t("Your progress could not be loaded. Check that the app is still running."));
		}
	}, [api, describeFailure, notify]);
	useEffect(() => { void load(); }, [load]);

	const send = useCallback(async (url: string, method: string, body?: unknown): Promise<BookProgress | null> => {
		try {
			const res = await fetch(url, { method, ...(body === undefined ? {} : { headers: JSON_HEADERS, body: JSON.stringify(body) }) });
			if (!res.ok) { notify(await describeFailure(res)); void load(); return null; }
			return ((await res.json()) as { progress: BookProgress }).progress;
		} catch {
			notify(t("Your progress could not be saved. Check that the app is still running."));
			void load();
			return null;
		}
	}, [describeFailure, notify, load]);

	const saveSections = useCallback((keys: string[]) => {
		setProgress((current) => current && { ...current, sections: keys });
		void send(api, "PATCH", { sections: keys });
	}, [api, send]);

	const markExercise = useCallback((exerciseId: string, status: BookExerciseStatus) => {
		setProgress((current) => current && { ...current, exercises: current.exercises.map((exercise) => exercise.id === exerciseId ? { ...exercise, status } : exercise) });
		void send(`${api}/exercises/${encodeURIComponent(exerciseId)}`, "PATCH", { status });
	}, [api, send]);

	const cycleExercise = useCallback((exerciseId: string) => {
		const exercise = progressRef.current?.exercises.find((candidate) => candidate.id === exerciseId);
		if (exercise) markExercise(exerciseId, nextExerciseStatus(exercise.status));
	}, [markExercise]);

	const removeExercise = useCallback((exerciseId: string) => {
		setProgress((current) => current && { ...current, exercises: current.exercises.filter((exercise) => exercise.id !== exerciseId) });
		void send(`${api}/exercises/${encodeURIComponent(exerciseId)}`, "DELETE");
	}, [api, send]);

	const addExercise = useCallback(async (label: string, page: number): Promise<boolean> => {
		const saved = await send(`${api}/exercises`, "POST", { label, page });
		if (saved) setProgress(saved);
		return saved !== null;
	}, [api, send]);

	const findAgain = useCallback(async () => {
		setFinding(true);
		try { await load(true); } finally { setFinding(false); }
	}, [load]);

	const reload = useCallback(() => load(), [load]);
	return { progress, sections, finding, reload, saveSections, markExercise, cycleExercise, removeExercise, addExercise, findAgain };
}

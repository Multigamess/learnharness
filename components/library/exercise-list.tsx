"use client";

/**
 * The reader's exercises (books wave): every exercise found in the PDF's text
 * or added by hand, grouped by chapter (or by page on a sheet without
 * contents), each to tick when done or to flag to go over again.
 */
import { useMemo, useState } from "react";
import { CheckIcon, PlusIcon, RefreshCwIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { BOOK_EXERCISE_LABEL_MAX_CHARS, sectionAtPage, type BookContentsEntry, type BookExercise, type BookExerciseStatus, type BookProgress } from "@/src/core";
import { BrailleSpinner } from "@/components/braille-spinner";
import { Button } from "@/components/ui/button";
import { ProgressBar } from "./progress-bar";
import { t } from "@/components/i18n";

type Filter = "all" | "todo" | "review";

export interface ExerciseListProps {
	progress: BookProgress | null;
	sections: readonly BookContentsEntry[];
	finding: boolean;
	/** The page in view, where an exercise added by hand goes. */
	currentPage: number;
	onJump: (exercise: BookExercise) => void;
	onMark: (exerciseId: string, status: BookExerciseStatus) => void;
	onRemove: (exerciseId: string) => void;
	onAdd: (label: string, page: number) => Promise<boolean>;
	onFindAgain: () => void;
}

export function ExerciseList({ progress, sections, finding, currentPage, onJump, onMark, onRemove, onAdd, onFindAgain }: ExerciseListProps) {
	const [filter, setFilter] = useState<Filter>("all");
	const [label, setLabel] = useState("");
	const [adding, setAdding] = useState(false);
	const exercises = progress?.exercises ?? [];
	const done = exercises.filter((exercise) => exercise.status !== "todo").length;
	const toReview = exercises.filter((exercise) => exercise.status === "review").length;
	const shown = exercises.filter((exercise) => filter === "all" || exercise.status === filter);

	// Under their chapter when the book has contents, else under their page.
	const groups = useMemo(() => {
		const out: { key: string; title: string; items: BookExercise[] }[] = [];
		for (const exercise of shown) {
			const index = sections.length ? sectionAtPage(sections, exercise.page) : null;
			const key = index !== null ? `s${index}` : sections.length ? "before" : `p${exercise.page}`;
			const title = index !== null ? sections[index]?.title ?? "" : sections.length ? t("Before the first chapter") : t("Page {0}", [exercise.page]);
			const last = out[out.length - 1];
			if (last?.key === key) last.items.push(exercise);
			else out.push({ key, title, items: [exercise] });
		}
		return out;
	}, [shown, sections]);

	const add = async () => {
		const name = label.trim();
		if (!name || adding) return;
		setAdding(true);
		try {
			if (await onAdd(name, currentPage)) setLabel("");
		} finally {
			setAdding(false);
		}
	};

	if (!progress) return <div className="px-3 py-2"><BrailleSpinner label={t("Looking for exercises in the text")} /></div>;
	const chip = (value: Filter, text: string) => (
		<button type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}
			className={`cursor-pointer rounded-full px-2 py-0.5 font-ui text-xs transition-colors ${filter === value ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
			{text}
		</button>
	);
	return (
		<div className="flex min-h-0 flex-col" data-testid="reader-exercises">
			{exercises.length > 0 ? (
				<div className="flex shrink-0 flex-col gap-1.5 px-3 pb-2">
					<div className="flex items-baseline justify-between gap-2 font-ui text-xs text-muted-foreground">
						<span data-testid="reader-exercises-count">{t("{0} of {1} done", [done, exercises.length])}</span>
						{toReview > 0 && <span className="text-warning">{t("{0} to go over again", [toReview])}</span>}
					</div>
					<ProgressBar value={done / exercises.length} label={t("Exercises done")} />
					<div className="-ml-2 flex flex-wrap gap-0.5">
						{chip("all", t("All"))}
						{chip("todo", t("To do"))}
						{chip("review", t("To go over again"))}
					</div>
				</div>
			) : (
				<p className="px-3 pb-2 font-prose text-sm text-muted-foreground">
					{t("No exercises were found in the text of this PDF. Headings such as “Exercice 3” or “Exercise 2.4” are found by themselves; add others by hand below.")}
				</p>
			)}
			{exercises.length > 0 && shown.length === 0 && <p className="px-3 py-1 font-prose text-sm text-muted-foreground">{t("Nothing here.")}</p>}
			{groups.map((group) => (
				<section key={group.key} className="flex shrink-0 flex-col pb-1">
					<h3 className="truncate px-3 pb-0.5 pt-2 font-ui text-[11px] uppercase tracking-wider text-muted-foreground" title={group.title}>{group.title}</h3>
					<ul className="flex flex-col">
						{group.items.map((exercise) => (
							<ExerciseRow key={exercise.id} exercise={exercise} onJump={onJump} onMark={onMark} onRemove={onRemove} />
						))}
					</ul>
				</section>
			))}
			<form className="mt-2 flex shrink-0 items-center gap-1 border-t border-border px-3 pt-2" onSubmit={(event) => { event.preventDefault(); void add(); }}>
				<input value={label} maxLength={BOOK_EXERCISE_LABEL_MAX_CHARS} onChange={(event) => setLabel(event.target.value)}
					aria-label={t("Name of an exercise to add on page {0}", [currentPage])} placeholder={t("Add on p. {0}: Exercise 4…", [currentPage])}
					data-testid="reader-exercise-add-label"
					className="h-7 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 font-ui text-xs outline-none focus-visible:border-ring" />
				<Button type="submit" size="icon-xs" variant="secondary" disabled={!label.trim() || adding} aria-label={t("Add the exercise")} title={t("Add the exercise")}><PlusIcon /></Button>
			</form>
			<button type="button" disabled={finding} onClick={onFindAgain} data-testid="reader-exercises-find"
				className="mx-3 mb-1 mt-1.5 flex shrink-0 cursor-pointer items-center gap-1.5 self-start font-ui text-xs text-muted-foreground hover:text-foreground disabled:cursor-default">
				<RefreshCwIcon aria-hidden="true" className={`size-3 ${finding ? "animate-spin" : ""}`} />
				{finding ? t("Searching the text…") : t("Search the text again")}
			</button>
		</div>
	);
}

function ExerciseRow({ exercise, onJump, onMark, onRemove }: { exercise: BookExercise; onJump: (exercise: BookExercise) => void; onMark: (exerciseId: string, status: BookExerciseStatus) => void; onRemove: (exerciseId: string) => void }) {
	const done = exercise.status !== "todo";
	const review = exercise.status === "review";
	return (
		<li data-testid="reader-exercise" data-status={exercise.status} className="group flex items-start gap-2 px-3 py-1 hover:bg-accent/40">
			<button type="button" role="checkbox" aria-checked={done} data-testid="reader-exercise-check"
				aria-label={done ? t("{0}: mark it not done", [exercise.label]) : t("{0}: mark it done", [exercise.label])}
				onClick={() => onMark(exercise.id, done ? "todo" : "done")}
				className={`mt-0.5 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm border transition-colors ${
					review ? "border-warning text-warning" : done ? "border-success bg-success text-white" : "border-input hover:border-foreground/50"}`}>
				{review ? <RotateCcwIcon className="size-2.5" aria-hidden="true" /> : done ? <CheckIcon className="size-3" aria-hidden="true" /> : null}
			</button>
			<button type="button" onClick={() => onJump(exercise)} title={t("{0} (PDF page {1})", [exercise.title ? `${exercise.label} · ${exercise.title}` : exercise.label, exercise.page])}
				className="min-w-0 flex-1 cursor-pointer text-left font-prose text-sm leading-snug">
				<span className={`font-medium ${done && !review ? "text-muted-foreground" : ""}`}>{exercise.label}</span>
				{exercise.title && <span className="line-clamp-2 text-xs text-muted-foreground">{exercise.title}</span>}
			</button>
			<button type="button" aria-pressed={review} data-testid="reader-exercise-review"
				aria-label={review ? t("{0}: no longer to go over again", [exercise.label]) : t("{0}: to go over again", [exercise.label])}
				title={review ? t("No longer to go over again") : t("To go over again")}
				onClick={() => onMark(exercise.id, review ? "done" : "review")}
				className={`mt-0.5 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm transition-opacity hover:bg-accent ${review ? "text-warning" : "text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}>
				<RotateCcwIcon className="size-3" aria-hidden="true" />
			</button>
			<button type="button" data-testid="reader-exercise-remove" aria-label={t("Take {0} off the list", [exercise.label])} title={t("Take it off the list")}
				onClick={() => onRemove(exercise.id)}
				className="mt-0.5 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100">
				<XIcon className="size-3" aria-hidden="true" />
			</button>
		</li>
	);
}

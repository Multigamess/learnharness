"use client";

/**
 * THE LIBRARY (books wave): the books the learner reads inside the app.
 * A book is a pointer to a PDF on disk — adding one stores its path, never
 * a copy — plus the questions and highlights pinned to its pages.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { BookOpenIcon, FileSymlinkIcon, FolderIcon, HardDriveDownloadIcon, PencilIcon, Trash2Icon, XIcon } from "lucide-react";
import { BOOK_TITLE_MAX_CHARS, type BookSummary, type CourseSummary } from "@/src/core";
import { TopBar } from "@/components/top-bar";
import { timeAgo } from "@/components/sidebar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { pdfPathsOf, PdfPathPicker, useDesktopPaths } from "./pick-pdf";
import { pdfFilesOf, uploadPdf } from "./upload";
import { ProgressBar } from "./progress-bar";
import { t, tn } from "@/components/i18n";

export async function failureOf(res: Response): Promise<string> {
	try {
		const body = await res.json() as { error?: unknown };
		// Server messages are English sources too: shown in the interface language when the dictionary knows them.
		if (typeof body.error === "string" && body.error) return t(body.error);
	} catch { /* not JSON */ }
	return t("The request failed ({0}).", [res.status]);
}

export function fileName(path: string): string {
	return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

const NO_COURSES: readonly CourseSummary[] = [];

/** One book, in the library list or among a course's material. `courses` offers the choice of where it is filed. */
export function BookRow({ book, courses = NO_COURSES, onChanged, onNotice }: { book: BookSummary; courses?: readonly CourseSummary[]; onChanged: () => void; onNotice: (text: string | null) => void }) {
	// A book filed under a folder that is gone is shown as unfiled.
	const course = courses.find((candidate) => candidate.id === book.courseId);
	const api = `/api/books/${encodeURIComponent(book.id)}`;
	const [mode, setMode] = useState<"idle" | "rename" | "remove" | "locate">("idle");
	const [title, setTitle] = useState(book.title);
	const [copying, setCopying] = useState(false);
	const patch = async (body: Record<string, unknown>) => {
		try {
			const res = await fetch(api, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
			if (!res.ok) { onNotice(await failureOf(res)); return false; }
			const saved = await res.json() as { notice?: string };
			onNotice(saved.notice ? t(saved.notice) : null);
			onChanged();
			return true;
		} catch {
			onNotice(t("The change could not be saved. Check that the app is still running."));
			return false;
		}
	};
	const rename = async () => {
		const next = title.trim();
		if (!next || next === book.title) { setMode("idle"); setTitle(book.title); return; }
		if (await patch({ title: next })) setMode("idle");
	};
	const remove = async () => {
		try {
			const res = await fetch(api, { method: "DELETE" });
			if (!res.ok && res.status !== 404) { onNotice(await failureOf(res)); return; }
			onChanged();
		} catch {
			onNotice(t("The book could not be removed. Check that the app is still running."));
		}
	};
	const marks = [
		book.pageCount ? t("page {0} of {1}", [Math.min(book.lastPage ?? 1, book.pageCount), book.pageCount]) : null,
		book.threadCount ? tn(book.threadCount, "question", "questions") : null,
		book.highlightCount ? tn(book.highlightCount, "highlight", "highlights") : null,
		book.entryCount ? (book.dueCount ? t("{0} in the bank, {1} to recall", [book.entryCount, book.dueCount]) : t("{0} in the bank", [book.entryCount])) : null,
		book.noteCount ? tn(book.noteCount, "note", "notes") : null,
		book.openedAt ? t("opened {0}", [timeAgo(book.openedAt)]) : t("not opened yet"),
	].filter(Boolean).join(" · ");
	// Absent from a server older than progress.
	const progress = book.progress as BookSummary["progress"] | undefined;
	return (
		<li data-testid="library-book" className="flex flex-col gap-2 border-b border-border px-5 py-3">
			<div className="flex items-start gap-3">
				<BookOpenIcon aria-hidden="true" className="mt-1 size-4 shrink-0 text-muted-foreground" />
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					{mode === "rename" ? (
						<form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void rename(); }}>
							<Input autoFocus aria-label={t("Book title")} value={title} maxLength={BOOK_TITLE_MAX_CHARS} className="h-8 font-prose"
								onChange={(event) => setTitle(event.target.value)}
								onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setMode("idle"); setTitle(book.title); } }} />
							<Button type="submit" size="sm">{t("Save")}</Button>
							<Button type="button" size="sm" variant="ghost" onClick={() => { setMode("idle"); setTitle(book.title); }}>{t("Cancel")}</Button>
						</form>
					) : book.available ? (
						<Link href={`/library/${book.id}`} data-testid="library-book-link" className="truncate font-prose text-base font-medium hover:underline">{book.title}</Link>
					) : (
						<span className="truncate font-prose text-base font-medium text-muted-foreground">{book.title}</span>
					)}
					<span className="font-ui text-xs text-muted-foreground">{marks}</span>
					{progress && (progress.sectionsTotal > 0 || progress.exercisesTotal > 0) && (
						<div data-testid="library-book-progress" className="flex flex-wrap items-center gap-x-4 gap-y-1 py-0.5 font-ui text-xs text-muted-foreground">
							{progress.read !== undefined && progress.sectionsTotal > 0 && (
								<span className="flex items-center gap-1.5">
									<ProgressBar value={progress.read} label={t("Read")} className="w-20" />
									{t("Read: {0}%", [Math.round(progress.read * 100)])}
								</span>
							)}
							{progress.exercisesTotal > 0 && (
								<span className="flex items-center gap-1.5">
									<ProgressBar value={progress.exercisesDone / progress.exercisesTotal} label={t("Exercises done")} className="w-20" />
									{t("Exercises: {0}/{1}", [progress.exercisesDone, progress.exercisesTotal])}
									{progress.exercisesToReview > 0 && <span className="text-warning">{t("{0} to go over again", [progress.exercisesToReview])}</span>}
								</span>
							)}
						</div>
					)}
					{book.copied
						? <span className="truncate font-ui text-xs text-muted-foreground/70" title={book.sourcePath ?? book.path}>{t("copy kept in the app")}{book.sourcePath ? ` · ${fileName(book.sourcePath)}` : ""}</span>
						: <span className="truncate font-ui text-xs text-muted-foreground/70" title={book.path}>{book.available ? fileName(book.path) : book.path}</span>}
				</div>
				{mode === "idle" && (
					<div className="flex shrink-0 items-center gap-0.5">
						{courses.length > 0 && (
							<select aria-label={t("Course of {0}", [book.title])} title={t("The course this is material for")} data-testid="library-book-course" value={course?.id ?? ""}
								className="mr-1 h-7 max-w-40 rounded-md border border-input bg-background px-1.5 font-ui text-xs text-muted-foreground"
								onChange={(event) => void patch({ courseId: event.target.value || null })}>
								<option value="">{t("No course")}</option>
								{courses.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
							</select>
						)}
						{!book.copied && book.available && (
							<Button type="button" size="icon-sm" variant="ghost" data-testid="library-book-copy" disabled={copying}
								aria-label={t("Keep a copy of {0} in the app", [book.title])} title={t("Keep a copy in the app, so the book survives if the file moves")}
								onClick={() => { setCopying(true); void patch({ copy: true }).finally(() => setCopying(false)); }}><HardDriveDownloadIcon /></Button>
						)}
						<Button type="button" size="icon-sm" variant="ghost" aria-label={t("Rename {0}", [book.title])} title={t("Rename")} onClick={() => setMode("rename")}><PencilIcon /></Button>
						<Button type="button" size="icon-sm" variant="ghost" aria-label={t("Remove {0} from the library", [book.title])} title={t("Remove from the library")} onClick={() => setMode("remove")}><Trash2Icon /></Button>
					</div>
				)}
			</div>
			{!book.available && mode !== "locate" && mode !== "remove" && (
				<div className="flex flex-wrap items-center gap-2 pl-7 font-ui text-xs">
					<span role="status" className="text-warning">{t("The PDF is no longer at this location.")}</span>
					<Button type="button" size="xs" variant="secondary" onClick={() => setMode("locate")}>{t("Locate…")}</Button>
				</div>
			)}
			{mode === "locate" && (
				<div className="flex flex-col gap-2 pl-7">
					<PdfPathPicker action={t("Use this file")} onPaths={(paths) => { const path = paths[0]; if (path) void patch({ path }).then((saved) => { if (saved) setMode("idle"); }); }} />
					<button type="button" className="cursor-pointer self-start font-ui text-xs text-muted-foreground hover:text-foreground" onClick={() => setMode("idle")}>{t("Cancel")}</button>
				</div>
			)}
			{mode === "remove" && (
				<div className="flex flex-wrap items-center gap-2 pl-7 font-ui text-xs">
					<span>{t(book.copied
						? "Remove this book with its {0}, {1}, {2} and {3}? The copy kept in the app is deleted; your original file is not touched."
						: "Remove this book with its {0}, {1}, {2} and {3}? The PDF file itself is not touched.",
					[tn(book.threadCount, "question", "questions"), tn(book.highlightCount, "highlight", "highlights"), tn(book.entryCount, "saved statement", "saved statements"), tn(book.noteCount, "note", "notes")])}</span>
					<Button type="button" size="xs" variant="destructive" data-testid="library-remove-confirm" onClick={() => void remove()}>{t("Remove")}</Button>
					<Button type="button" size="xs" variant="ghost" onClick={() => setMode("idle")}>{t("Keep")}</Button>
				</div>
			)}
		</li>
	);
}

export function LibraryScreen() {
	const router = useRouter();
	const desktop = useDesktopPaths();
	const [books, setBooks] = useState<BookSummary[] | null>(null);
	const [courses, setCourses] = useState<CourseSummary[]>([]);
	const [courseName, setCourseName] = useState("");
	const [creating, setCreating] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const [adding, setAdding] = useState(false);
	const [dragging, setDragging] = useState(false);
	const depth = useRef(0);

	const load = useCallback(async () => {
		try {
			const res = await fetch("/api/books", { cache: "no-store" });
			if (!res.ok) { setNotice(await failureOf(res)); setBooks((current) => current ?? []); return; }
			setBooks(((await res.json()) as { books: BookSummary[] }).books);
			// Courses are a second, optional view: the list of books stands without them.
			const listed = await fetch("/api/courses", { cache: "no-store" }).catch(() => null);
			if (listed?.ok) setCourses(((await listed.json()) as { courses: CourseSummary[] }).courses);
		} catch {
			setNotice(t("The library could not be loaded. Check that the app is still running."));
			setBooks((current) => current ?? []);
		}
	}, []);
	useEffect(() => { void load(); }, [load]);

	const add = async (paths: string[], copy: boolean) => {
		if (adding || paths.length === 0) return;
		setAdding(true);
		setNotice(null);
		const added: string[] = [];
		const problems: string[] = [];
		for (const path of paths) {
			try {
				const res = await fetch("/api/books", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, copy }) });
				if (!res.ok) { problems.push(`${fileName(path)}: ${await failureOf(res)}`); continue; }
				added.push(((await res.json()) as { book: BookSummary }).book.id);
			} catch {
				problems.push(`${fileName(path)}: could not be added. Check that the app is still running.`);
			}
		}
		setAdding(false);
		if (problems.length) setNotice(problems.join(" "));
		// One book added: open it. Several: show them in the list.
		if (paths.length === 1 && added.length === 1) { router.push(`/library/${added[0]}`); return; }
		await load();
	};

	/** A course is a top-level session folder: creating one here creates that folder. */
	const createCourse = async () => {
		const name = courseName.trim();
		if (!name || creating) return;
		setCreating(true);
		try {
			const res = await fetch("/api/graph/sources", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "create-folder", name, parentId: null }) });
			if (!res.ok) { setNotice(await failureOf(res)); return; }
			const { createdFolderId } = await res.json() as { createdFolderId?: string };
			setCourseName("");
			if (createdFolderId) router.push(`/library/course/${createdFolderId}`);
			else await load();
		} catch {
			setNotice(t("The course could not be created. Check that the app is still running."));
		} finally {
			setCreating(false);
		}
	};

	/** In a plain browser a dropped PDF has no path to point at: the file itself is sent, and the app keeps it. */
	const upload = async (files: File[]) => {
		if (adding || files.length === 0) return;
		setAdding(true);
		const added: string[] = [];
		const problems: string[] = [];
		for (const file of files) {
			setNotice(t("Copying {0} into the app…", [file.name]));
			const outcome = await uploadPdf(file, { onProgress: (fraction) => setNotice(t("Copying {0} into the app… {1}%", [file.name, Math.round(fraction * 100)])) });
			if (outcome.ok) added.push(outcome.book.id); else problems.push(`${file.name}: ${outcome.error}`);
		}
		setAdding(false);
		setNotice(problems.length ? problems.join(" ") : null);
		if (files.length === 1 && added.length === 1) { router.push(`/library/${added[0]}`); return; }
		await load();
	};

	const hasFiles = (event: React.DragEvent) => Array.from(event.dataTransfer.types).includes("Files");
	return (
		<div className="flex h-dvh min-w-0 flex-col" data-testid="library"
			// The app's content area turns dropped files into chat attachments; here a dropped PDF is a book.
			onDragEnter={(event) => { if (!hasFiles(event)) return; event.preventDefault(); event.stopPropagation(); depth.current++; setDragging(true); }}
			onDragOver={(event) => { if (!hasFiles(event)) return; event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = "copy"; }}
			onDragLeave={(event) => { if (!hasFiles(event)) return; event.stopPropagation(); depth.current = Math.max(0, depth.current - 1); if (depth.current === 0) setDragging(false); }}
			onDrop={(event) => {
				if (!hasFiles(event)) return;
				event.preventDefault();
				event.stopPropagation();
				depth.current = 0;
				setDragging(false);
				if (!desktop) {
					const files = pdfFilesOf(event.dataTransfer.files);
					if (files.length === 0) { setNotice(t("No PDF files were found in what you dropped.")); return; }
					void upload(files);
					return;
				}
				const paths = pdfPathsOf(Array.from(event.dataTransfer.files));
				if (paths.length === 0) { setNotice(t("No PDF files were found in what you dropped.")); return; }
				// A dropped file follows the standing choice of the picker.
				let copy = true;
				try { copy = window.localStorage.getItem("lh-library-keep-copy") !== "no"; } catch { /* the default stands */ }
				void add(paths, copy);
			}}>
			<TopBar>
				<h1 className="min-w-0 truncate font-title text-3xl tracking-tight">{t("Library")}</h1>
			</TopBar>
			<div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto">
				<div className="flex flex-col gap-2 border-b border-border px-5 py-4">
					<PdfPathPicker multiple copyOption action={t("Add")} busy={adding} onPaths={(paths, copy) => void add(paths, copy)} />
					<p className="font-ui text-xs text-muted-foreground">
						{t("Your PDF stays where it is. By default the app also keeps its own copy, so a book never breaks.")}
						{desktop ? t(" You can also drop PDFs here.") : t(" Browse your folders, drop PDFs here, or paste a file's full path.")}
					</p>
				</div>
				{notice && (
					<div role="status" data-testid="library-notice" className="flex items-start gap-2 border-b border-border bg-card px-5 py-2 font-ui text-xs">
						<span className="min-w-0 flex-1">{notice}</span>
						<button type="button" aria-label={t("Dismiss")} onClick={() => setNotice(null)} className="shrink-0 cursor-pointer rounded-sm p-1 hover:bg-accent"><XIcon className="size-3" aria-hidden="true" /></button>
					</div>
				)}
				<section aria-label={t("Courses")} className="flex flex-col border-b border-border">
					<div className="flex flex-wrap items-center gap-2 px-5 py-3">
						<h2 className="font-ui text-xs uppercase tracking-wider text-muted-foreground">{t("Courses")}</h2>
						<form className="ml-auto flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void createCourse(); }}>
							<Input aria-label={t("New course name")} data-testid="library-course-name" placeholder={t("New course…")} value={courseName} maxLength={120} className="h-8 w-56 font-prose"
								onChange={(event) => setCourseName(event.target.value)} />
							<Button type="submit" size="sm" variant="secondary" data-testid="library-course-create" disabled={!courseName.trim() || creating}>{t("Create")}</Button>
						</form>
					</div>
					{courses.length === 0 ? (
						<p className="px-5 pb-3 font-prose text-sm text-muted-foreground">
							{t("A course gathers a subject's PDFs (the textbook, the lecture slides) and its teaching and practice sessions in one place.")}
						</p>
					) : (
						<ul data-testid="library-courses" className="flex flex-col">
							{courses.map((course) => (
								<li key={course.id} data-testid="library-course" className="flex items-center gap-3 border-t border-border px-5 py-2.5">
									<FolderIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
									<Link href={`/library/course/${course.id}`} className="min-w-0 truncate font-prose text-base font-medium hover:underline">{course.name}</Link>
									<span className="ml-auto shrink-0 font-ui text-xs text-muted-foreground">
										{[tn(course.bookCount, "PDF", "PDFs"), tn(course.sessionCount, "session", "sessions"), course.dueCount ? t("{0} to recall", [course.dueCount]) : null].filter(Boolean).join(" · ")}
									</span>
								</li>
							))}
						</ul>
					)}
				</section>
				{books?.length === 0 && (
					<div className="mx-auto flex max-w-xl flex-col gap-3 px-5 py-10 font-prose text-sm text-muted-foreground">
						<p className="text-base text-foreground">{t("No books yet.")}</p>
						<p>{t("Add a PDF to read it here. While reading, drag a rectangle over a formula, a proof step or a figure to ask about exactly that spot, or to highlight it. Questions and highlights stay pinned to their page.")}</p>
					</div>
				)}
				{books && books.length > 0 && (
					<ul data-testid="library-books" className="flex flex-col">
						{books.map((book) => <BookRow key={book.id} book={book} courses={courses} onChanged={() => void load()} onNotice={setNotice} />)}
					</ul>
				)}
				{dragging && (
					<div className="pointer-events-none absolute inset-2 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-background/85 p-6 text-center backdrop-blur-sm">
						<div className="flex max-w-md flex-col items-center gap-3">
							<FileSymlinkIcon className="size-8 text-primary" aria-hidden="true" />
							<span className="font-ui text-sm">{t("Drop PDFs to add them to the library")}</span>
						</div>
					</div>
				)}
			</div>
		</div>
	);
}

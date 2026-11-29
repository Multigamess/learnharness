"use client";

/**
 * A COURSE (books wave): everything filed under one subject. A course is a
 * top-level session folder, the same one the sidebar shows, so its sessions
 * are simply the sessions in that folder; its material is the PDFs (a
 * textbook, lecture slides, problem sheets) whose record names the folder.
 * Its own page (links and notes) sits at the top: course-info.tsx.
 */
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { FileSymlinkIcon, GraduationCapIcon, MessagesSquareIcon, PencilIcon, XIcon } from "lucide-react";
import { emptyCourseInfo, type BookSummary, type CourseDetail, type CourseSession, type CourseSummary } from "@/src/core";
import { TopBar } from "@/components/top-bar";
import { timeAgo } from "@/components/sidebar";
import { BrailleSpinner } from "@/components/braille-spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BookRow, failureOf, fileName } from "./library-screen";
import { CourseInfoSection } from "./course-info";
import { pdfPathsOf, PdfPathPicker, useDesktopPaths } from "./pick-pdf";
import { pdfFilesOf, uploadPdf } from "./upload";
import { t } from "@/components/i18n";

const SELECT = "h-8 min-w-0 max-w-full rounded-md border border-input bg-background px-2 font-ui text-xs";

/** The source organization's own endpoint: folders and what sits in them. */
async function organize(action: Record<string, unknown>): Promise<string | null> {
	try {
		const res = await fetch("/api/graph/sources", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action) });
		return res.ok ? null : await failureOf(res);
	} catch {
		return t("The change could not be saved. Check that the app is still running.");
	}
}

function SessionRow({ session, onRemove }: { session: CourseSession; onRemove: () => void }) {
	return (
		<li data-testid="course-session" className="flex items-center gap-3 border-b border-border px-5 py-2.5">
			{session.kind === "practice"
				? <GraduationCapIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
				: <MessagesSquareIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<Link href={`/chat/${session.id}`} className="truncate font-prose text-base hover:underline">{session.title}</Link>
				<span className="font-ui text-xs text-muted-foreground">
					{session.kind === "practice" ? t("Practice") : t("Teaching")}{session.createdAt ? t(" · started {0}", [timeAgo(session.createdAt)]) : ""}
				</span>
			</div>
			<Button type="button" size="xs" variant="ghost" title={t("Take this session out of the course. The session itself is kept.")} onClick={onRemove}>{t("Take out")}</Button>
		</li>
	);
}

export function CourseScreen({ courseId }: { courseId: string }) {
	const desktop = useDesktopPaths();
	const [detail, setDetail] = useState<CourseDetail | null>(null);
	const [courses, setCourses] = useState<CourseSummary[]>([]);
	const [library, setLibrary] = useState<BookSummary[]>([]);
	const [missing, setMissing] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const [adding, setAdding] = useState(false);
	const [renaming, setRenaming] = useState<string | null>(null);
	const [dragging, setDragging] = useState(false);
	const depth = useRef(0);

	const load = useCallback(async () => {
		try {
			const [course, all, books] = await Promise.all([
				fetch(`/api/courses/${encodeURIComponent(courseId)}`, { cache: "no-store" }),
				fetch("/api/courses", { cache: "no-store" }),
				fetch("/api/books", { cache: "no-store" }),
			]);
			if (course.status === 404) { setMissing(true); return; }
			if (!course.ok) { setNotice(await failureOf(course)); return; }
			setDetail(await course.json() as CourseDetail);
			if (all.ok) setCourses(((await all.json()) as { courses: CourseSummary[] }).courses);
			if (books.ok) setLibrary(((await books.json()) as { books: BookSummary[] }).books);
		} catch {
			setNotice(t("The course could not be loaded. Check that the app is still running."));
		}
	}, [courseId]);
	useEffect(() => { void load(); }, [load]);

	const change = async (action: Record<string, unknown>) => {
		const problem = await organize(action);
		if (problem) setNotice(problem);
		await load();
	};

	const add = async (paths: string[], copy: boolean) => {
		if (adding || paths.length === 0) return;
		setAdding(true);
		setNotice(null);
		const problems: string[] = [];
		for (const path of paths) {
			try {
				const res = await fetch("/api/books", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, courseId, copy }) });
				if (!res.ok) problems.push(`${fileName(path)}: ${await failureOf(res)}`);
			} catch {
				problems.push(`${fileName(path)}: could not be added. Check that the app is still running.`);
			}
		}
		setAdding(false);
		if (problems.length) setNotice(problems.join(" "));
		await load();
	};

	/** In a plain browser a dropped PDF is sent whole, and the app keeps it as the book's copy. */
	const upload = async (files: File[]) => {
		if (adding || files.length === 0) return;
		setAdding(true);
		const problems: string[] = [];
		for (const dropped of files) {
			setNotice(t("Copying {0} into the app…", [dropped.name]));
			const outcome = await uploadPdf(dropped, { courseId, onProgress: (fraction) => setNotice(t("Copying {0} into the app… {1}%", [dropped.name, Math.round(fraction * 100)])) });
			if (!outcome.ok) problems.push(`${dropped.name}: ${outcome.error}`);
		}
		setAdding(false);
		setNotice(problems.length ? problems.join(" ") : null);
		await load();
	};

	const file = async (bookId: string) => {
		try {
			const res = await fetch(`/api/books/${encodeURIComponent(bookId)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ courseId }) });
			if (!res.ok) setNotice(await failureOf(res));
		} catch {
			setNotice(t("The book could not be filed. Check that the app is still running."));
		}
		await load();
	};

	const rename = async () => {
		const next = renaming?.trim() ?? "";
		setRenaming(null);
		if (!next || next === detail?.course.name) return;
		await change({ action: "rename-folder", id: courseId, name: next });
	};

	const hasFiles = (event: React.DragEvent) => Array.from(event.dataTransfer.types).includes("Files");
	const elsewhere = library.filter((book) => !detail?.books.some((mine) => mine.id === book.id));
	const due = detail?.books.reduce((sum, book) => sum + book.dueCount, 0) ?? 0;
	return (
		<div className="flex h-dvh min-w-0 flex-col" data-testid="course"
			// The app's content area turns dropped files into chat attachments; here a dropped PDF is course material.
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
				let copy = true;
				try { copy = window.localStorage.getItem("lh-library-keep-copy") !== "no"; } catch { /* the default stands */ }
				void add(paths, copy);
			}}>
			<TopBar>
				<Link href="/library" className="shrink-0 font-ui text-xs text-muted-foreground hover:text-foreground">{t("Library")}</Link>
				<span aria-hidden="true" className="shrink-0 px-1 text-muted-foreground">/</span>
				{renaming !== null ? (
					<form className="flex min-w-0 flex-1 items-center gap-2" onSubmit={(event) => { event.preventDefault(); void rename(); }}>
						<Input autoFocus aria-label={t("Course name")} value={renaming} maxLength={120} className="h-8 max-w-md font-prose"
							onChange={(event) => setRenaming(event.target.value)}
							onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setRenaming(null); } }} />
						<Button type="submit" size="sm">{t("Save")}</Button>
						<Button type="button" size="sm" variant="ghost" onClick={() => setRenaming(null)}>{t("Cancel")}</Button>
					</form>
				) : (
					<>
						<h1 className="min-w-0 truncate font-title text-3xl tracking-tight">{detail?.course.name ?? t("Course")}</h1>
						{detail && <Button type="button" size="icon-sm" variant="ghost" aria-label={t("Rename this course")} title={t("Rename")} onClick={() => setRenaming(detail.course.name)}><PencilIcon /></Button>}
					</>
				)}
			</TopBar>
			<div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto">
				{notice && (
					<div role="status" data-testid="course-notice" className="flex items-start gap-2 border-b border-border bg-card px-5 py-2 font-ui text-xs">
						<span className="min-w-0 flex-1">{notice}</span>
						<button type="button" aria-label={t("Dismiss")} onClick={() => setNotice(null)} className="shrink-0 cursor-pointer rounded-sm p-1 hover:bg-accent"><XIcon className="size-3" aria-hidden="true" /></button>
					</div>
				)}
				{missing && (
					<div className="p-6 font-prose text-sm">
						<p role="alert" className="text-destructive">{t("This course no longer exists.")}</p>
						<Link href="/library" className="mt-3 inline-block underline">{t("Back to the library")}</Link>
					</div>
				)}
				{!detail && !missing && !notice && <div className="p-6"><BrailleSpinner label={t("Opening the course")} /></div>}
				{detail && (
					<>
						<CourseInfoSection courseId={courseId} info={detail.info ?? emptyCourseInfo()}
							onSaved={(info) => setDetail((current) => current && { ...current, info })} />
						{due > 0 && (
							<p data-testid="course-due" className="border-b border-border px-5 py-2.5 font-ui text-xs">
								{due === 1
								? t("1 statement is due for recall in this course. Open a book marked below and go to its Bank.")
								: t("{0} statements are due for recall in this course. Open a book marked below and go to its Bank.", [due])}
							</p>
						)}
						<section aria-label={t("Material")} className="flex flex-col">
							<div className="flex flex-col gap-2 border-b border-border px-5 py-4">
								<h2 className="font-ui text-xs uppercase tracking-wider text-muted-foreground">{t("Material · {0}", [detail.books.length])}</h2>
								<PdfPathPicker multiple copyOption action={t("Add")} busy={adding} onPaths={(paths, copy) => void add(paths, copy)} />
								<p className="font-ui text-xs text-muted-foreground">
									{t("The textbook, the lecture slides, problem sheets: any PDF. Several can be added at once.")}
									{t(" You can also drop PDFs here.")}
								</p>
								{elsewhere.length > 0 && (
									<select aria-label={t("File a book from the library under this course")} value="" className={`${SELECT} self-start`}
										onChange={(event) => { if (event.target.value) void file(event.target.value); }}>
										<option value="">{t("Add a book already in the library…")}</option>
										{elsewhere.map((book) => <option key={book.id} value={book.id}>{book.title}</option>)}
									</select>
								)}
							</div>
							{detail.books.length === 0
								? <p className="border-b border-border px-5 py-4 font-prose text-sm text-muted-foreground">{t("No material yet.")}</p>
								: <ul data-testid="course-books" className="flex flex-col">{detail.books.map((book) => <BookRow key={book.id} book={book} courses={courses} onChanged={() => void load()} onNotice={setNotice} />)}</ul>}
						</section>
						<section aria-label={t("Sessions")} className="flex flex-col">
							<div className="flex flex-col gap-2 border-b border-border px-5 py-4">
								<h2 className="font-ui text-xs uppercase tracking-wider text-muted-foreground">{t("Sessions · {0}", [detail.sessions.length])}</h2>
								<div className="flex flex-wrap items-center gap-2">
									{detail.unfiled.length > 0 && (
										<select aria-label={t("File a session under this course")} value="" className={SELECT}
											onChange={(event) => { if (event.target.value) void change({ action: "move", kind: "source", id: event.target.value, parentId: courseId }); }}>
											<option value="">{t("Add an existing session…")}</option>
											{detail.unfiled.map((session) => <option key={session.id} value={session.id}>{session.title}{session.kind === "practice" ? t(" (practice)") : ""}</option>)}
										</select>
									)}
									<Button asChild size="sm" variant="secondary"><Link href="/chat/new">{t("New teaching session")}</Link></Button>
									<Button asChild size="sm" variant="secondary"><Link href="/chat/new?mode=practice">{t("New practice session")}</Link></Button>
								</div>
								<p className="font-ui text-xs text-muted-foreground">
									{t("A course is the folder of the same name in the sidebar. A new session starts outside any course: add it here afterwards, or drag it onto the folder in the sidebar.")}
								</p>
							</div>
							{detail.sessions.length === 0
								? <p className="border-b border-border px-5 py-4 font-prose text-sm text-muted-foreground">{t("No sessions yet.")}</p>
								: <ul data-testid="course-sessions" className="flex flex-col">{detail.sessions.map((session) => <SessionRow key={session.id} session={session} onRemove={() => void change({ action: "move", kind: "source", id: session.id, parentId: null })} />)}</ul>}
						</section>
					</>
				)}
				{dragging && (
					<div className="pointer-events-none absolute inset-2 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-background/85 p-6 text-center backdrop-blur-sm">
						<div className="flex max-w-md flex-col items-center gap-3">
							<FileSymlinkIcon className="size-8 text-primary" aria-hidden="true" />
							<span className="font-ui text-sm">{t("Drop PDFs to add them to this course")}</span>
						</div>
					</div>
				)}
			</div>
		</div>
	);
}

"use client";

/**
 * A course's own page (books wave): the links and notes the learner keeps
 * about it, such as the teacher's site, the course's page or the exam dates.
 * Shown at the top of the course page and edited in place; saved on Save.
 * Never sent to a model. Links open in the system browser on the desktop
 * (the shell hands http, https and mailto to it) and in a new tab otherwise.
 */
import { useState } from "react";
import { ExternalLinkIcon, MailIcon, PencilIcon, PlusIcon, XIcon } from "lucide-react";
import {
	COURSE_LINK_LABEL_MAX_CHARS, COURSE_LINK_URL_MAX_CHARS, COURSE_LINKS_MAX, COURSE_NOTES_MAX_CHARS,
	courseLinkText, normalizeCourseLinkUrl, type CourseInfo, type CourseLink,
} from "@/src/core";
import { MessageResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/components/i18n";
import { failureOf } from "./library-screen";

type Row = { key: number; label: string; url: string };
type Draft = { rows: Row[]; notes: string; next: number };

function draftOf(info: CourseInfo): Draft {
	const links: CourseLink[] = info.links.length ? info.links : [{ label: "", url: "" }];
	return { rows: links.map((link, key) => ({ key, label: link.label, url: link.url })), notes: info.notes, next: links.length };
}

export function CourseInfoSection({ courseId, info, onSaved }: { courseId: string; info: CourseInfo; onSaved: (info: CourseInfo) => void }) {
	const [draft, setDraft] = useState<Draft | null>(null);
	const [saving, setSaving] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);

	const edit = () => { setProblem(null); setDraft(draftOf(info)); };
	const cancel = () => { setProblem(null); setDraft(null); };
	const changeRow = (key: number, change: Partial<Row>) =>
		setDraft((current) => current && { ...current, rows: current.rows.map((row) => row.key === key ? { ...row, ...change } : row) });

	const save = async () => {
		if (!draft || saving) return;
		const links: CourseLink[] = [];
		for (const row of draft.rows) {
			const label = row.label.trim();
			const url = row.url.trim();
			if (!label && !url) continue;
			if (!url) { setProblem(t("Give an address for \"{0}\".", [label])); return; }
			const href = normalizeCourseLinkUrl(url);
			if (!href) { setProblem(t("\"{0}\" is not a web address.", [url])); return; }
			links.push({ label, url: href });
		}
		setSaving(true);
		setProblem(null);
		try {
			const res = await fetch(`/api/courses/${encodeURIComponent(courseId)}`, {
				method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ links, notes: draft.notes }),
			});
			if (!res.ok) { setProblem(await failureOf(res)); return; }
			onSaved(((await res.json()) as { info: CourseInfo }).info);
			setDraft(null);
		} catch {
			setProblem(t("The course's page could not be saved. Check that the app is still running."));
		} finally {
			setSaving(false);
		}
	};

	const empty = info.links.length === 0 && !info.notes.trim();
	return (
		<section aria-label={t("About this course")} data-testid="course-info" className="flex flex-col gap-3 border-b border-border px-5 py-4">
			<div className="flex items-center gap-2">
				<h2 className="font-ui text-xs uppercase tracking-wider text-muted-foreground">{t("About this course")}</h2>
				{!draft && !empty && (
					<Button type="button" size="icon-xs" variant="ghost" data-testid="course-info-edit" aria-label={t("Edit the links and notes")} title={t("Edit")} onClick={edit}>
						<PencilIcon aria-hidden="true" />
					</Button>
				)}
			</div>
			{draft ? (
				<form className="flex flex-col gap-3" data-testid="course-info-form"
					onSubmit={(event) => { event.preventDefault(); void save(); }}
					onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void save(); } }}>
					<div className="flex flex-col gap-2">
						<span className="font-ui text-xs text-muted-foreground">{t("Links")}</span>
						{draft.rows.map((row, index) => (
							<div key={row.key} data-testid="course-info-link-row" className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
								<Input aria-label={t("Link name")} placeholder={t("Name, for example: Teacher's site")} value={row.label} maxLength={COURSE_LINK_LABEL_MAX_CHARS}
									autoFocus={index === 0} className="h-8 font-ui text-xs sm:w-60"
									onChange={(event) => changeRow(row.key, { label: event.target.value })} />
								<Input aria-label={t("Address")} placeholder="https://…" value={row.url} maxLength={COURSE_LINK_URL_MAX_CHARS} inputMode="url"
									className="h-8 min-w-0 flex-1 font-ui text-xs"
									onChange={(event) => changeRow(row.key, { url: event.target.value })} />
								<Button type="button" size="icon-sm" variant="ghost" aria-label={t("Remove this link")} title={t("Remove")}
									onClick={() => setDraft((current) => current && { ...current, rows: current.rows.filter((entry) => entry.key !== row.key) })}>
									<XIcon aria-hidden="true" />
								</Button>
							</div>
						))}
						<Button type="button" size="xs" variant="ghost" className="self-start" disabled={draft.rows.length >= COURSE_LINKS_MAX}
							onClick={() => setDraft((current) => current && { ...current, rows: [...current.rows, { key: current.next, label: "", url: "" }], next: current.next + 1 })}>
							<PlusIcon aria-hidden="true" />{t("Add a link")}
						</Button>
					</div>
					<label className="flex flex-col gap-2">
						<span className="font-ui text-xs text-muted-foreground">{t("Notes")}</span>
						<Textarea data-testid="course-info-notes" value={draft.notes} maxLength={COURSE_NOTES_MAX_CHARS}
							placeholder={t("The teacher, the exam dates, what to read first. Markdown and $LaTeX$ work.")}
							className="min-h-32 resize-y font-prose text-sm"
							onChange={(event) => setDraft((current) => current && { ...current, notes: event.target.value })} />
					</label>
					{problem && <p role="alert" className="font-ui text-xs text-destructive">{problem}</p>}
					<div className="flex items-center gap-2">
						<Button type="submit" size="sm" disabled={saving}>{t("Save")}</Button>
						<Button type="button" size="sm" variant="ghost" disabled={saving} onClick={cancel}>{t("Cancel")}</Button>
					</div>
				</form>
			) : empty ? (
				<div className="flex flex-wrap items-center gap-3">
					<p className="font-ui text-xs text-muted-foreground">{t("Keep what you need at hand: the teacher's site, the course's page, the exam dates.")}</p>
					<Button type="button" size="sm" variant="secondary" data-testid="course-info-add" onClick={edit}>
						<PlusIcon aria-hidden="true" />{t("Add links and notes")}
					</Button>
				</div>
			) : (
				<>
					{info.links.length > 0 && (
						<ul data-testid="course-info-links" className="flex flex-wrap gap-2">
							{info.links.map((link, index) => (
								<li key={`${index}-${link.url}`} className="min-w-0 max-w-full">
									<a href={link.url} target="_blank" rel="noopener noreferrer" title={link.url}
										className="flex min-w-0 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 font-ui text-xs transition-colors hover:bg-accent">
										{link.url.startsWith("mailto:")
											? <MailIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
											: <ExternalLinkIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />}
										<span className="truncate">{courseLinkText(link)}</span>
									</a>
								</li>
							))}
						</ul>
					)}
					{info.notes.trim() && (
						<div data-testid="course-info-text" className="font-prose text-sm" title={t("Double-click to edit")} onDoubleClick={edit}>
							<MessageResponse>{info.notes}</MessageResponse>
						</div>
					)}
				</>
			)}
		</section>
	);
}

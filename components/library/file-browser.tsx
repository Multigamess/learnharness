"use client";

/**
 * Browse the computer for PDFs (books wave). A web page cannot learn the
 * path of a file picked with the browser's own dialog, and a book is a
 * path, so this dialog walks the folders through the local server instead:
 * starting places on the left, the current folder's subfolders and PDFs on
 * the right. Nothing is uploaded; only the chosen paths come back.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpIcon, FileTextIcon, FolderIcon, HardDriveIcon, XIcon } from "lucide-react";
import type { BookBrowseListing } from "@/src/core";
import { HostDialog } from "@/components/host-dialog";
import { BrailleSpinner } from "@/components/braille-spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { currentLocale, t, tn } from "@/components/i18n";

const LAST_FOLDER_KEY = "lh-library-browse-folder";

function remembered(): string | null {
	try { return window.localStorage.getItem(LAST_FOLDER_KEY); } catch { return null; }
}

function megabytes(size: number): string {
	return size >= 1024 * 1024 ? t("{0} MB", [(size / 1024 / 1024).toFixed(1)]) : t("{0} KB", [Math.max(1, Math.round(size / 1024))]);
}

export function PdfFileBrowser({ multiple, action, onPick, onClose }: {
	multiple: boolean;
	/** The confirm button's label ("Add", "Use this file"). */
	action: string;
	onPick: (paths: string[]) => void;
	onClose: () => void;
}) {
	const [listing, setListing] = useState<BookBrowseListing | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [address, setAddress] = useState("");
	const [filter, setFilter] = useState("");
	const [selected, setSelected] = useState<string[]>([]);
	const request = useRef(0);
	const filterField = useRef<HTMLInputElement>(null);

	/** Show a folder. `quiet`: a remembered folder that is gone falls back to the starting places without a message. */
	const go = useCallback(async (dir: string | null, quiet = false) => {
		const ticket = ++request.current;
		setLoading(true);
		setError(null);
		try {
			const res = await fetch(`/api/books/browse${dir ? `?path=${encodeURIComponent(dir)}` : ""}`, { cache: "no-store" });
			if (ticket !== request.current) return;
			if (!res.ok) {
				const message = ((await res.json().catch(() => ({}))) as { error?: string }).error;
				if (quiet) { void go(null); return; }
				setError(message ? t(message) : t("The request failed ({0}).", [res.status]));
				return;
			}
			const next = await res.json() as BookBrowseListing;
			setListing(next);
			setAddress(next.path ?? "");
			setFilter("");
			setSelected([]);
			if (next.path) { try { window.localStorage.setItem(LAST_FOLDER_KEY, next.path); } catch { /* not remembered, nothing lost */ } }
		} catch {
			if (ticket === request.current) setError(t("The folder could not be read. Check that the app is still running."));
		} finally {
			if (ticket === request.current) setLoading(false);
		}
	}, []);
	useEffect(() => { void go(remembered(), true); }, [go]);

	const needle = filter.trim().toLowerCase();
	const matches = (name: string) => !needle || name.toLowerCase().includes(needle);
	const folders = listing?.folders.filter((folder) => matches(folder.name)) ?? [];
	const files = listing?.files.filter((file) => matches(file.name)) ?? [];
	const toggle = (file: string) => setSelected((current) => multiple
		? current.includes(file) ? current.filter((entry) => entry !== file) : [...current, file]
		: current.includes(file) ? [] : [file]);
	const confirm = (paths: string[]) => { if (paths.length) { onPick(paths); onClose(); } };

	return (
		<HostDialog open onClose={() => { onClose(); return "closed"; }} aria-label={multiple ? t("Choose PDFs") : t("Choose a PDF")}
			initialFocusRef={filterField}
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80", "data-testid": "pdf-browser-backdrop" }}
			frame={<div data-testid="pdf-browser" className="flex h-[min(36rem,88dvh)] w-[min(52rem,94vw)] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl" />}>
			<div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3">
				<h2 className="min-w-0 flex-1 truncate font-title text-2xl tracking-tight">{multiple ? t("Choose PDFs") : t("Choose a PDF")}</h2>
				<Button type="button" size="icon-sm" variant="ghost" aria-label={t("Close")} title={t("Close")} onClick={onClose}><XIcon aria-hidden="true" /></Button>
			</div>
			<form className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2" onSubmit={(event) => { event.preventDefault(); void go(address.trim() || null); }}>
				<Button type="button" size="icon-sm" variant="ghost" aria-label={t("Parent folder")} title={t("Parent folder")} disabled={!listing?.path} data-testid="pdf-browser-up"
					onClick={() => void go(listing?.parent ?? null)}><ArrowUpIcon aria-hidden="true" /></Button>
				<Input aria-label={t("Folder path")} data-testid="pdf-browser-address" value={address} placeholder={t("Type or paste a folder's path, then press Enter")} spellCheck={false} autoComplete="off"
					className="h-8 min-w-0 flex-1 font-ui text-xs md:text-xs" onChange={(event) => setAddress(event.target.value)} />
				<Input ref={filterField} aria-label={t("Filter this folder")} data-testid="pdf-browser-filter" value={filter} placeholder={t("Filter…")} spellCheck={false} autoComplete="off"
					className="h-8 w-40 font-ui text-xs md:text-xs" onChange={(event) => setFilter(event.target.value)}
					// Enter here filters nothing more: it must not send the address form.
					onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} />
			</form>
			<div className="flex min-h-0 flex-1">
				<nav aria-label={t("Places")} className="flex w-44 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border p-2">
					{listing?.places.map((place) => (
						<button key={place.path} type="button" data-testid="pdf-browser-place" title={place.path} onClick={() => void go(place.path)}
							className={`flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left font-ui text-xs transition-colors hover:bg-accent ${listing.path === place.path ? "bg-accent text-foreground" : "text-muted-foreground"}`}>
							{/^[A-Z]:$|^\/$/.test(place.name) ? <HardDriveIcon className="size-3.5 shrink-0" aria-hidden="true" /> : <FolderIcon className="size-3.5 shrink-0" aria-hidden="true" />}
							{/* Place names are data from the server: "Home" here is the home folder, not the app's home screen. */}
							<span className="truncate">{t(place.name + "##place")}</span>
						</button>
					))}
				</nav>
				<div data-testid="pdf-browser-list" className="flex min-w-0 flex-1 flex-col overflow-y-auto">
					{loading && <div className="p-4"><BrailleSpinner label={t("Reading the folder")} /></div>}
					{error && <p role="alert" className="p-4 font-prose text-sm text-destructive">{error}</p>}
					{!loading && !error && listing && listing.path === null && (
						<p className="p-4 font-prose text-sm text-muted-foreground">{t("Pick a place on the left to start, or type a folder's path above.")}</p>
					)}
					{!loading && !error && listing?.path && folders.length === 0 && files.length === 0 && (
						<p className="p-4 font-prose text-sm text-muted-foreground">{needle ? t("Nothing here matches the filter.") : t("No folder and no PDF here.")}</p>
					)}
					{!loading && !error && folders.map((folder) => (
						<button key={folder.path} type="button" data-testid="pdf-browser-folder" onClick={() => void go(folder.path)}
							className="flex shrink-0 cursor-pointer items-center gap-2.5 border-b border-border/60 px-4 py-2 text-left transition-colors hover:bg-accent/50">
							<FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
							<span className="min-w-0 truncate font-prose text-sm">{folder.name}</span>
						</button>
					))}
					{!loading && !error && files.map((file) => {
						const picked = selected.includes(file.path);
						return (
							<button key={file.path} type="button" role="option" aria-selected={picked} data-testid="pdf-browser-file"
								onClick={() => toggle(file.path)} onDoubleClick={() => confirm([file.path])}
								className={`flex shrink-0 cursor-pointer items-center gap-2.5 border-b border-border/60 px-4 py-2 text-left transition-colors ${picked ? "bg-primary/15" : "hover:bg-accent/50"}`}>
								<span aria-hidden="true" className={`flex size-4 shrink-0 items-center justify-center rounded-sm border ${picked ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}>{picked ? "✓" : ""}</span>
								<FileTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
								<span className="flex min-w-0 flex-1 flex-col">
									<span className="truncate font-prose text-sm">{file.name}</span>
									<span className="font-ui text-xs text-muted-foreground">
										{megabytes(file.size)} · {new Date(file.modified).toLocaleDateString(currentLocale(), { day: "numeric", month: "short", year: "numeric" })}
										{file.inLibrary ? ` · ${t("already in the library")}` : ""}
									</span>
								</span>
							</button>
						);
					})}
					{!loading && !error && listing?.truncated && <p className="p-4 font-ui text-xs text-muted-foreground">{t("This folder holds more than is shown. Use the filter, or go into a subfolder.")}</p>}
				</div>
			</div>
			<div className="flex shrink-0 items-center gap-2 border-t border-border px-4 py-3">
				<span className="min-w-0 flex-1 truncate font-ui text-xs text-muted-foreground">
					{selected.length ? tn(selected.length, "PDF selected", "PDFs selected") : multiple ? t("Click PDFs to select them; double-click one to add it at once.") : t("Click a PDF to select it; double-click to use it at once.")}
				</span>
				<Button type="button" size="sm" variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
				<Button type="button" size="sm" data-testid="pdf-browser-confirm" disabled={selected.length === 0} onClick={() => confirm(selected)}>{action}</Button>
			</div>
		</HostDialog>
	);
}

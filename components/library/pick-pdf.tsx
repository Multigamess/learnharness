"use client";

/**
 * Point the library at a PDF on disk (books wave). The file is never
 * uploaded or copied: only its path travels. The desktop app resolves a
 * picked file to its path through the preload bridge; a plain browser
 * cannot, so there the folders are browsed through the local server
 * (file-browser.tsx), or the full path is pasted.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { FolderOpenIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/components/i18n";
import { PdfFileBrowser } from "./file-browser";

const noSubscribe = () => () => {};
/** The bridge is fixed for the window's life; the server render is the browser case. */
export function useDesktopPaths(): boolean {
	return useSyncExternalStore(noSubscribe, () => Boolean(window.lh?.getPathForFile), () => false);
}

/** Dropped or picked files → the local paths of the PDFs among them. */
export function pdfPathsOf(files: Iterable<File>): string[] {
	const resolve = window.lh?.getPathForFile;
	if (!resolve) return [];
	const paths: string[] = [];
	for (const file of files) {
		try {
			const path = resolve(file);
			if (path && /\.pdf$/i.test(path)) paths.push(path);
		} catch { /* a file without a local path is skipped, never guessed */ }
	}
	return paths;
}

const COPY_KEY = "lh-library-keep-copy";

/** The learner's standing choice: keep a copy of added PDFs in the app (the default), or only point at them. */
function useKeepCopy(): [boolean, (keep: boolean) => void] {
	const [keep, setKeep] = useState(true);
	useEffect(() => { try { if (window.localStorage.getItem(COPY_KEY) === "no") setKeep(false); } catch { /* the default stands */ } }, []);
	return [keep, (next) => { setKeep(next); try { window.localStorage.setItem(COPY_KEY, next ? "yes" : "no"); } catch { /* not remembered */ } }];
}

export function PdfPathPicker({ multiple = false, action, busy = false, copyOption = false, onPaths }: {
	multiple?: boolean;
	/** The submit button's label for a pasted path ("Add", "Use this file"). */
	action: string;
	busy?: boolean;
	/** Offer the choice between keeping a copy in the app and pointing at the file (adding a book). */
	copyOption?: boolean;
	/** `copy`: the learner wants the app to keep its own copy. */
	onPaths: (paths: string[], copy: boolean) => void;
}) {
	const [keepCopy, setKeepCopy] = useKeepCopy();
	const desktop = useDesktopPaths();
	const picker = useRef<HTMLInputElement>(null);
	const [path, setPath] = useState("");
	const [browsing, setBrowsing] = useState(false);
	const submit = () => {
		const value = path.trim();
		if (!value || busy) return;
		onPaths([value], keepCopy);
		setPath("");
	};
	return (
		<div className="flex flex-wrap items-center gap-2">
			{desktop && (
				<>
					<input ref={picker} type="file" accept=".pdf,application/pdf" multiple={multiple} hidden data-testid="pick-pdf-input"
						onChange={(event) => {
							const paths = pdfPathsOf(Array.from(event.currentTarget.files ?? []));
							event.currentTarget.value = ""; // allow re-picking the same file
							if (paths.length) onPaths(paths, keepCopy);
						}} />
					<Button type="button" size="sm" disabled={busy} onClick={() => picker.current?.click()}>
						<FolderOpenIcon aria-hidden="true" />
						{multiple ? t("Choose PDFs…") : t("Choose PDF…")}
					</Button>
					<span className="font-ui text-xs text-muted-foreground">{t("or")}</span>
				</>
			)}
			{!desktop && (
				<>
					<Button type="button" size="sm" disabled={busy} data-testid="pick-pdf-browse" onClick={() => setBrowsing(true)}>
						<FolderOpenIcon aria-hidden="true" />
						{t("Browse…")}
					</Button>
					<span className="font-ui text-xs text-muted-foreground">{t("or")}</span>
					{browsing && <PdfFileBrowser multiple={multiple} action={action} onPick={(paths) => onPaths(paths, keepCopy)} onClose={() => setBrowsing(false)} />}
				</>
			)}
			<form className="flex min-w-64 flex-1 items-center gap-2" onSubmit={(event) => { event.preventDefault(); submit(); }}>
				<Input aria-label={t("Full path of a PDF")} data-testid="pick-pdf-path" value={path} placeholder={t("Paste a PDF's full path")} spellCheck={false} autoComplete="off"
					className="h-8 font-ui text-xs md:text-xs" onChange={(event) => setPath(event.target.value)} />
				<Button type="submit" size="sm" variant="secondary" data-testid="pick-pdf-submit" disabled={busy || !path.trim()}>{action}</Button>
			</form>
			{copyOption && (
				<label className="flex w-full cursor-pointer items-center gap-2 font-ui text-xs text-muted-foreground">
					<input type="checkbox" data-testid="pick-pdf-copy" checked={keepCopy} onChange={(event) => setKeepCopy(event.target.checked)} className="size-3.5 cursor-pointer accent-primary" />
					<span>{t("Keep a copy in the app")}</span>
					<span className="text-muted-foreground/70">{keepCopy ? t("The book keeps working if the original file moves or is deleted.") : t("The book only points at the file: it stops opening if the file moves.")}</span>
				</label>
			)}
		</div>
	);
}

"use client";

/**
 * Point the library at a PDF on disk (books wave). The file is never
 * uploaded or copied: only its path travels. The desktop app resolves a
 * picked file to its path through the preload bridge; a plain browser
 * cannot, so there the full path is pasted instead.
 */
import { useRef, useState, useSyncExternalStore } from "react";
import { FolderOpenIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/components/i18n";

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

export function PdfPathPicker({ multiple = false, action, busy = false, onPaths }: {
	multiple?: boolean;
	/** The submit button's label for a pasted path ("Add", "Use this file"). */
	action: string;
	busy?: boolean;
	onPaths: (paths: string[]) => void;
}) {
	const desktop = useDesktopPaths();
	const picker = useRef<HTMLInputElement>(null);
	const [path, setPath] = useState("");
	const submit = () => {
		const value = path.trim();
		if (!value || busy) return;
		onPaths([value]);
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
							if (paths.length) onPaths(paths);
						}} />
					<Button type="button" size="sm" disabled={busy} onClick={() => picker.current?.click()}>
						<FolderOpenIcon aria-hidden="true" />
						{multiple ? t("Choose PDFs…") : t("Choose PDF…")}
					</Button>
					<span className="font-ui text-xs text-muted-foreground">{t("or")}</span>
				</>
			)}
			<form className="flex min-w-64 flex-1 items-center gap-2" onSubmit={(event) => { event.preventDefault(); submit(); }}>
				<Input aria-label={t("Full path of a PDF")} data-testid="pick-pdf-path" value={path} placeholder={t("Paste a PDF's full path")} spellCheck={false} autoComplete="off"
					className="h-8 font-ui text-xs md:text-xs" onChange={(event) => setPath(event.target.value)} />
				<Button type="submit" size="sm" variant="secondary" data-testid="pick-pdf-submit" disabled={busy || !path.trim()}>{action}</Button>
			</form>
		</div>
	);
}

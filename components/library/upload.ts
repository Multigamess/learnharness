/**
 * Hand a PDF to the app from a plain browser (books wave). The page cannot
 * tell the server where the file is, but it can send the file: in pieces,
 * so a large book never meets a request size limit. The app keeps what it
 * receives as the new book's own copy.
 */
import { BOOK_UPLOAD_CHUNK_BYTES, type BookSummary } from "@/src/core";
import { t } from "@/components/i18n";

export type UploadOutcome = { ok: true; book: BookSummary; existing: boolean } | { ok: false; error: string };

/** The PDFs among dropped or picked files. */
export function pdfFilesOf(files: Iterable<File>): File[] {
	return Array.from(files).filter((file) => /\.pdf$/i.test(file.name) || file.type === "application/pdf");
}

export async function uploadPdf(file: File, options: { courseId?: string; onProgress?: (fraction: number) => void } = {}): Promise<UploadOutcome> {
	if (file.size === 0) return { ok: false, error: t("That file is empty.") };
	const id = crypto.randomUUID().replace(/-/g, "");
	const query = (offset: number) => {
		const params = new URLSearchParams({ id, name: file.name, offset: String(offset), total: String(file.size) });
		if (options.courseId) params.set("courseId", options.courseId);
		return params.toString();
	};
	try {
		for (let offset = 0; offset < file.size; offset += BOOK_UPLOAD_CHUNK_BYTES) {
			const res = await fetch(`/api/books/upload?${query(offset)}`, {
				method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file.slice(offset, offset + BOOK_UPLOAD_CHUNK_BYTES),
			});
			const body = await res.json().catch(() => ({})) as { error?: string; book?: BookSummary; existing?: boolean };
			if (!res.ok) return { ok: false, error: body.error ? t(body.error) : t("The request failed ({0}).", [res.status]) };
			options.onProgress?.(Math.min(1, (offset + BOOK_UPLOAD_CHUNK_BYTES) / file.size));
			if (body.book) return { ok: true, book: body.book, existing: body.existing === true };
		}
	} catch {
		return { ok: false, error: t("The file could not be sent. Check that the app is still running.") };
	}
	return { ok: false, error: t("The file could not be sent. Check that the app is still running.") };
}

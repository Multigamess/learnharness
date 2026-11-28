/**
 * BookStore — the fs adapter for the library (books wave).
 *
 *   <data>/books/<bookId>/book.json            the record, threads included
 *   <data>/books/<bookId>/images/<sha256>.png  regions and pages asked about
 *   <data>/books/<bookId>/text.json            extracted page text (rebuildable)
 *   <data>/books/<bookId>/book.pdf             the app's own copy of the PDF, when it keeps one
 *   <data>/books/.uploads/<uploadId>.part      a PDF arriving from the browser, piece by piece
 *
 * Implements core/ports.ts BookStore. A book that keeps its own copy is read
 * with the copy's CURRENT location as its path, so moving the data folder
 * moves the library with it. Idioms follow the chat store: sync fs, id-guarded
 * names, tab-indented JSON, atomic replacement, a version stamp on every
 * write and an honest refusal to read a record stamped newer than this build.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "../../config.ts";
import type { BookStore } from "../core/ports.ts";
import { CURRENT_BOOK_VERSION, isBookId, isBookImageId, type BookRecord, type BookTextCache } from "../core/books.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

type ImageMime = "image/png" | "image/jpeg";
const EXTENSIONS: Record<ImageMime, string> = { "image/png": "png", "image/jpeg": "jpg" };

function booksRoot(): string {
	return path.join(/* turbopackIgnore: true */ PATHS.data, "books");
}

function bookDir(id: string): string {
	if (!isBookId(id)) throw new Error(`Invalid book id: ${id}`);
	return path.join(/* turbopackIgnore: true */ booksRoot(), id);
}

function recordFile(id: string): string {
	return path.join(/* turbopackIgnore: true */ bookDir(id), "book.json");
}

function pdfPath(id: string): string {
	return path.join(/* turbopackIgnore: true */ bookDir(id), "book.pdf");
}

function uploadPath(uploadId: string): string {
	if (!/^[a-z0-9]{8,40}$/.test(uploadId)) throw new Error(`Invalid upload id: ${uploadId}`);
	return path.join(/* turbopackIgnore: true */ booksRoot(), ".uploads", `${uploadId}.part`);
}

function imagesDir(id: string): string {
	return path.join(/* turbopackIgnore: true */ bookDir(id), "images");
}

function getBook(id: string): BookRecord | null {
	if (!isBookId(id)) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ recordFile(id), "utf-8"));
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object") return null;
	const record = parsed as Partial<BookRecord>;
	if (typeof record.version === "number" && record.version > CURRENT_BOOK_VERSION) {
		console.error(`[book ${id}] record stamped with schema version ${record.version} > ${CURRENT_BOOK_VERSION} — this app build is older; refusing to read it`);
		return null;
	}
	if (record.id !== id || typeof record.path !== "string" || typeof record.title !== "string") return null;
	return {
		...(record as BookRecord),
		// A copy lives beside the record, wherever the data folder is today.
		...(record.copied === true ? { path: pdfPath(id) } : {}),
		threads: Array.isArray(record.threads) ? record.threads : [],
	};
}

function saveBook(record: BookRecord): void {
	fs.mkdirSync(bookDir(record.id), { recursive: true });
	writeFileAtomicSync(recordFile(record.id), JSON.stringify({ ...record, version: CURRENT_BOOK_VERSION }, null, "\t"), { allowInPlaceFallback: true });
}

export const bookStore: BookStore = {
	listBooks(): BookRecord[] {
		let names: string[];
		try {
			names = fs.readdirSync(/* turbopackIgnore: true */ booksRoot());
		} catch {
			return []; // no directory yet = an empty library
		}
		return names.map((name) => getBook(name)).filter((record): record is BookRecord => record !== null);
	},

	getBook,
	saveBook,

	updateBook(id, update): BookRecord | null {
		const current = getBook(id);
		if (!current) return null;
		const next = update(current);
		saveBook(next);
		return next;
	},

	deleteBook(id: string): void {
		if (!isBookId(id)) return;
		fs.rmSync(/* turbopackIgnore: true */ bookDir(id), { recursive: true, force: true });
	},

	pdfPath,
	uploadPath,

	importPdf(id: string, sourcePath: string): void {
		fs.mkdirSync(bookDir(id), { recursive: true });
		// Copied aside, then swapped in: a failed copy never leaves half a book.
		const tmp = `${pdfPath(id)}.tmp-${crypto.randomUUID()}`;
		try {
			fs.copyFileSync(sourcePath, tmp);
			fs.renameSync(tmp, pdfPath(id));
		} catch (err) {
			fs.rmSync(tmp, { force: true });
			throw err;
		}
	},

	appendUpload(uploadId: string, offset: number, bytes: Uint8Array): number {
		const file = uploadPath(uploadId);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		if (offset === 0) fs.rmSync(file, { force: true });
		let size = 0;
		try { size = fs.statSync(file).size; } catch { /* the first piece */ }
		if (size !== offset) throw new Error(`upload out of step: have ${size}, got a piece for ${offset}`);
		fs.appendFileSync(file, bytes);
		return size + bytes.length;
	},

	adoptUpload(uploadId: string, id: string): void {
		fs.mkdirSync(bookDir(id), { recursive: true });
		fs.renameSync(uploadPath(uploadId), pdfPath(id));
	},

	discardUpload(uploadId: string): void {
		try { fs.rmSync(uploadPath(uploadId), { force: true }); } catch { /* an invalid id names no file */ }
	},

	saveImage(id, bytes, mimeType): string {
		const imageId = createHash("sha256").update(bytes).digest("hex");
		const dir = imagesDir(id);
		fs.mkdirSync(dir, { recursive: true });
		const file = path.join(/* turbopackIgnore: true */ dir, `${imageId}.${EXTENSIONS[mimeType]}`);
		// Content-addressed: an existing file already holds exactly these bytes.
		if (!fs.existsSync(file)) {
			const tmp = `${file}.tmp-${crypto.randomUUID()}`;
			fs.writeFileSync(tmp, bytes);
			fs.renameSync(tmp, file);
		}
		return imageId;
	},

	readImage(id, imageId) {
		if (!isBookId(id) || !isBookImageId(imageId)) return null;
		for (const mimeType of Object.keys(EXTENSIONS) as ImageMime[]) {
			try {
				const bytes = fs.readFileSync(/* turbopackIgnore: true */ path.join(imagesDir(id), `${imageId}.${EXTENSIONS[mimeType]}`));
				return { bytes: new Uint8Array(bytes), mimeType };
			} catch { /* try the other extension */ }
		}
		return null;
	},

	readTextCache(id): BookTextCache | null {
		if (!isBookId(id)) return null;
		try {
			const parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ path.join(bookDir(id), "text.json"), "utf-8")) as Partial<BookTextCache>;
			return typeof parsed.key === "string" && Array.isArray(parsed.pages) && parsed.pages.every((page) => typeof page === "string")
				? { key: parsed.key, pages: parsed.pages }
				: null;
		} catch {
			return null;
		}
	},

	writeTextCache(id, cache): void {
		fs.mkdirSync(bookDir(id), { recursive: true });
		writeFileAtomicSync(path.join(/* turbopackIgnore: true */ bookDir(id), "text.json"), JSON.stringify(cache), { allowInPlaceFallback: true });
	},

	pruneImages(id, keep): void {
		if (!isBookId(id)) return;
		let names: string[];
		try {
			names = fs.readdirSync(/* turbopackIgnore: true */ imagesDir(id));
		} catch {
			return;
		}
		for (const name of names) {
			const imageId = name.split(".")[0] ?? "";
			if (isBookImageId(imageId) && keep.has(imageId)) continue;
			try {
				fs.unlinkSync(/* turbopackIgnore: true */ path.join(imagesDir(id), name));
			} catch { /* a leftover image is harmless; the record no longer names it */ }
		}
	},
};

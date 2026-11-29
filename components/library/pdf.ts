"use client";

/**
 * The reader's pdf.js seam (books wave): one lazy loader, plus the captures
 * a question needs — the selected region and its page as images, and the
 * text around them.
 *
 * pdf.js loads in the browser only (dynamic import, never during server
 * render). Its worker and data files come from the app's own `/pdfjs/`
 * route, which serves them out of the installed package.
 */
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { exerciseHeading, exerciseLabelKey, flattenOutline, type BookExercise, type BookImageInput, type BookRegion } from "@/src/core";

export type { PDFDocumentProxy, PDFPageProxy };
type PdfJs = typeof import("pdfjs-dist");

let loading: Promise<PdfJs> | undefined;

/** Load pdf.js once per window and point it at the app-served worker. */
export function loadPdfjs(): Promise<PdfJs> {
	loading ??= import("pdfjs-dist").then((pdfjs) => {
		pdfjs.GlobalWorkerOptions.workerSrc = new URL("/pdfjs/build/pdf.worker.min.mjs", window.location.origin).href;
		return pdfjs;
	});
	return loading;
}

/** Bytes per range request; pdf.js merges adjacent missing chunks into one request. */
const RANGE_CHUNK_BYTES = 1024 * 1024;

/** The server did not answer a range request with the bytes asked for. */
export class BookFileError extends Error {
	readonly status: number;
	constructor(status: number) {
		super(`The PDF could not be read (${status}).`);
		this.name = "BookFileError";
		this.status = status;
	}
}

/** Bytes [begin, end) of the file, plus its total size as the server reports it. */
async function fetchRange(url: string, begin: number, end: number, signal?: AbortSignal): Promise<{ bytes: Uint8Array; total: number }> {
	const response = await fetch(url, { headers: { Range: `bytes=${begin}-${end - 1}` }, cache: "no-store", signal });
	const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") ?? "");
	if (response.status !== 206 || !range || Number(range[1]) !== begin) throw new BookFileError(response.status);
	return { bytes: new Uint8Array(await response.arrayBuffer()), total: Number(range[3]) };
}

/**
 * Open a book's PDF from the app server. Bytes arrive in ranges on demand,
 * so a several-hundred-megabyte scan is not pulled into memory up front.
 *
 * pdf.js would do this by itself from a URL, but only when the response
 * carries Content-Length — and Next removes that header from every route
 * response. So the reader drives the ranges through pdf.js's transport
 * seam and learns the file's size from the first chunk's Content-Range.
 *
 * `onReadError` reports a range that could not be read after the document
 * opened (the file was moved or the server stopped); the open itself rejects.
 */
export async function openBookPdf(bookId: string, onReadError: (error: unknown) => void): Promise<{ doc: PDFDocumentProxy; destroy: () => Promise<void> }> {
	const pdfjs = await loadPdfjs();
	const asset = (directory: string) => new URL(`/pdfjs/${directory}/`, window.location.origin).href;
	const url = new URL(`/api/books/${encodeURIComponent(bookId)}/file`, window.location.origin).href;
	const first = await fetchRange(url, 0, RANGE_CHUNK_BYTES);
	const aborter = new AbortController();

	class BookRangeTransport extends pdfjs.PDFDataRangeTransport {
		override requestDataRange(begin: number, end: number): void {
			void (async () => {
				for (let attempt = 0; ; attempt++) {
					try {
						const { bytes } = await fetchRange(url, begin, end, aborter.signal);
						if (aborter.signal.aborted) return;
						// pdf.js asserts that the range is still wanted; one it has since dropped is not an error.
						try { this.onDataRange(begin, bytes); } catch { /* no longer wanted */ }
						return;
					} catch (error) {
						if (aborter.signal.aborted) return;
						if (attempt >= 1) { onReadError(error); return; }
						await new Promise((resolve) => setTimeout(resolve, 400));
					}
				}
			})();
		}

		override abort(): void {
			aborter.abort();
		}
	}

	// The first chunk doubles as the document's opening bytes; nothing else is streamed.
	const task = pdfjs.getDocument({
		range: new BookRangeTransport(first.total, first.bytes, true),
		rangeChunkSize: RANGE_CHUNK_BYTES,
		disableAutoFetch: true,
		disableStream: true,
		cMapUrl: asset("cmaps"),
		cMapPacked: true,
		standardFontDataUrl: asset("standard_fonts"),
		wasmUrl: asset("wasm"),
		iccUrl: asset("iccs"),
	});
	try {
		const doc = await task.promise;
		return { doc, destroy: async () => { aborter.abort(); await task.destroy(); } };
	} catch (error) {
		aborter.abort();
		void task.destroy().catch(() => {});
		throw error;
	}
}

export interface PageSize {
	width: number;
	height: number;
}

/** A page's displayed size in PDF points (rotation applied). */
export function pageSize(page: PDFPageProxy): PageSize {
	const viewport = page.getViewport({ scale: 1 });
	return { width: viewport.width, height: viewport.height };
}

/** Keep canvases under a size every browser allocates reliably. */
const MAX_CANVAS_PIXELS = 12_000_000;

/** The device-pixel scale for a page shown `cssWidth` pixels wide. */
export function displayScale(size: PageSize, cssWidth: number, devicePixelRatio: number): number {
	const scale = (cssWidth / size.width) * Math.max(1, devicePixelRatio);
	const pixels = size.width * size.height * scale * scale;
	return pixels > MAX_CANVAS_PIXELS ? scale * Math.sqrt(MAX_CANVAS_PIXELS / pixels) : scale;
}

/** Captured images stay under the ask route's payload cap with room to spare. */
const PNG_MAX_BASE64_CHARS = 3_500_000;

function encode(canvas: HTMLCanvasElement, prefer: "image/png" | "image/jpeg"): BookImageInput {
	const data = (mimeType: string, quality?: number) => canvas.toDataURL(mimeType, quality).split(",")[1] ?? "";
	if (prefer === "image/png") {
		const png = data("image/png");
		// A scanned page is a photograph: its PNG can be many megabytes.
		if (png.length <= PNG_MAX_BASE64_CHARS) return { mimeType: "image/png", data: png };
	}
	return { mimeType: "image/jpeg", data: data("image/jpeg", 0.88) };
}

async function renderToCanvas(page: PDFPageProxy, scale: number, crop?: BookRegion): Promise<HTMLCanvasElement> {
	const full = page.getViewport({ scale });
	const region = crop ?? { x: 0, y: 0, width: 1, height: 1 };
	// A viewport offset shifts the page under a canvas the size of the region,
	// so only the region is painted.
	const viewport = page.getViewport({ scale, offsetX: -region.x * full.width, offsetY: -region.y * full.height });
	const canvas = document.createElement("canvas");
	canvas.width = Math.max(1, Math.round(region.width * full.width));
	canvas.height = Math.max(1, Math.round(region.height * full.height));
	await page.render({ canvas, viewport }).promise;
	return canvas;
}

/** The selected region, re-rendered from the PDF at reading-glass
 *  resolution — independent of the current zoom, so a small formula is
 *  still crisp for the model. */
export async function captureRegion(doc: PDFDocumentProxy, pageNumber: number, region: BookRegion): Promise<BookImageInput> {
	const page = await doc.getPage(pageNumber);
	const size = pageSize(page);
	const longSide = Math.max(region.width * size.width, region.height * size.height);
	const scale = Math.min(4, Math.max(1.5, 1600 / Math.max(1, longSide)));
	return encode(await renderToCanvas(page, scale, region), "image/png");
}

/** The whole page at a legible size, as context for the region. */
export async function capturePage(doc: PDFDocumentProxy, pageNumber: number): Promise<BookImageInput> {
	const page = await doc.getPage(pageNumber);
	const size = pageSize(page);
	const scale = Math.min(2.5, 1500 / Math.max(size.width, size.height));
	return encode(await renderToCanvas(page, scale), "image/jpeg");
}

/** A page's extracted text, or "" when it has none (scans) or is out of range. */
export async function pageText(doc: PDFDocumentProxy, pageNumber: number): Promise<string> {
	if (pageNumber < 1 || pageNumber > doc.numPages) return "";
	try {
		const page = await doc.getPage(pageNumber);
		const content = await page.getTextContent();
		let text = "";
		for (const item of content.items) {
			if (!("str" in item)) continue;
			text += item.str;
			if (item.hasEOL) text += "\n";
		}
		return text.trim();
	} catch {
		return "";
	}
}

export interface OutlineEntry {
	title: string;
	/** The raw pdf.js destination; resolved to a page only when followed. */
	dest: unknown;
	depth: number;
}

/** The document's bookmarks, flattened in reading order: the same list the server counts progress over. */
export async function readOutline(doc: PDFDocumentProxy): Promise<OutlineEntry[]> {
	return flattenOutline(await doc.getOutline().catch(() => null));
}

/**
 * Where each exercise's heading sits on its page: the middle of the heading's line, as a
 * fraction of the page's height from the top. The page's text lines are read with their
 * positions and matched to the exercises by label, in order; one not found has no place.
 */
export async function exerciseSpots(doc: PDFDocumentProxy, pageNumber: number, exercises: readonly Pick<BookExercise, "id" | "label">[]): Promise<Map<string, number>> {
	const spots = new Map<string, number>();
	if (exercises.length === 0 || pageNumber < 1 || pageNumber > doc.numPages) return spots;
	try {
		const page = await doc.getPage(pageNumber);
		const viewport = page.getViewport({ scale: 1 });
		const content = await page.getTextContent();
		const lines: { text: string; y: number }[] = [];
		let text = "";
		let middle: number | null = null;
		const close = () => {
			if (text.trim() && middle !== null) lines.push({ text, y: middle });
			text = "";
			middle = null;
		};
		for (const item of content.items) {
			if (!("str" in item)) continue;
			if (middle === null && item.str.trim()) {
				const [a = 0, b = 0, , , x = 0, y = 0] = item.transform as number[];
				const [, top = 0] = viewport.convertToViewportPoint(x, y);
				// From the baseline up by a third of the font size: the middle of lowercase letters.
				middle = Math.min(1, Math.max(0, (top - (Math.hypot(a, b) || 10) * 0.35) / viewport.height));
			}
			text += item.str;
			if (item.hasEOL) close();
		}
		close();
		const waiting = new Map<string, string[]>();
		for (const exercise of exercises) {
			const key = exerciseLabelKey(exercise.label);
			waiting.set(key, [...(waiting.get(key) ?? []), exercise.id]);
		}
		for (const line of lines) {
			const heading = exerciseHeading(line.text);
			const id = heading ? waiting.get(exerciseLabelKey(heading.label))?.shift() : undefined;
			if (id) spots.set(id, line.y);
		}
	} catch { /* no places: the boxes stack at the top of the page */ }
	return spots;
}

/** Resolve an outline destination to a 1-based page number, or null. */
export async function outlinePage(doc: PDFDocumentProxy, dest: unknown): Promise<number | null> {
	try {
		const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
		if (!Array.isArray(explicit) || explicit.length === 0) return null;
		const target = explicit[0] as unknown;
		if (typeof target === "number") return Number.isInteger(target) && target >= 0 && target < doc.numPages ? target + 1 : null;
		if (target && typeof target === "object") return (await doc.getPageIndex(target as Parameters<PDFDocumentProxy["getPageIndex"]>[0])) + 1;
		return null;
	} catch {
		return null;
	}
}

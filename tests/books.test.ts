/**
 * The library (books wave): input validation and byte ranges (pure), the
 * fs store, and the service end to end on pi's faux provider — adding a
 * book by path, serving its bytes in ranges, and asking about a region.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { after, describe, it } from "node:test";

// ── the seam, BEFORE any config-loading import ─────────────────────────────
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-books-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { bookStore } = await import("../src/store/books.ts");
const { courseInfoStore } = await import("../src/store/courses.ts");
const { createBookService } = await import("../src/server/books.ts");
const { composeBookReaderInstructions } = await import("../src/agent/book-reader.ts");
const core = await import("../src/core/index.ts");
const { courseViews } = await import("../src/server/courses.ts");
const { listPdfFolder, browsePlaces, BookBrowseError } = await import("../src/server/book-browse.ts");
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type AssistantMessage, type TranscriptContext } from "@earendil-works/pi-ai";
import type { BookLookup } from "../src/agent/book-reader.ts";
import type { BookContents, BookRecord, BookThread } from "../src/core/index.ts";
import type { PiEngine } from "../src/agent/models.ts";
import { tinyPdf, type TinyPage } from "./helpers/tiny-pdf.ts";
import type { BookSummary } from "../src/core/index.ts";
import type { SourceDirectory } from "../src/core/source-organization.ts";

const { parseBookAddInput, parseBookAskInput, parseBookRegion, parseBookUpdateInput, parseByteRange, bookTitleFromPath, BookInputError, isBookId, newBookId } = core;

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

// ── fixtures ────────────────────────────────────────────────────────────────

/** A real, decodable 8×8 PNG of one color: the service verifies bytes
 *  against the declared format and the image processor decodes them. */
function png(rgb: [number, number, number]): string {
	const size = 8;
	const chunk = (type: string, data: Buffer): Buffer => {
		const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
		const length = Buffer.alloc(4);
		length.writeUInt32BE(data.length);
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(zlib.crc32(body) >>> 0);
		return Buffer.concat([length, body, crc]);
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(size, 0);
	header.writeUInt32BE(size, 4);
	header.set([8, 2, 0, 0, 0], 8); // 8-bit RGB, no interlace
	const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => rgb).flat())]);
	const pixels = Buffer.concat(Array.from({ length: size }, () => row));
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(pixels)), chunk("IEND", Buffer.alloc(0)),
	]).toString("base64");
}
const PNG = png([255, 255, 255]);
/** Another picture, so it stores under another id. */
const PNG_2 = png([200, 30, 30]);
const REGION = { x: 0.1, y: 0.2, width: 0.5, height: 0.1 };

function writePdf(name: string, text = "Theorem 1. Every bounded sequence has a convergent subsequence."): string {
	const file = path.join(TMP_DATA, name);
	fs.writeFileSync(file, tinyPdf([{ runs: [{ text, x: 72, y: 700 }] }]));
	return fs.realpathSync.native(file);
}

interface Ndjson {
	type: string;
	text?: string;
	error?: string;
	thread?: BookThread;
}

async function readAll(res: Response): Promise<Ndjson[]> {
	const body = await res.text();
	return body.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as Ndjson);
}

function setup(opts: { images?: boolean; lookup?: BookLookup | null; describe?: () => unknown } = {}) {
	const faux = createFauxCore({});
	const base = faux.getModel();
	const engine: PiEngine = { model: { ...base, input: opts.images === false ? ["text"] : ["text", "image"] }, streamFn: faux.streamSimple };
	const contexts: TranscriptContext[] = [];
	let refusal: Response | null = null;
	const service = createBookService({
		bookStore,
		engineFor: async () => refusal ?? engine,
		instructions: (lookup) => `BOOK-INSTRUCTIONS${lookup ? " +LOOKUP" : ""}`,
		resolvePath: (input) => fs.realpathSync.native(input),
		...(opts.lookup !== undefined ? { lookupFor: async () => opts.lookup ?? null } : {}),
		describeEntry: async () => (opts.describe ?? (() => ({ kind: "definition", label: "Definition 2.8", title: "Field", statement: "A field is a commutative ring with $1 \\neq 0$ in which every nonzero element is invertible." })))(),
	});
	const answer = (reply: string | AssistantMessage) =>
		faux.appendResponses([(context) => {
			contexts.push(context);
			return typeof reply === "string" ? fauxAssistantMessage(reply) : reply;
		}]);
	return { faux, service, answer, contexts, refuse: (r: Response | null) => (refusal = r) };
}

async function addBook(service: ReturnType<typeof setup>["service"], file: string): Promise<string> {
	const res = service.add({ path: file });
	const body = await res.json() as { book: { id: string } };
	return body.book.id;
}

const openAsk = (text = "Why does this follow?") => ({
	kind: "open" as const, page: 1, region: REGION, crop: { mimeType: "image/png" as const, data: PNG },
	pageImage: { mimeType: "image/png" as const, data: PNG_2 }, context: { page: "Theorem 1. Every bounded sequence…" }, text,
});

// ── pure core ───────────────────────────────────────────────────────────────

describe("book input validation", () => {
	it("derives a title from the file name", () => {
		assert.equal(bookTitleFromPath("C:\\Books\\Nakahara_Geometry.pdf"), "Nakahara Geometry");
		assert.equal(bookTitleFromPath("/home/me/books/evans-pde.PDF"), "evans-pde");
		assert.equal(bookTitleFromPath(""), "Untitled book");
	});

	it("accepts a quoted pasted path and refuses empty or malformed bodies", () => {
		// Over HTTP a book keeps its own copy unless told otherwise.
		assert.deepEqual(parseBookAddInput({ path: '  "C:\\Books\\a.pdf"  ' }), { path: "C:\\Books\\a.pdf", copy: true });
		assert.deepEqual(parseBookAddInput({ path: "/b.pdf", title: "  Real   Analysis ", copy: false }), { path: "/b.pdf", title: "Real Analysis", copy: false });
		for (const bad of [null, {}, { path: "" }, { path: 3 }, { path: "a\0b" }, { path: "/b.pdf", title: "" }]) {
			assert.throws(() => parseBookAddInput(bad), BookInputError);
		}
	});

	it("validates updates and refuses an empty one", () => {
		assert.deepEqual(parseBookUpdateInput({ lastPage: 12, opened: true }), { lastPage: 12, opened: true });
		for (const bad of [{}, { lastPage: 0 }, { lastPage: 1.5 }, { pageCount: -3 }, { opened: "yes" }, { title: "   " }]) {
			assert.throws(() => parseBookUpdateInput(bad), BookInputError);
		}
	});

	it("clamps a region into the page and refuses a degenerate one", () => {
		assert.deepEqual(parseBookRegion({ x: -0.2, y: 0.9, width: 0.5, height: 0.5 }), { x: 0, y: 0.9, width: 0.5, height: 0.1 });
		assert.throws(() => parseBookRegion({ x: 0.5, y: 0.5, width: 0.001, height: 0.3 }), BookInputError);
		assert.throws(() => parseBookRegion({ x: 0, y: 0, width: Number.NaN, height: 1 }), BookInputError);
		assert.throws(() => parseBookRegion(null), BookInputError);
	});

	it("distinguishes a new thread, a follow-up and a retry", () => {
		const open = parseBookAskInput({ page: 3, region: REGION, crop: { mimeType: "image/png", data: PNG }, text: "  why?  ", requestId: "r1" });
		assert.equal(open.kind, "open");
		assert.equal(open.kind === "open" && open.text, "why?");
		assert.deepEqual(parseBookAskInput({ threadId: "bt_abc_0123abcd", text: "and then?" }), { kind: "follow-up", threadId: "bt_abc_0123abcd", text: "and then?" });
		assert.deepEqual(parseBookAskInput({ threadId: "bt_abc_0123abcd", retry: true }), { kind: "retry", threadId: "bt_abc_0123abcd" });
	});

	it("refuses bad asks", () => {
		const crop = { mimeType: "image/png", data: PNG };
		for (const bad of [
			null,
			{ page: 1, region: REGION, crop, text: "" },
			{ page: 0, region: REGION, crop, text: "q" },
			{ page: 1, region: REGION, text: "q" },
			{ page: 1, region: REGION, crop: { mimeType: "image/gif", data: PNG }, text: "q" },
			{ page: 1, region: REGION, crop: { mimeType: "image/png", data: "not base64!" }, text: "q" },
			{ threadId: "../etc", text: "q" },
			{ threadId: "bt_abc_0123abcd", retry: true, requestId: "bad id" },
		]) {
			assert.throws(() => parseBookAskInput(bad), BookInputError);
		}
	});
});

describe("byte ranges", () => {
	it("parses the single-range forms a PDF reader sends", () => {
		assert.deepEqual(parseByteRange(null, 1000), { kind: "full" });
		assert.deepEqual(parseByteRange("bytes=0-99", 1000), { kind: "partial", start: 0, end: 99 });
		assert.deepEqual(parseByteRange("bytes=900-", 1000), { kind: "partial", start: 900, end: 999 });
		assert.deepEqual(parseByteRange("bytes=-100", 1000), { kind: "partial", start: 900, end: 999 });
		assert.deepEqual(parseByteRange("bytes=500-5000", 1000), { kind: "partial", start: 500, end: 999 });
	});

	it("reports a range past the end and falls back on anything unusual", () => {
		assert.deepEqual(parseByteRange("bytes=1000-", 1000), { kind: "unsatisfiable" });
		assert.deepEqual(parseByteRange("bytes=-0", 1000), { kind: "unsatisfiable" });
		assert.deepEqual(parseByteRange("bytes=0-1,5-9", 1000), { kind: "full" });
		assert.deepEqual(parseByteRange("items=0-1", 1000), { kind: "full" });
		assert.deepEqual(parseByteRange("bytes=9-3", 1000), { kind: "full" });
	});
});

// ── store ───────────────────────────────────────────────────────────────────

describe("book store", () => {
	const record = (): BookRecord => ({
		version: 1, id: newBookId(), title: "Store test", path: "/nowhere/a.pdf", fingerprint: { size: 1, head: "00" }, addedAt: new Date().toISOString(), threads: [],
	});

	it("round-trips a record and updates it in place", () => {
		const book = record();
		bookStore.saveBook(book);
		assert.equal(bookStore.getBook(book.id)?.title, "Store test");
		assert.equal(bookStore.updateBook(book.id, (current) => ({ ...current, lastPage: 7 }))?.lastPage, 7);
		assert.equal(bookStore.getBook(book.id)?.lastPage, 7);
		assert.ok(bookStore.listBooks().some((entry) => entry.id === book.id));
		bookStore.deleteBook(book.id);
		assert.equal(bookStore.getBook(book.id), null);
	});

	it("stores images by content and prunes the unreferenced", () => {
		const book = record();
		bookStore.saveBook(book);
		const first = bookStore.saveImage(book.id, Buffer.from(PNG, "base64"), "image/png");
		const second = bookStore.saveImage(book.id, Buffer.from(PNG_2, "base64"), "image/png");
		assert.match(first, /^[a-f0-9]{64}$/);
		assert.notEqual(first, second);
		assert.equal(bookStore.saveImage(book.id, Buffer.from(PNG, "base64"), "image/png"), first);
		assert.equal(bookStore.readImage(book.id, first)?.mimeType, "image/png");
		bookStore.pruneImages(book.id, new Set([second]));
		assert.equal(bookStore.readImage(book.id, first), null);
		assert.ok(bookStore.readImage(book.id, second));
		bookStore.deleteBook(book.id);
	});

	it("never resolves an id outside the books directory", () => {
		assert.equal(isBookId("../../etc"), false);
		assert.equal(bookStore.getBook("../../etc"), null);
		assert.equal(bookStore.readImage("../x", "a".repeat(64)), null);
		assert.throws(() => bookStore.saveBook({ ...record(), id: "../escape" }));
	});
});

// ── service ─────────────────────────────────────────────────────────────────

describe("book service: library", () => {
	it("adds a PDF by path, once", async () => {
		const { service } = setup();
		const file = writePdf("analysis.pdf");
		const first = service.add({ path: file });
		assert.equal(first.status, 201);
		const added = await first.json() as { book: { id: string; title: string; available: boolean }; existing: boolean };
		assert.equal(added.book.title, "analysis");
		assert.equal(added.book.available, true);
		assert.equal(added.existing, false);
		const again = await service.add({ path: file }).json() as { book: { id: string }; existing: boolean };
		assert.equal(again.existing, true);
		assert.equal(again.book.id, added.book.id);
		assert.ok(service.list().some((book) => book.id === added.book.id));
		assert.equal(fs.existsSync(path.join(TMP_DATA, "books", added.book.id, "book.json")), true);
	});

	it("refuses relative paths, folders, missing files and non-PDFs", async () => {
		const { service } = setup();
		const text = path.join(TMP_DATA, "notes.pdf");
		fs.writeFileSync(text, "just some notes");
		for (const [bad, message] of [
			["relative/book.pdf", /full path/],
			[TMP_DATA, /folder/],
			[path.join(TMP_DATA, "absent.pdf"), /No file|cannot be opened/],
			[text, /not a PDF/],
		] as const) {
			const res = service.add({ path: bad });
			assert.equal(res.status, 400);
			assert.match((await res.json() as { error: string }).error, message);
		}
	});

	it("renames, saves the reading position, and relocates with a notice when the file differs", async () => {
		const { service } = setup();
		const id = await addBook(service, writePdf("topology.pdf"));
		const renamed = await service.update(id, { title: "Munkres", lastPage: 42, pageCount: 500, opened: true }).json() as { book: { title: string; lastPage: number; openedAt?: string }; notice?: string };
		assert.equal(renamed.book.title, "Munkres");
		assert.equal(renamed.book.lastPage, 42);
		assert.ok(renamed.book.openedAt);
		assert.equal(renamed.notice, undefined);
		const moved = await service.update(id, { path: writePdf("other.pdf", "A different document entirely.") }).json() as { book: { path: string }; notice?: string };
		assert.match(moved.book.path, /other\.pdf$/);
		assert.match(moved.notice ?? "", /differs/);
		assert.equal(service.update("book_x_00000000", { title: "x" }).status, 404);
	});

	it("reports a book whose PDF has gone", async () => {
		const { service } = setup();
		const file = writePdf("gone.pdf");
		const id = await addBook(service, file);
		fs.rmSync(file);
		assert.equal(service.get(id)?.available, false);
		assert.equal(service.list().find((book) => book.id === id)?.available, false);
		assert.equal(service.file(id, new Request("http://localhost/x")).status, 404);
	});

	it("treats a saved path that now resolves somewhere else as missing", async () => {
		const { service } = setup();
		const shelf = path.join(TMP_DATA, "shelf");
		fs.mkdirSync(shelf);
		fs.writeFileSync(path.join(shelf, "book.pdf"), tinyPdf([{ runs: [{ text: "The book that was added.", x: 72, y: 700 }] }]));
		const id = await addBook(service, fs.realpathSync.native(path.join(shelf, "book.pdf")));
		assert.equal(service.get(id)!.available, true);
		// The folder is swapped for a link to another folder holding a file of the same name.
		const elsewhere = path.join(TMP_DATA, "elsewhere");
		fs.mkdirSync(elsewhere);
		fs.writeFileSync(path.join(elsewhere, "book.pdf"), tinyPdf([{ runs: [{ text: "Some other file entirely.", x: 72, y: 700 }] }]));
		fs.renameSync(shelf, path.join(TMP_DATA, "shelf-moved"));
		fs.symlinkSync(elsewhere, shelf, "junction"); // a junction needs no privilege on Windows; elsewhere it is a plain link
		assert.equal(fs.existsSync(path.join(shelf, "book.pdf")), true);
		assert.equal(service.get(id)!.available, false);
		assert.equal(service.list().find((book) => book.id === id)!.available, false);
		assert.equal(service.file(id, new Request("http://localhost/x")).status, 404);
	});

	it("serves the PDF whole and in ranges", async () => {
		const { service } = setup();
		const file = writePdf("ranges.pdf");
		const bytes = fs.readFileSync(file);
		const id = await addBook(service, file);
		const whole = service.file(id, new Request("http://localhost/x"));
		assert.equal(whole.status, 200);
		assert.equal(whole.headers.get("accept-ranges"), "bytes");
		assert.equal(whole.headers.get("content-length"), String(bytes.length));
		assert.deepEqual(Buffer.from(await whole.arrayBuffer()), bytes);
		const part = service.file(id, new Request("http://localhost/x", { headers: { Range: "bytes=5-14" } }));
		assert.equal(part.status, 206);
		assert.equal(part.headers.get("content-range"), `bytes 5-14/${bytes.length}`);
		assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(5, 15));
		const past = service.file(id, new Request("http://localhost/x", { headers: { Range: `bytes=${bytes.length}-` } }));
		assert.equal(past.status, 416);
		assert.equal(past.headers.get("content-range"), `bytes */${bytes.length}`);
		const head = service.file(id, new Request("http://localhost/x", { method: "HEAD" }));
		assert.equal(head.status, 200);
		assert.equal(head.body, null);
	});
});

describe("book service: asking about a region", () => {
	it("opens a thread: NDJSON wire, stored images, the model sees page, region and question", async () => {
		const { service, answer, contexts } = setup();
		const id = await addBook(service, writePdf("ask.pdf"));
		service.update(id, { pageCount: 9 });
		answer("Because the sequence is bounded.");
		const lines = await readAll(await service.ask(id, openAsk()));
		assert.equal(lines[0]!.type, "thread");
		assert.equal(lines.at(-1)!.type, "done");
		const thread = lines.at(-1)!.thread!;
		assert.deepEqual(thread.messages.map((message) => [message.role, message.text]), [["user", "Why does this follow?"], ["assistant", "Because the sequence is bounded."]]);
		assert.equal(thread.page, 1);
		assert.deepEqual(thread.region, REGION);
		// Both pictures are stored with the book, and served back by id.
		assert.ok(thread.pageImage && thread.pageImage !== thread.cropImage);
		assert.equal(service.image(id, thread.cropImage).headers.get("content-type"), "image/png");
		assert.equal(service.image(id, "f".repeat(64)).status, 404);
		// The saved record carries the thread.
		assert.equal(service.get(id)!.book.threads.length, 1);
		// What the model received.
		const context = contexts[0]!;
		const serialized = JSON.stringify(context);
		assert.ok(serialized.includes("BOOK-INSTRUCTIONS"));
		const user = context.messages.find((message) => message.role === "user")!;
		assert.ok(Array.isArray(user.content));
		const blocks = user.content as { type: string; text?: string }[];
		assert.equal(blocks.filter((block) => block.type === "image").length, 2);
		const words = blocks.filter((block) => block.type === "text").map((block) => block.text).join("\n");
		assert.match(words, /page 1 of 9/);
		assert.match(words, /whole page/);
		assert.match(words, /region the learner selected/);
		assert.match(words, /<page_text page="1">/);
		assert.match(words, /Why does this follow\?/);
		// Page first, then the region: the order the labels promise.
		assert.ok(words.indexOf("whole page") < words.indexOf("region the learner selected"));
	});

	it("continues a thread with plain-text turns and keeps the opening images", async () => {
		const { service, answer, contexts } = setup();
		const id = await addBook(service, writePdf("follow.pdf"));
		answer("First answer.");
		const thread = (await readAll(await service.ask(id, openAsk("q1")))).at(-1)!.thread!;
		answer("Second answer.");
		const next = (await readAll(await service.ask(id, { kind: "follow-up", threadId: thread.id, text: "q2" }))).at(-1)!.thread!;
		assert.deepEqual(next.messages.map((message) => message.text), ["q1", "First answer.", "q2", "Second answer."]);
		const roles = contexts[1]!.messages.filter((message) => message.role !== "system").map((message) => message.role);
		assert.deepEqual(roles, ["user", "assistant", "user"]);
		assert.equal(JSON.stringify(contexts[1]).split('"type":"image"').length - 1, 2);
		assert.equal(service.get(id)!.book.threads.length, 1);
	});

	it("answers one request id once", async () => {
		const { service, answer, faux } = setup();
		const id = await addBook(service, writePdf("idempotent.pdf"));
		answer("Only answer.");
		const first = (await readAll(await service.ask(id, { ...openAsk(), requestId: "req-1" }))).at(-1)!.thread!;
		const replay = (await readAll(await service.ask(id, { ...openAsk(), requestId: "req-1" }))).at(-1)!.thread!;
		assert.equal(replay.id, first.id);
		assert.equal(service.get(id)!.book.threads.length, 1);
		assert.equal(faux.getPendingResponseCount(), 0);
	});

	it("keeps a failed answer in the thread and retries without it", async () => {
		const { service, answer, contexts } = setup();
		const id = await addBook(service, writePdf("retry.pdf"));
		answer(fauxAssistantMessage("", { stopReason: "error", errorMessage: "upstream 500" }));
		const failed = (await readAll(await service.ask(id, openAsk("q")))).at(-1)!.thread!;
		assert.equal(failed.messages.at(-1)!.error, "upstream 500");
		answer("Recovered.");
		const retried = (await readAll(await service.ask(id, { kind: "retry", threadId: failed.id }))).at(-1)!.thread!;
		assert.deepEqual(retried.messages.map((message) => message.role), ["user", "assistant", "assistant"]);
		assert.equal(retried.messages.at(-1)!.text, "Recovered.");
		// The retry request replays the question only, not the failed attempt.
		assert.deepEqual(contexts[1]!.messages.filter((message) => message.role !== "system").map((message) => message.role), ["user"]);
		assert.equal((await service.ask(id, { kind: "retry", threadId: failed.id })).status, 409);
	});

	it("refuses honestly: unknown book or thread, a text-only model, a missing model, a forged image", async () => {
		const textOnly = setup({ images: false });
		const id = await addBook(textOnly.service, writePdf("refuse.pdf"));
		const noImages = await textOnly.service.ask(id, openAsk());
		assert.equal(noImages.status, 400);
		assert.match((await noImages.json() as { error: string }).error, /does not accept images/);

		const { service, refuse } = setup();
		assert.equal((await service.ask("book_x_00000000", openAsk())).status, 404);
		assert.equal((await service.ask(id, { kind: "follow-up", threadId: "bt_x_00000000", text: "q" })).status, 404);
		const forged = await service.ask(id, { ...openAsk(), crop: { mimeType: "image/jpeg", data: PNG } });
		assert.equal(forged.status, 400);
		refuse(Response.json({ error: "No model configured" }, { status: 503 }));
		assert.equal((await service.ask(id, openAsk())).status, 503);
		assert.equal(service.get(id)!.book.threads.length, 0);
	});

	it("stops a running answer and keeps what arrived", async () => {
		const { service, faux } = setup();
		const id = await addBook(service, writePdf("stop.pdf"));
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		faux.appendResponses([async () => (await gate, fauxAssistantMessage("late"))]);
		const res = await service.ask(id, openAsk());
		const threadId = service.get(id)!.book.threads[0]!.id;
		assert.ok(threadId in service.get(id)!.answering);
		assert.equal((await service.ask(id, { kind: "follow-up", threadId, text: "again" })).status, 409);
		assert.equal(service.stop(id, threadId), true);
		release();
		await readAll(res);
		await service.settled(id, threadId);
		const saved = service.get(id)!;
		assert.equal(saved.book.threads[0]!.messages.at(-1)!.stopped, true);
		assert.deepEqual(saved.answering, {});
		assert.equal(service.stop(id, threadId), false);
	});

	it("deletes a thread with its images, and a book with everything", async () => {
		const { service, answer } = setup();
		const id = await addBook(service, writePdf("delete.pdf"));
		answer("a");
		const thread = (await readAll(await service.ask(id, openAsk()))).at(-1)!.thread!;
		assert.equal(service.image(id, thread.cropImage).status, 200);
		assert.equal(service.deleteThread(id, thread.id).status, 200);
		assert.equal(service.image(id, thread.cropImage).status, 404);
		assert.equal(service.deleteThread(id, thread.id).status, 404);
		assert.equal(service.remove(id), true);
		assert.equal(service.get(id), null);
		assert.equal(service.remove(id), false);
		assert.equal(fs.existsSync(path.join(TMP_DATA, "books", id)), false);
	});
});

describe("book service: consulting the rest of the book", () => {
	const lookUp = (name: string, args: Parameters<typeof fauxToolCall>[1], id: string) => fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" });

	it("searches and reads the PDF before answering, and records the pages it used", async () => {
		const { service, answer, contexts } = setup();
		const id = await addBook(service, writePdf("lookup.pdf", "Lemma 3.2. Every Cauchy sequence is bounded."));
		answer(lookUp("search_book", { query: "lemma 3.2" }, "s1"));
		answer(lookUp("read_pages", { pages: "1" }, "r1"));
		answer(fauxAssistantMessage([fauxText("By Lemma 3.2 the sequence is bounded (p. 1).")]));
		const lines = await readAll(await service.ask(id, openAsk("Why bounded?")));
		const thread = lines.at(-1)!.thread!;
		const reply = thread.messages.at(-1)!;
		assert.equal(reply.text, "By Lemma 3.2 the sequence is bounded (p. 1).");
		assert.deepEqual(reply.pages, [1]);
		assert.equal(reply.error, undefined);
		// The learner is told what the companion is doing while it looks.
		assert.deepEqual(lines.filter((line) => line.type === "activity").map((line) => line.text), ['Searching the book for "lemma 3.2"', "Reading page 1"]);
		// The companion was told it can look things up, and each lookup returned the book's own text.
		assert.ok(JSON.stringify(contexts[0]).includes("BOOK-INSTRUCTIONS +LOOKUP"));
		assert.ok(JSON.stringify(contexts[0]).includes("search_book"));
		const afterSearch = JSON.stringify(contexts[1]);
		assert.ok(afterSearch.includes("--- PDF page 1 ---"));
		assert.ok(afterSearch.includes(">>> Lemma 3.2. Every Cauchy sequence is bounded."));
		assert.ok(JSON.stringify(contexts[2]).includes("Every Cauchy sequence is bounded."));
		// The page text is indexed once and kept beside the record.
		assert.deepEqual(bookStore.readTextCache(id)?.pages.map((page) => page.includes("Lemma 3.2")), [true]);
	});

	it("shows viewed pages to the model as images and reports a search with no text layer", async () => {
		const calls: string[] = [];
		const lookup: BookLookup = {
			pageCount: 40,
			search: async (query) => { calls.push(`search:${query}`); return { unavailable: "This PDF has no searchable text (it looks like a scan)." }; },
			text: async (pages) => { calls.push(`text:${pages.join(",")}`); return "unused"; },
			images: async (pages) => { calls.push(`images:${pages.join(",")}`); return pages.map((page) => ({ page, data: PNG, mimeType: "image/png" })); },
		};
		const { service, answer, contexts } = setup({ lookup });
		const id = await addBook(service, writePdf("scan.pdf"));
		answer(lookUp("search_book", { query: "Stokes" }, "s1"));
		answer(lookUp("view_pages", { pages: "12-13, 99" }, "v1"));
		answer("It is stated on page 12 (p. 12).");
		const reply = (await readAll(await service.ask(id, openAsk()))).at(-1)!.thread!.messages.at(-1)!;
		assert.deepEqual(calls, ["search:Stokes", "images:12,13"]);
		assert.deepEqual(reply.pages, [12, 13]);
		assert.ok(JSON.stringify(contexts[1]).includes("no searchable text"));
		// Opening page + region, then the two viewed pages.
		assert.equal(JSON.stringify(contexts[2]).split('"type":"image"').length - 1, 4);
		assert.ok(JSON.stringify(contexts[2]).includes("PDF page 13:"));
	});

	it("answers from the page alone when the book cannot be consulted", async () => {
		const { service, answer, contexts } = setup({ lookup: null });
		const id = await addBook(service, writePdf("alone.pdf"));
		answer("From the page.");
		const reply = (await readAll(await service.ask(id, openAsk()))).at(-1)!.thread!.messages.at(-1)!;
		assert.equal(reply.text, "From the page.");
		assert.equal(reply.pages, undefined);
		assert.ok(!JSON.stringify(contexts[0]).includes("+LOOKUP"));
		assert.ok(!JSON.stringify(contexts[0]).includes("search_book"));
	});

	it("withdraws the tools after six lookup rounds so the companion must answer", async () => {
		const { service, answer, contexts } = setup();
		const id = await addBook(service, writePdf("rounds.pdf"));
		for (let round = 0; round < 6; round++) answer(lookUp("search_book", { query: `term ${round}` }, `s${round}`));
		answer("Answering with what I have.");
		const reply = (await readAll(await service.ask(id, openAsk()))).at(-1)!.thread!.messages.at(-1)!;
		assert.equal(reply.text, "Answering with what I have.");
		assert.equal(contexts.length, 7);
		assert.ok(JSON.stringify(contexts[5]).includes("read_pages"));
		assert.ok(!JSON.stringify(contexts[6]).includes("Extracted text of pages of this book"));
	});
});

describe("book service: the learner explains it themselves", () => {
	it("stores the mode and frames the text as an explanation to check", async () => {
		const { service, answer, contexts } = setup({ lookup: null });
		const id = await addBook(service, writePdf("explain.pdf"));
		answer("Right that the sequence is bounded. Which property makes the nested cubes shrink?");
		const thread = (await readAll(await service.ask(id, { ...openAsk("It is Cauchy because the cubes are nested."), mode: "explain" }))).at(-1)!.thread!;
		assert.equal(thread.mode, "explain");
		assert.equal(service.get(id)!.book.threads[0]!.mode, "explain");
		const sent = JSON.stringify(contexts[0]);
		assert.ok(sent.includes("The learner's own explanation of the selected region"));
		assert.ok(!sent.includes("The learner's question about the selected region"));
		// An ordinary question carries no mode.
		answer("An answer.");
		const asked = (await readAll(await service.ask(id, openAsk()))).at(-1)!.thread!;
		assert.equal(asked.mode, undefined);
		assert.ok(JSON.stringify(contexts[1]).includes("The learner's question about the selected region"));
	});

	it("validates the mode and tells the companion how to check an explanation", () => {
		const base = { page: 1, region: REGION, crop: { mimeType: "image/png", data: PNG }, text: "because" };
		const explained = parseBookAskInput({ ...base, mode: "explain" });
		assert.equal(explained.kind === "open" && explained.mode, "explain");
		const asked = parseBookAskInput({ ...base, mode: "ask" });
		assert.equal(asked.kind === "open" && asked.mode, undefined);
		assert.throws(() => parseBookAskInput({ ...base, mode: "solve" }), BookInputError);
		assert.match(composeBookReaderInstructions(), /## When the learner explains it themselves/);
		assert.match(composeBookReaderInstructions(), /Never certify a whole proof as correct/);
	});
});

describe("book service: the theorem bank", () => {
	const save = { page: 3, region: REGION, crop: { mimeType: "image/png" as const, data: PNG }, pageImage: { mimeType: "image/png" as const, data: PNG_2 } };
	type Saved = { entry: { id: string; kind: string; label: string; title: string; statement: string; due: string; intervalDays: number; cropImage: string; reviews: unknown[] }; described: boolean };

	it("saves a region, titled and transcribed by the model, due the next day", async () => {
		const { service } = setup();
		const id = await addBook(service, writePdf("bank.pdf"));
		const res = await service.addEntry(id, save);
		assert.equal(res.status, 201);
		const { entry, described } = await res.json() as Saved;
		assert.equal(described, true);
		assert.match(entry.id, /^be_/);
		assert.deepEqual([entry.kind, entry.label, entry.title], ["definition", "Definition 2.8", "Field"]);
		assert.match(entry.statement, /commutative ring/);
		assert.equal(entry.intervalDays, 1);
		const hours = (Date.parse(entry.due) - Date.now()) / 3_600_000;
		assert.ok(hours > 23 && hours <= 24);
		assert.equal(service.image(id, entry.cropImage).status, 200);
		const summary = service.list().find((book) => book.id === id)!;
		assert.deepEqual([summary.entryCount, summary.dueCount], [1, 0]);
	});

	it("still saves the entry, untitled, when the model is missing or returns nonsense", async () => {
		const broken = setup({ describe: () => { throw new Error("upstream 500"); } });
		const id = await addBook(broken.service, writePdf("bank-broken.pdf"));
		const failed = await (await broken.service.addEntry(id, save)).json() as Saved;
		assert.equal(failed.described, false);
		assert.deepEqual([failed.entry.kind, failed.entry.label, failed.entry.title, failed.entry.statement], ["other", "", "", ""]);
		const nonsense = setup({ describe: () => ({ kind: "poem", label: 7, title: "  Cauchy   sequences ", statement: null }) });
		const odd = await (await nonsense.service.addEntry(id, save)).json() as Saved;
		assert.deepEqual([odd.entry.kind, odd.entry.label, odd.entry.title], ["other", "", "Cauchy sequences"]);
		const absent = setup();
		absent.refuse(Response.json({ error: "No model configured" }, { status: 503 }));
		const unmodelled = await absent.service.addEntry(id, save);
		assert.equal(unmodelled.status, 201);
		assert.equal((await unmodelled.json() as Saved).described, false);
		assert.equal(broken.service.get(id)!.book.entries!.length, 3);
	});

	it("checks a statement recalled from memory against the saved region, without looking anything up", async () => {
		const { service, answer, contexts } = setup();
		const id = await addBook(service, writePdf("bank-recall.pdf"));
		const { entry } = await (await service.addEntry(id, save)).json() as Saved;
		answer("You dropped that the identity must be nonzero.\n\nVerdict: partial");
		const thread = (await readAll(await service.ask(id, { kind: "recall", entryId: entry.id, text: "A commutative ring where every nonzero element has an inverse." }))).at(-1)!.thread!;
		assert.deepEqual([thread.mode, thread.entryId, thread.page, thread.cropImage], ["recall", entry.id, 3, entry.cropImage]);
		assert.deepEqual(thread.region, REGION);
		const sent = JSON.stringify(contexts[0]);
		assert.ok(sent.includes('state from memory: \\"Definition 2.8 — Field\\"'));
		assert.ok(sent.includes("without seeing the page"));
		assert.ok(!sent.includes("+LOOKUP"));
		assert.equal(sent.split('"type":"image"').length - 1, 2);
		assert.equal((await service.ask(id, { kind: "recall", entryId: "be_x_00000000", text: "x" })).status, 404);
	});

	it("reschedules from the learner's own verdict, once per recall", async () => {
		const { service } = setup();
		const id = await addBook(service, writePdf("bank-review.pdf"));
		const { entry } = await (await service.addEntry(id, save)).json() as Saved;
		const days = (iso: string) => Math.round((Date.parse(iso) - Date.now()) / 86_400_000);
		const got = (await service.reviewEntry(id, entry.id, { rating: "got", threadId: "bt_a_00000001" }).json() as Saved).entry;
		assert.deepEqual([got.intervalDays, days(got.due), got.reviews.length], [3, 3, 1]);
		// The same recall rated again changes nothing.
		const again = (await service.reviewEntry(id, entry.id, { rating: "got", threadId: "bt_a_00000001" }).json() as Saved).entry;
		assert.deepEqual([again.intervalDays, again.reviews.length], [3, 1]);
		const partly = (await service.reviewEntry(id, entry.id, { rating: "partly", threadId: "bt_a_00000002" }).json() as Saved).entry;
		assert.deepEqual([partly.intervalDays, days(partly.due)], [2, 2]);
		const missed = (await service.reviewEntry(id, entry.id, { rating: "missed" }).json() as Saved).entry;
		assert.equal(missed.intervalDays, 0);
		assert.ok(Date.parse(missed.due) - Date.now() < 11 * 60_000);
		assert.equal(service.reviewEntry(id, "be_x_00000000", { rating: "got" }).status, 404);
		assert.equal(core.nextEntrySchedule({ intervalDays: 150 }, "got", new Date()).intervalDays, 180);
		assert.equal(core.isEntryDue({ due: new Date(Date.now() - 1000).toISOString() }, new Date()), true);
	});

	it("corrects and deletes an entry, keeping the images its recall threads still use", async () => {
		const { service, answer } = setup();
		const id = await addBook(service, writePdf("bank-edit.pdf"));
		const { entry } = await (await service.addEntry(id, save)).json() as Saved;
		const fixed = (await service.updateEntry(id, entry.id, { label: "Definition 2.9", kind: "theorem" }).json() as Saved).entry;
		assert.deepEqual([fixed.label, fixed.kind, fixed.title], ["Definition 2.9", "theorem", "Field"]);
		answer("This matches the book's statement.");
		await readAll(await service.ask(id, { kind: "recall", entryId: entry.id, text: "A field is…" }));
		assert.equal(service.deleteEntry(id, entry.id).status, 200);
		assert.deepEqual(service.get(id)!.book.entries, []);
		assert.equal(service.image(id, entry.cropImage).status, 200);
		assert.equal(service.deleteEntry(id, entry.id).status, 404);
		assert.equal(service.updateEntry(id, entry.id, { title: "x" }).status, 404);
	});

	it("validates bank input", () => {
		const body = { page: 2, region: REGION, crop: { mimeType: "image/png", data: PNG } };
		assert.equal(core.parseBookEntryInput(body).page, 2);
		assert.throws(() => core.parseBookEntryInput({ ...body, crop: undefined }), BookInputError);
		assert.deepEqual(core.parseBookEntryUpdate({ title: "  Rings   and fields " }), { title: "Rings and fields" });
		assert.throws(() => core.parseBookEntryUpdate({}), BookInputError);
		assert.throws(() => core.parseBookEntryUpdate({ kind: "poem" }), BookInputError);
		assert.deepEqual(core.parseBookEntryReview({ rating: "got", threadId: "bt_a_00000001" }), { rating: "got", threadId: "bt_a_00000001" });
		assert.throws(() => core.parseBookEntryReview({ rating: "perfect" }), BookInputError);
		assert.deepEqual(parseBookAskInput({ entryId: "be_a_00000001", text: "from memory" }), { kind: "recall", entryId: "be_a_00000001", text: "from memory" });
		assert.equal(core.bookEntryName({ label: "", title: "", page: 12 }), "Saved statement, page 12");
		assert.match(composeBookReaderInstructions(), /## When the learner recalls a statement from memory/);
	});
});

describe("book service: notes", () => {
	type Noted = { note: { id: string; page: number; text: string; images: string[]; createdAt: string; updatedAt: string } };
	const picture = { mimeType: "image/png" as const, data: PNG };

	it("pins an empty note, then takes text and pictures", async () => {
		const { service } = setup();
		const id = await addBook(service, writePdf("notes.pdf"));
		const created = service.addNote(id, { page: 2, region: REGION });
		assert.equal(created.status, 201);
		const { note } = await created.json() as Noted;
		assert.match(note.id, /^bn_/);
		assert.deepEqual([note.page, note.text, note.images], [2, "", []]);
		const written = (await service.updateNote(id, note.id, { text: "Compare with $\\ell^2$.", addImages: [picture] }).json() as Noted).note;
		assert.equal(written.text, "Compare with $\\ell^2$.");
		assert.equal(written.images.length, 1);
		assert.equal(service.image(id, written.images[0]!).status, 200);
		// The same picture added again is still one picture.
		const again = (await service.updateNote(id, note.id, { addImages: [picture] }).json() as Noted).note;
		assert.deepEqual(again.images, written.images);
		assert.equal(again.text, written.text);
		assert.equal(service.list().find((book) => book.id === id)!.noteCount, 1);
	});

	it("removes a picture and its bytes, and deletes a note", async () => {
		const { service } = setup();
		const id = await addBook(service, writePdf("notes-remove.pdf"));
		const { note } = await service.addNote(id, { page: 1, region: REGION }).json() as Noted;
		const withPicture = (await service.updateNote(id, note.id, { addImages: [picture, { mimeType: "image/png", data: PNG_2 }] }).json() as Noted).note;
		assert.equal(withPicture.images.length, 2);
		const trimmed = (await service.updateNote(id, note.id, { removeImages: [withPicture.images[0]!] }).json() as Noted).note;
		assert.deepEqual(trimmed.images, [withPicture.images[1]]);
		assert.equal(service.image(id, withPicture.images[0]!).status, 404);
		assert.equal(service.deleteNote(id, note.id).status, 200);
		assert.equal(service.image(id, withPicture.images[1]!).status, 404);
		assert.deepEqual(service.get(id)!.book.notes, []);
		assert.equal(service.deleteNote(id, note.id).status, 404);
		assert.equal(service.updateNote(id, note.id, { text: "x" }).status, 404);
		assert.equal(service.addNote("book_x_00000000", { page: 1, region: REGION }).status, 404);
	});

	it("refuses bytes that are not a picture, and more pictures than a note holds", async () => {
		const { service } = setup();
		const id = await addBook(service, writePdf("notes-limits.pdf"));
		const { note } = await service.addNote(id, { page: 1, region: REGION }).json() as Noted;
		assert.equal(service.updateNote(id, note.id, { addImages: [{ mimeType: "image/png", data: Buffer.from("not an image").toString("base64") }] }).status, 400);
		assert.deepEqual(service.get(id)!.book.notes![0]!.images, []);
	});

	it("validates note input", () => {
		assert.deepEqual(core.parseBookNoteInput({ page: 3, region: REGION }), { page: 3, region: REGION });
		assert.throws(() => core.parseBookNoteInput({ page: 0, region: REGION }), BookInputError);
		assert.deepEqual(core.parseBookNoteUpdate({ text: "" }), { text: "" });
		assert.throws(() => core.parseBookNoteUpdate({}), BookInputError);
		assert.throws(() => core.parseBookNoteUpdate({ text: "x".repeat(core.BOOK_NOTE_MAX_CHARS + 1) }), BookInputError);
		assert.throws(() => core.parseBookNoteUpdate({ addImages: [] }), BookInputError);
		assert.throws(() => core.parseBookNoteUpdate({ addImages: Array.from({ length: core.BOOK_NOTE_MAX_IMAGES_PER_REQUEST + 1 }, () => picture) }), BookInputError);
		assert.throws(() => core.parseBookNoteUpdate({ removeImages: ["nope"] }), BookInputError);
	});
});

describe("book service: brain teasers", () => {
	it("opens a teaser with no words from the learner, and tells the model to pose one", async () => {
		const { service, answer, contexts } = setup();
		const id = await addBook(service, writePdf("teaser.pdf"));
		const input = parseBookAskInput({ mode: "teaser", page: 1, region: REGION, crop: { mimeType: "image/png", data: PNG } });
		assert.equal(input.kind, "open");
		assert.deepEqual([(input as { mode?: string }).mode, (input as { text: string }).text], ["teaser", core.BOOK_TEASER_REQUEST]);
		answer("Drop boundedness: which sequence in $\\mathbb{R}$ has no convergent subsequence?");
		const thread = (await readAll(await service.ask(id, input))).at(-1)!.thread!;
		assert.equal(thread.mode, "teaser");
		assert.deepEqual(thread.messages.map((message) => message.role), ["user", "assistant"]);
		const sent = JSON.stringify(contexts[0]);
		assert.ok(sent.includes("asks for a brain teaser about the selected region"));
		assert.ok(sent.includes(core.BOOK_TEASER_REQUEST));
		// The learner's answer is an ordinary follow-up in the same thread.
		answer("Right: $x_k = k$.");
		const followed = (await readAll(await service.ask(id, { kind: "follow-up", threadId: thread.id, text: "x_k = k" }))).at(-1)!.thread!;
		assert.equal(followed.messages.length, 4);
	});

	it("still needs words for a question, and knows only its three modes", () => {
		const body = { page: 1, region: REGION, crop: { mimeType: "image/png", data: PNG } };
		assert.throws(() => parseBookAskInput(body), BookInputError);
		assert.throws(() => parseBookAskInput({ ...body, mode: "explain" }), BookInputError);
		assert.throws(() => parseBookAskInput({ ...body, mode: "riddle", text: "x" }), BookInputError);
		assert.equal((parseBookAskInput({ ...body, mode: "teaser", text: " about the hypotheses " }) as { text: string }).text, "about the hypotheses");
		assert.match(composeBookReaderInstructions(), /## When the learner asks for a brain teaser/);
	});
});

describe("book service: courses", () => {
	const course = "folder_3f2a9c1e-0000-4000-8000-000000000001";

	it("files a book under a course when it is added, and when it already exists", async () => {
		const { service } = setup();
		const file = writePdf("course.pdf");
		const added = await service.add({ path: file, courseId: course }).json() as { book: { id: string; courseId?: string } };
		assert.equal(added.book.courseId, course);
		const other = "folder_3f2a9c1e-0000-4000-8000-000000000002";
		const again = await service.add({ path: file, courseId: other }).json() as { book: { id: string; courseId?: string }; existing: boolean };
		assert.deepEqual([again.existing, again.book.id, again.book.courseId], [true, added.book.id, other]);
		// Added again from the plain library, it stays where it was filed.
		assert.equal((await service.add({ path: file }).json() as { book: { courseId?: string } }).book.courseId, other);
	});

	it("moves a book between courses and out of any", async () => {
		const { service } = setup();
		const id = await addBook(service, writePdf("course-move.pdf"));
		assert.equal(service.list().find((book) => book.id === id)!.courseId, undefined);
		assert.equal((await service.update(id, { courseId: course }).json() as { book: { courseId?: string } }).book.courseId, course);
		assert.equal(service.get(id)!.book.courseId, course);
		const out = await service.update(id, { courseId: null }).json() as { book: { courseId?: string } };
		assert.equal(out.book.courseId, undefined);
		assert.ok(!("courseId" in service.get(id)!.book));
	});

	it("reads a course as a top-level folder: its sessions at any depth, the books filed under it", () => {
		const at = "2026-11-01T00:00:00.000Z";
		const [algebra, sheets, analysis, gone] = ["folder_a", "folder_a1", "folder_b", "folder_gone"];
		const directory: SourceDirectory = {
			organization: {
				version: 1,
				folders: [
					{ id: algebra, name: "Algebra", parentId: null, createdAt: at },
					{ id: sheets, name: "Problem sheets", parentId: algebra, createdAt: at },
					{ id: analysis, name: "Analysis", parentId: null, createdAt: at },
				],
				placements: { s1: { folderId: sheets }, s2: { folderId: analysis }, s4: { folderId: algebra }, n1: { folderId: algebra } },
			},
			sources: [
				{ id: "s1", kind: "chat", chatKind: "practice", label: "Sheet 3", createdAt: "2026-11-03T00:00:00.000Z" },
				{ id: "s2", kind: "chat", chatKind: "teach", label: "Compactness", createdAt: at },
				{ id: "s3", kind: "chat", chatKind: "teach", label: "Loose session", createdAt: at },
				{ id: "s4", kind: "chat", chatKind: "teach", label: "Groups", createdAt: "2026-11-02T00:00:00.000Z" },
				// Imported notes are not sessions.
				{ id: "n1", kind: "notes", label: "notes.md", createdAt: at },
			],
		};
		const book = (id: string, title: string, courseId: string | undefined, dueCount: number): BookSummary => ({
			id, title, path: `C:/${id}.pdf`, addedAt: at, threadCount: 0, highlightCount: 0, entryCount: dueCount + 1, dueCount, noteCount: 0, available: true, copied: false,
			progress: { sectionsDone: 0, sectionsTotal: 0, exercisesDone: 0, exercisesToReview: 0, exercisesTotal: 0 },
			...(courseId ? { courseId } : {}),
		});
		const page = { links: [{ label: "Teacher", url: "https://math.example.edu/" }], notes: "Exam in January", updatedAt: at };
		const views = courseViews(directory, [book("b1", "Lecture 10", algebra, 2), book("b2", "Lecture 2", sheets, 1), book("b3", "Stray", gone, 5), book("b4", "Unfiled", undefined, 0)],
			(id) => id === algebra ? page : core.emptyCourseInfo());
		assert.deepEqual(views.list(), [
			{ id: algebra, name: "Algebra", bookCount: 2, sessionCount: 2, entryCount: 5, dueCount: 3 },
			{ id: analysis, name: "Analysis", bookCount: 0, sessionCount: 1, entryCount: 0, dueCount: 0 },
		]);
		const detail = views.get(algebra)!;
		// Slides sort by their number, not as text; sessions newest first.
		assert.deepEqual(detail.books.map((entry) => entry.title), ["Lecture 2", "Lecture 10"]);
		assert.deepEqual(detail.sessions.map((session) => [session.id, session.kind]), [["s1", "practice"], ["s4", "teach"]]);
		assert.deepEqual(detail.unfiled.map((session) => session.id), ["s3"]);
		assert.deepEqual(detail.info, page);
		assert.deepEqual(views.get(analysis)!.info, core.emptyCourseInfo());
		// A subfolder is part of its course, not a course of its own.
		assert.equal(views.get(sheets), null);
		assert.equal(views.get(gone), null);
		// Without a page reader, every course reads as having none.
		assert.deepEqual(courseViews(directory, []).get(algebra)!.info, core.emptyCourseInfo());
	});

	it("reads a typed address as a link, and refuses what is not one", () => {
		const normalize = core.normalizeCourseLinkUrl;
		assert.equal(normalize("https://math.example.edu/~prof/"), "https://math.example.edu/~prof/");
		assert.equal(normalize("  math.example.edu/topologie  "), "https://math.example.edu/topologie");
		assert.equal(normalize("prof@example.edu"), "mailto:prof@example.edu");
		assert.equal(normalize("http://localhost:3000/x"), "http://localhost:3000/x");
		for (const bad of ["javascript:alert(1)", "data:text/html,x", "file:///C:/x.pdf", "ftp://example.org", "not a link", "topologie", ""]) {
			assert.equal(normalize(bad), null, bad);
		}
		assert.equal(core.courseLinkText({ label: "", url: "https://math.example.edu/" }), "math.example.edu");
		assert.equal(core.courseLinkText({ label: "", url: "https://math.example.edu/topo?y=2026" }), "math.example.edu/topo?y=2026");
		assert.equal(core.courseLinkText({ label: "", url: "mailto:prof@example.edu" }), "prof@example.edu");
		assert.equal(core.courseLinkText({ label: "Moodle", url: "https://m.example.edu/" }), "Moodle");
	});

	it("validates a course's page, and keeps what an update leaves out", () => {
		const update = core.parseCourseInfoUpdate({ links: [{ label: "  Site   du prof ", url: "math.example.edu" }, { url: "https://moodle.example.edu/course/42" }], notes: "Exam: $\\pi_1$" });
		assert.deepEqual(update.links, [{ label: "Site du prof", url: "https://math.example.edu/" }, { label: "", url: "https://moodle.example.edu/course/42" }]);
		assert.equal(update.notes, "Exam: $\\pi_1$");
		assert.deepEqual(core.parseCourseInfoUpdate({ notes: "" }), { notes: "" });
		assert.throws(() => core.parseCourseInfoUpdate({}), BookInputError);
		assert.throws(() => core.parseCourseInfoUpdate({ links: [{ url: "javascript:alert(1)" }] }), BookInputError);
		assert.throws(() => core.parseCourseInfoUpdate({ links: "https://x.example.org" }), BookInputError);
		assert.throws(() => core.parseCourseInfoUpdate({ links: Array.from({ length: core.COURSE_LINKS_MAX + 1 }, () => ({ url: "https://x.example.org" })) }), BookInputError);
		assert.throws(() => core.parseCourseInfoUpdate({ notes: "x".repeat(core.COURSE_NOTES_MAX_CHARS + 1) }), BookInputError);
		const saved = core.applyCourseInfoUpdate({ links: [{ label: "A", url: "https://a.example.org/" }], notes: "kept", updatedAt: null }, { links: [] }, "2026-11-29T10:00:00.000Z");
		assert.deepEqual(saved, { links: [], notes: "kept", updatedAt: "2026-11-29T10:00:00.000Z" });
	});

	it("stores a course's page, and reads a damaged or newer file without trusting it", () => {
		const id = "folder_3f2a9c1e-0000-4000-8000-0000000000aa";
		assert.deepEqual(courseInfoStore.readCourseInfo(id), core.emptyCourseInfo());
		const info = { links: [{ label: "Prof", url: "https://math.example.edu/" }], notes: "Topologie", updatedAt: "2026-11-29T10:00:00.000Z" };
		courseInfoStore.writeCourseInfo(id, info);
		assert.deepEqual(courseInfoStore.readCourseInfo(id), info);
		const file = path.join(TMP_DATA, "courses", `${id}.json`);
		// A link edited by hand into something unsafe is dropped; the rest is kept.
		fs.writeFileSync(file, JSON.stringify({ version: 1, links: [{ label: "x", url: "javascript:alert(1)" }, { label: "ok", url: "https://ok.example.org/" }], notes: 3 }));
		assert.deepEqual(courseInfoStore.readCourseInfo(id), { links: [{ label: "ok", url: "https://ok.example.org/" }], notes: "", updatedAt: null });
		fs.writeFileSync(file, "{ not json");
		assert.deepEqual(courseInfoStore.readCourseInfo(id), core.emptyCourseInfo());
		fs.writeFileSync(file, JSON.stringify({ version: 99, links: [], notes: "from a newer build" }));
		assert.deepEqual(courseInfoStore.readCourseInfo(id), core.emptyCourseInfo());
		assert.throws(() => courseInfoStore.writeCourseInfo("../escape", info));
	});

	it("validates a course id", () => {
		assert.equal(core.parseBookUpdateInput({ courseId: course }).courseId, course);
		assert.equal(core.parseBookUpdateInput({ courseId: null }).courseId, null);
		assert.throws(() => core.parseBookUpdateInput({ courseId: "algebra" }), BookInputError);
		assert.throws(() => core.parseBookAddInput({ path: "C:/a.pdf", courseId: "../x" }), BookInputError);
		assert.equal(core.parseBookAddInput({ path: "C:/a.pdf", courseId: null }).courseId, undefined);
	});
});

describe("book contents from the printed contents page", () => {
	it("finds the contents pages, reads their lines and places each entry on its PDF page", () => {
		// Shaped on a real LaTeX course: broken accents, a running header on the second
		// contents page, and printed page numbers three behind the PDF's.
		const pages = [
			"Calcul différentiel\nD. RENARD",
			"# Table des mati`eres\n### I Analyse complexe 1\nI Fonctions holomorphes . . . . . . . 5\nI.1 D´efinition des fonctions holomorphes . . . . 5\nI.2 Conditions de Cauchy r´eelles . . . . 6",
			"ii TABLE DES MATI `ERES\nII Formule des r´esidus . . . . . . 9\nII.1 Homotopie . . . . . . 9\nBibliographie . . . . . 11",
			"# Premi`ere partie\n# Analyse complexe\n1",
			"",
			"3\nNous allons pr´esenter la th´eorie",
			"4",
			"# Chapitre I\n# Fonctions holomorphes\nNotations.\n5",
			"6 CHAPITRE I. FONCTIONS HOLOMORPHES\n## I.2 Conditions de Cauchy r´eelles",
			"## I.2. CONDITIONS DE CAUCHY 7\ntext",
			"8 CHAPITRE I. FONCTIONS HOLOMORPHES\ntext",
			"# Chapitre II\n# Formule des r´esidus\n9",
			"10 CHAPITRE II. FORMULE DES R´ESIDUS\ntext",
			"## BIBLIOGRAPHIE 11\ntext",
		];
		assert.deepEqual(core.findContentsPages(pages), [2, 3]);
		const listed = core.parseContentsText(pages, [2, 3]);
		assert.deepEqual(listed.map((entry) => [entry.title, entry.depth, entry.label]), [
			["I Analyse complexe", 0, "1"],
			["I Fonctions holomorphes", 0, "5"],
			["I.1 Définition des fonctions holomorphes", 1, "5"],
			["I.2 Conditions de Cauchy réelles", 1, "6"],
			["II Formule des résidus", 0, "9"],
			["II.1 Homotopie", 1, "9"],
			["Bibliographie", 0, "11"],
		]);
		assert.deepEqual(core.placeContentsEntries(listed, pages).map((entry) => entry.page), [4, 8, 8, 9, 12, 12, 14]);
		// Without page numbers on the pages, the titles found on them set the shift.
		const bare = pages.map((text, index) => index < 3 ? text : text.split("\n").filter((line) => !/^\d+$|^\d+ |\s\d+$/.test(line.replace(/^#+\s*/, ""))).join("\n"));
		assert.deepEqual(core.placeContentsEntries(listed.slice(1, 4), bare, bare.length, 3).map((entry) => entry.page), [8, 8, 9]);
		assert.deepEqual(core.findContentsPages(["Chapter 1\nSome text", "More text"]), []);
	});

	it("checks the model's list: shapes, levels, and page numbers that are really in the contents", () => {
		const source = "Contents\n1 Groups . . . 5\n1.1 Subgroups . . . 7\nIndex . . . xii";
		assert.deepEqual(core.sanitizeContentsReply({ entries: [
			{ title: "  1   Groups ", level: 0, page: "5" },
			{ title: "1.1 Subgroups", level: 9, page: 7 },
			{ title: "Index", level: "x", page: "XII" },
			{ title: "", level: 0, page: "1" },
			"junk",
		] }, source), [
			{ title: "1 Groups", depth: 0, label: "5" },
			{ title: "1.1 Subgroups", depth: 4, label: "7" },
			{ title: "Index", depth: 0, label: "xii" },
		]);
		// An invented list, whose pages are not in the text, is refused.
		assert.equal(core.sanitizeContentsReply({ entries: [{ title: "A", level: 0, page: "301" }, { title: "B", level: 0, page: "302" }] }, source), null);
		assert.equal(core.sanitizeContentsReply({ items: [] }, source), null);
		assert.equal(core.repairExtractedAccents("Th´eor`eme de Liouville, c¸a, ˆetre, na¨ıve, di↵´erentiel"), "Théorème de Liouville, ça, être, naïve, différentiel");
	});

	// A title page, a contents page with dot leaders, then four pages whose
	// printed numbers (in the footer) run two behind the PDF's.
	const courseBook = (): TinyPage[] => [
		{ runs: [{ text: "A Course in Algebra", x: 72, y: 700, size: 20 }] },
		{ runs: [
			{ text: "Contents", x: 72, y: 720, size: 16 },
			{ text: "1 Groups . . . . . . . . . . . . . . 1", x: 72, y: 690 },
			{ text: "1.1 Subgroups . . . . . . . . . . . 2", x: 90, y: 670 },
			{ text: "2 Rings . . . . . . . . . . . . . . 3", x: 72, y: 650 },
			{ text: "2.1 Ideals . . . . . . . . . . . . 4", x: 90, y: 630 },
		] },
		...[["Chapter 1 Groups", "1"], ["1.1 Subgroups", "2"], ["Chapter 2 Rings", "3"], ["2.1 Ideals", "4"]].map(([title, number]): TinyPage => ({ runs: [
			{ text: title ?? "", x: 72, y: 700, size: 14 },
			{ text: "Some mathematics on this page.", x: 72, y: 650 },
			{ text: number ?? "", x: 300, y: 50 },
		] })),
	];
	const writeCourseBook = (name: string): string => {
		const file = path.join(TMP_DATA, name);
		fs.writeFileSync(file, tinyPdf(courseBook()));
		return fs.realpathSync.native(file);
	};
	function contentsService(opts: { listContents?: () => Promise<unknown>; noModel?: boolean } = {}) {
		const faux = createFauxCore({});
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		const seen: string[] = [];
		const service = createBookService({
			bookStore, engineFor: async () => engine, instructions: () => "", resolvePath: (input) => fs.realpathSync.native(input),
			contentsEngineFor: async () => opts.noModel ? Response.json({ error: "No model" }, { status: 503 }) : engine,
			listContents: async (_model, text) => { seen.push(text); return (opts.listContents ?? (async () => ({ entries: [] })))(); },
			hasOutline: async () => false,
		});
		return { service, seen };
	}

	it("reads the contents with the model, places them, keeps them on the record, and reads again only when asked", async () => {
		const { service, seen } = contentsService({ listContents: async () => ({ entries: [
			{ title: "1 Groups", level: 0, page: "1" }, { title: "1.1 Subgroups", level: 1, page: "2" },
			{ title: "2 Rings", level: 0, page: "3" }, { title: "2.1 Ideals", level: 1, page: "4" },
		] }) });
		const id = await addBook(service, writeCourseBook("contents-model.pdf"));
		const res = await service.buildContents(id);
		assert.equal(res.status, 200);
		const { contents } = await res.json() as { contents: BookContents };
		assert.equal(contents.by, "model");
		assert.deepEqual(contents.fromPages, [2]);
		assert.deepEqual(contents.entries.map((entry) => [entry.title, entry.depth, entry.label, entry.page]),
			[["1 Groups", 0, "1", 3], ["1.1 Subgroups", 1, "2", 4], ["2 Rings", 0, "3", 5], ["2.1 Ideals", 1, "4", 6]]);
		assert.equal(seen.length, 1);
		assert.match(seen[0] ?? "", /--- PDF page 2 ---[\s\S]*Subgroups/);
		assert.deepEqual(service.get(id)!.book.contents, contents);
		await service.buildContents(id);
		assert.equal(seen.length, 1, "kept, not read again");
		await service.buildContents(id, { rebuild: true });
		assert.equal(seen.length, 2);
	});

	it("reads the lines itself when there is no model, or when the model's list is invented", async () => {
		const cases = [{ name: "a", opts: { noModel: true } }, { name: "b", opts: { listContents: async () => ({ entries: [{ title: "Made up", level: 0, page: "77" }] }) } }];
		for (const { name, opts } of cases) {
			const { service } = contentsService(opts);
			const id = await addBook(service, writeCourseBook(`contents-text-${name}.pdf`));
			const { contents } = await (await service.buildContents(id)).json() as { contents: BookContents };
			assert.equal(contents.by, "text", name);
			assert.deepEqual(contents.entries.map((entry) => [entry.title, entry.page]), [["1 Groups", 3], ["1.1 Subgroups", 4], ["2 Rings", 5], ["2.1 Ideals", 6]], name);
		}
	});

	it("says why when there is no contents page", async () => {
		const { service, seen } = contentsService();
		const id = await addBook(service, writePdf("contents-none.pdf"));
		const res = await service.buildContents(id);
		assert.equal(res.status, 422);
		assert.match(((await res.json()) as { error: string }).error, /No contents page/);
		assert.equal(seen.length, 0, "no model call without a contents page");
		assert.equal((await service.buildContents("book_nope_00000000")).status, 404);
	});
});

describe("book service: the app's own copy of the PDF", () => {
	type Added = { book: { id: string; title: string; path: string; copied: boolean; sourcePath?: string; available: boolean }; existing: boolean };
	const copyOf = (id: string) => path.join(TMP_DATA, "books", id, "book.pdf");
	const bytesOf = (file: string) => new Uint8Array(fs.readFileSync(file));

	it("keeps a copy beside the record, and reads it wherever the original went", async () => {
		const { service } = setup();
		const file = writePdf("kept.pdf", "Kept in the app.");
		const { book } = await service.add({ path: file, copy: true }).json() as Added;
		assert.deepEqual([book.copied, book.sourcePath, book.title], [true, file, "kept"]);
		assert.equal(service.get(book.id)!.book.path, copyOf(book.id));
		assert.deepEqual(bytesOf(copyOf(book.id)), bytesOf(file));
		fs.rmSync(file);
		assert.equal(service.list().find((entry) => entry.id === book.id)!.available, true);
		assert.equal(service.file(book.id, new Request("http://local/file")).status, 200);
		// Removing the book removes its copy with it.
		assert.equal(service.remove(book.id), true);
		assert.equal(fs.existsSync(copyOf(book.id)), false);
	});

	it("only points at the file when asked not to copy", async () => {
		const { service } = setup();
		const file = writePdf("pointed.pdf", "Pointed at.");
		const { book } = await service.add({ path: file, copy: false }).json() as Added;
		assert.deepEqual([book.copied, book.path, book.sourcePath], [false, file, undefined]);
		assert.equal(fs.existsSync(copyOf(book.id)), false);
		fs.rmSync(file);
		assert.equal(service.list().find((entry) => entry.id === book.id)!.available, false);
	});

	it("recognises the same book by its origin, and a kept copy by its content", async () => {
		const { service } = setup();
		const file = writePdf("twice.pdf", "The same book twice.");
		const first = await service.add({ path: file, copy: true }).json() as Added;
		// The same file again, whatever is asked of it.
		assert.deepEqual([(await service.add({ path: file, copy: true }).json() as Added).existing, (await service.add({ path: file, copy: false }).json() as Added).book.id], [true, first.book.id]);
		// The same content under another name is the same book when a copy is kept…
		const twin = path.join(TMP_DATA, "twice (1).pdf");
		fs.copyFileSync(file, twin);
		const again = await service.add({ path: fs.realpathSync.native(twin), copy: true }).json() as Added;
		assert.deepEqual([again.existing, again.book.id], [true, first.book.id]);
		// …but a file the learner only wants pointed at is its own book.
		assert.equal((await service.add({ path: fs.realpathSync.native(twin), copy: false }).json() as Added).existing, false);
	});

	it("brings a pointed-at book into the app, and replaces a copy from a new file", async () => {
		const { service } = setup();
		const file = writePdf("adopted.pdf", "First edition.");
		const { book } = await service.add({ path: file, copy: false }).json() as Added;
		const adopted = await service.update(book.id, { copy: true }).json() as Added;
		assert.deepEqual([adopted.book.copied, adopted.book.sourcePath], [true, file]);
		fs.rmSync(file);
		assert.equal(service.get(book.id)!.available, true);
		// Locating a copied book at another file replaces the copy.
		const second = writePdf("adopted-2.pdf", "Second edition, with one more line of text.");
		const replaced = await service.update(book.id, { path: second }).json() as Added & { notice?: string };
		assert.match(replaced.notice ?? "", /differs/);
		assert.deepEqual([replaced.book.copied, replaced.book.sourcePath], [true, second]);
		assert.deepEqual(bytesOf(copyOf(book.id)), bytesOf(second));
		// A pointed-at book whose file is gone cannot be copied.
		const lost = writePdf("lost.pdf", "Lost.");
		const pointed = await service.add({ path: lost, copy: false }).json() as Added;
		fs.rmSync(lost);
		assert.equal(service.update(pointed.book.id, { copy: true }).status, 409);
	});

	it("receives a PDF from the browser in pieces", async () => {
		const { service } = setup();
		const source = bytesOf(writePdf("sent.pdf", "Sent by the browser, piece by piece."));
		const half = Math.floor(source.length / 2);
		const upload = { uploadId: "upload0001", name: "Lecture 3 - Rings.pdf", total: source.length };
		const first = service.upload({ ...upload, offset: 0 }, source.subarray(0, half));
		assert.deepEqual(await first.json(), { received: half });
		assert.equal(service.list().some((book) => book.title === "Lecture 3 - Rings"), false);
		const last = service.upload({ ...upload, offset: half }, source.subarray(half));
		assert.equal(last.status, 201);
		const { book, existing } = await last.json() as Added;
		assert.deepEqual([existing, book.title, book.copied, book.sourcePath], [false, "Lecture 3 - Rings", true, undefined]);
		assert.deepEqual(bytesOf(copyOf(book.id)), source);
		assert.equal(fs.existsSync(path.join(TMP_DATA, "books", ".uploads", "upload0001.part")), false);
		// The same file sent again is the same book.
		const repeat = await service.upload({ uploadId: "upload0002", name: "again.pdf", offset: 0, total: source.length }, source).json() as Added;
		assert.deepEqual([repeat.existing, repeat.book.id], [true, book.id]);
	});

	it("refuses pieces out of step, and a file that is not a PDF", async () => {
		const { service } = setup();
		const source = bytesOf(writePdf("steps.pdf", "Out of step."));
		assert.equal(service.upload({ uploadId: "upload0003", name: "steps.pdf", offset: 10, total: source.length }, source.subarray(10)).status, 409);
		assert.equal(service.upload({ uploadId: "upload0004", name: "steps.pdf", offset: 0, total: 4 }, source.subarray(0, 8)).status, 400);
		const text = new TextEncoder().encode("just some notes, not a PDF at all");
		const refused = service.upload({ uploadId: "upload0005", name: "notes.pdf", offset: 0, total: text.length }, text);
		assert.equal(refused.status, 400);
		assert.match((await refused.json() as { error: string }).error, /not a PDF/);
		assert.equal(fs.existsSync(path.join(TMP_DATA, "books", ".uploads", "upload0005.part")), false);
	});

	it("validates the copy flag and an upload's description", () => {
		assert.equal(core.parseBookAddInput({ path: "C:/a.pdf" }).copy, true);
		assert.equal(core.parseBookAddInput({ path: "C:/a.pdf", copy: false }).copy, false);
		assert.throws(() => core.parseBookAddInput({ path: "C:/a.pdf", copy: "yes" }), BookInputError);
		assert.deepEqual(core.parseBookUpdateInput({ copy: true }), { copy: true });
		assert.throws(() => core.parseBookUpdateInput({ copy: false }), BookInputError);
		const query = (values: Record<string, string>) => new URLSearchParams({ id: "upload0006", name: "a.pdf", offset: "0", total: "10", ...values });
		assert.deepEqual(core.parseBookUploadInput(query({})), { uploadId: "upload0006", name: "a.pdf", offset: 0, total: 10 });
		const refused: Record<string, string>[] = [{ id: "../x" }, { name: " " }, { offset: "-1" }, { offset: "10" }, { total: "0" }, { total: String(core.BOOK_UPLOAD_MAX_BYTES + 1) }, { courseId: "algebra" }];
		for (const bad of refused) {
			assert.throws(() => core.parseBookUploadInput(query(bad)), BookInputError, JSON.stringify(bad));
		}
	});
});

describe("browsing the computer for a PDF", () => {
	const root = path.join(TMP_DATA, "browse");
	const real = (target: string) => fs.realpathSync.native(target);
	fs.mkdirSync(path.join(root, "Lectures", "Week 1"), { recursive: true });
	fs.mkdirSync(path.join(root, ".hidden"), { recursive: true });
	fs.mkdirSync(path.join(root, "Private"), { recursive: true });
	fs.mkdirSync(path.join(root, "Desktop"), { recursive: true });
	for (const name of ["Lecture 10.pdf", "Lecture 2.PDF", "notes.txt", ".secret.pdf"]) fs.writeFileSync(path.join(root, name), "%PDF-1.4 fixture");
	const deps = (overrides: Partial<Parameters<typeof listPdfFolder>[1]> = {}) => ({
		// The guard of this test world: anything named Private is protected.
		resolvePath: (input: string) => { if (/Private/.test(input)) throw new Error("Access denied"); return real(input); },
		home: root, platform: process.platform, known: () => [path.join(real(root), "Lecture 2.PDF")], ...overrides,
	});

	it("lists a folder's subfolders and PDFs, and nothing else", () => {
		const listing = listPdfFolder(root, deps());
		assert.equal(listing.path, real(root));
		assert.equal(listing.parent, path.dirname(real(root)));
		// Hidden entries, other file types and protected folders are not offered.
		assert.deepEqual(listing.folders.map((folder) => folder.name), ["Desktop", "Lectures"]);
		// Slides sort by their number, whatever the case of the extension.
		assert.deepEqual(listing.files.map((file) => file.name), ["Lecture 2.PDF", "Lecture 10.pdf"]);
		assert.deepEqual(listing.files.map((file) => file.inLibrary), [true, false]);
		assert.equal(listing.files[0]!.size, 16);
		assert.equal(listing.truncated, false);
		assert.equal(listPdfFolder(path.join(root, "Lectures"), deps()).folders[0]!.path, path.join(real(root), "Lectures", "Week 1"));
	});

	it("starts from the usual places when no folder is named", () => {
		const listing = listPdfFolder(null, deps({ platform: "linux" }));
		assert.deepEqual([listing.path, listing.parent, listing.folders.length, listing.files.length], [null, null, 0, 0]);
		assert.deepEqual(listing.places.map((place) => place.name), ["Home", "Desktop", "/"]);
		assert.ok(browsePlaces({ home: path.join(root, "nowhere"), platform: "linux" }).every((place) => place.name === "/"));
	});

	it("says why a folder cannot be listed", () => {
		const message = (dir: string) => { try { listPdfFolder(dir, deps()); return null; } catch (err) { assert.ok(err instanceof BookBrowseError); return (err as Error).message; } };
		assert.match(message("relative/folder")!, /full path/);
		assert.match(message(path.join(root, "gone"))!, /no longer exists/);
		assert.match(message(path.join(root, "notes.txt"))!, /a file, not a folder/);
		assert.match(message(path.join(root, "Private"))!, /protected/);
	});
});

describe("book service: highlights", () => {
	it("marks, recolors and removes a region", async () => {
		const { service } = setup();
		const id = await addBook(service, writePdf("highlights.pdf"));
		const created = service.addHighlight(id, { page: 2, region: REGION, color: "yellow" });
		assert.equal(created.status, 201);
		const { highlight } = await created.json() as { highlight: { id: string; color: string; page: number } };
		assert.match(highlight.id, /^bh_/);
		assert.equal(highlight.page, 2);
		assert.deepEqual(service.get(id)!.book.highlights!.map((entry) => entry.color), ["yellow"]);
		assert.equal(service.list().find((book) => book.id === id)!.highlightCount, 1);
		// The same region in the same ink is the same highlight, not a second one.
		const repeated = service.addHighlight(id, { page: 2, region: REGION, color: "yellow" });
		assert.equal(repeated.status, 200);
		assert.equal((await repeated.json() as { highlight: { id: string } }).highlight.id, highlight.id);
		assert.equal(service.get(id)!.book.highlights!.length, 1);
		const recolored = await service.updateHighlight(id, highlight.id, "blue").json() as { highlight: { color: string } };
		assert.equal(recolored.highlight.color, "blue");
		assert.equal(service.get(id)!.book.highlights![0]!.color, "blue");
		assert.equal(service.deleteHighlight(id, highlight.id).status, 200);
		assert.deepEqual(service.get(id)!.book.highlights, []);
	});

	it("refuses unknown books and highlights, and malformed input", () => {
		const { service } = setup();
		assert.equal(service.addHighlight("book_x_00000000", { page: 1, region: REGION, color: "yellow" }).status, 404);
		assert.equal(service.updateHighlight("book_x_00000000", "bh_x_00000000", "blue").status, 404);
		assert.equal(service.deleteHighlight("book_x_00000000", "../x").status, 404);
		assert.deepEqual(core.parseBookHighlightInput({ page: 4, region: REGION }), { page: 4, region: REGION, color: "yellow" });
		assert.throws(() => core.parseBookHighlightInput({ page: 4, region: REGION, color: "orange" }), BookInputError);
		assert.throws(() => core.parseBookHighlightInput({ page: 0, region: REGION }), BookInputError);
		assert.throws(() => core.parseBookHighlightUpdate({}), BookInputError);
	});
});

describe("companion instructions", () => {
	it("compose the base, the shared appendix and the length rule", () => {
		const instructions = composeBookReaderInstructions();
		assert.match(instructions, /## Reading companion/);
		assert.match(instructions, /## What you can see/);
		assert.match(composeBookReaderInstructions({}, true), /## Looking things up in the book/);
		assert.doesNotMatch(composeBookReaderInstructions({}, true), /## What you can see/);
		assert.match(instructions, /## Voice/);
		assert.match(instructions, /## Formatting/);
		assert.ok(instructions.indexOf("## Reading companion") < instructions.indexOf("## Voice"));
		assert.ok(instructions.trimEnd().endsWith("separate parts."));
	});
});

describe("book progress: sections and exercises", () => {
	it("reads exercise headings as sheets and books print them, and leaves sentences alone", () => {
		const heading = core.exerciseHeading;
		assert.deepEqual(heading("Exercice 1 : Intérieur et Adhérence"), { label: "Exercice 1", title: "Intérieur et Adhérence" });
		assert.deepEqual(heading("## Exercice I.8.1 (Th´eor`eme de Morera (1889)). Soit f une fonction"), { label: "Exercice I.8.1", title: "Théorème de Morera (1889)" });
		assert.deepEqual(heading("Exercice II.7.3. D´eterminer les pˆoles et r´esidus"), { label: "Exercice II.7.3", title: "Déterminer les pôles et résidus" });
		assert.deepEqual(heading("**EXERCICE 4**"), { label: "Exercice 4", title: "" });
		assert.deepEqual(heading("Probl`eme 2 — Séries de Fourier"), { label: "Problème 2", title: "Séries de Fourier" });
		assert.deepEqual(heading("Exercise 2.4. Show that every compact metric space is complete."), { label: "Exercise 2.4", title: "Show that every compact metric space is complete" });
		assert.deepEqual(heading("Ex. 5 ⋆⋆ Calculer"), { label: "Ex. 5", title: "Calculer" });
		for (const line of ["exercice 3 montre que f est continue", "Exercice 3, on a vu que", "Exercice 3 (suite)", "Exercices", "Exemple 2.1", "Ex 4", "Exercice Intérieur"]) {
			assert.equal(heading(line), null, line);
		}
		assert.equal(core.exerciseLabelKey("Exercice II.7.3"), "exercice_2_7_3");
		assert.equal(core.exerciseLabelKey("Exercice 2.7.3"), "exercice_2_7_3");
		assert.equal(core.exerciseNumber("Exercice I.2.4"), "I.2.4");
	});

	it("lists a text's exercises once each, skipping the contents and the solutions of those already listed", () => {
		const pages = [
			"Sommaire\n1 Espaces métriques 3\n2 Exercices 5\n3 Corrigés 9",
			"Exercice 1 : Intérieur\nSoit A une partie.\nExercice 2.\nMontrer que la suite converge.\nExercice 2. (repeated on the page)",
			"Correction.\nExercice 1. Soit x dans A.\nExercice 2. On écrit",
			"Partiel 2025\nExercice 1. Soit f continue.",
		];
		assert.deepEqual(core.findExercises(pages).map((found) => [found.id, found.label, found.title, found.page]), [
			["x-exercice_1-1", "Exercice 1", "Intérieur", 2],
			["x-exercice_2-1", "Exercice 2", "Montrer que la suite converge.", 2],
			// Both solved: the third paper's Exercice 1 is a new exercise.
			["x-exercice_1-2", "Exercice 1", "Soit f continue", 4],
		]);
	});

	it("keys sections by their place in the contents, and ticks a part with its sections", () => {
		const entries = [
			{ title: "Chapitre I — Fonctions holomorphes", depth: 0, label: "", page: 3 },
			{ title: "Définitions", depth: 1, label: "", page: 3 },
			{ title: "Exercices", depth: 1, label: "", page: 7 },
			{ title: "Chapitre II", depth: 0, label: "", page: 11 },
			{ title: "Exercices", depth: 1, label: "", page: 15 },
		];
		const keys = core.sectionKeys(entries);
		assert.deepEqual(keys, ["/chapitreifonctionsholomorphes", "/chapitreifonctionsholomorphes/definitions", "/chapitreifonctionsholomorphes/exercices", "/chapitreii", "/chapitreii/exercices"]);
		assert.deepEqual(core.sectionKeys([{ title: "Exercices", depth: 0 }, { title: "Exercices", depth: 0 }]), ["/exercices", "/exercices#2"]);
		// Ticking a chapter ticks its sections; the last section of a part ticks the part.
		let done = core.toggleSection(entries, [], 0);
		assert.deepEqual(done, keys.slice(0, 3));
		done = core.toggleSection(entries, done, 4);
		assert.deepEqual(done, keys);
		// Unticking a section unticks the part above it, not its other sections.
		done = core.toggleSection(entries, done, 1);
		assert.deepEqual(done, [keys[2], keys[3], keys[4]]);
		// By pages: chapter II runs from page 11 to the end (page 20): 10 of the 18 pages from page 3.
		const progress = core.sectionProgress(entries, core.toggleSection(entries, [], 3), 20);
		assert.equal(progress.done, 2);
		assert.equal(progress.total, 5);
		assert.equal(Math.round((progress.read ?? 0) * 18), 10);
		// Without pages, the share of entries.
		assert.equal(core.sectionProgress(entries.map(({ page, ...rest }) => { void page; return rest; }), [keys[0]!]).read, 1 / 5);
		assert.equal(core.sectionAtPage(entries, 8), 0);
		assert.equal(core.sectionAtPage(entries, 2), null);
	});

	it("merges a new search over the learner's marks", () => {
		const found = [{ id: "x-exercice_1-1", label: "Exercice 1", title: "A", page: 1 }, { id: "x-exercice_2-1", label: "Exercice 2", title: "B", page: 2 }];
		const previous = [
			{ id: "x-exercice_1-1", label: "Exercice 1", title: "old", page: 1, status: "done" as const },
			{ id: "x-exercice_9-1", label: "Exercice 9", title: "", page: 5, status: "review" as const },
			{ id: "x-exercice_8-1", label: "Exercice 8", title: "", page: 5, status: "todo" as const },
			{ id: "bx_abc_12345678", label: "Exo du cours", title: "", page: 2, status: "todo" as const, added: true as const },
		];
		assert.deepEqual(core.mergeExercises(previous, found, ["x-exercice_2-1"]).map((exercise) => [exercise.id, exercise.status, exercise.title]), [
			["x-exercice_1-1", "done", "A"],
			["bx_abc_12345678", "todo", ""],
			["x-exercice_9-1", "review", ""],
		]);
		assert.deepEqual(core.parseBookExerciseInput({ label: "  Exercice   12 ", page: 3 }), { label: "Exercice 12", page: 3 });
		assert.throws(() => core.parseBookExerciseInput({ label: " ", page: 3 }), BookInputError);
		assert.throws(() => core.parseBookExerciseUpdate({ status: "finished" }), BookInputError);
		assert.throws(() => core.parseBookSectionsUpdate({ sections: ["no-slash"] }), BookInputError);
		assert.equal(core.nextExerciseStatus("todo"), "done");
		assert.equal(core.nextExerciseStatus("done"), "review");
		assert.equal(core.nextExerciseStatus("review"), "todo");
	});

	const sheet = (): TinyPage[] => [
		{ runs: [
			{ text: "Feuille de TD 1", x: 72, y: 720, size: 16 },
			{ text: "Exercice 1 : Interieur et adherence", x: 72, y: 680 },
			{ text: "Soit A une partie de R.", x: 72, y: 660 },
			{ text: "Exercice 2 : Suites", x: 72, y: 620 },
			{ text: "Montrer que la suite converge.", x: 72, y: 600 },
		] },
		{ runs: [
			{ text: "Exercice 3.", x: 72, y: 700 },
			{ text: "Calculer l'integrale.", x: 72, y: 680 },
		] },
	];
	function progressService(outline: BookContents["entries"] = []) {
		const faux = createFauxCore({});
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		let outlineReads = 0;
		const service = createBookService({
			bookStore, engineFor: async () => engine, instructions: () => "", resolvePath: (input) => fs.realpathSync.native(input),
			readOutline: async () => { outlineReads++; return outline; },
		});
		return { service, outlineReads: () => outlineReads };
	}
	const writeSheet = (name: string): string => {
		const file = path.join(TMP_DATA, name);
		fs.writeFileSync(file, tinyPdf(sheet()));
		return fs.realpathSync.native(file);
	};
	type Detail = { progress: import("../src/core/index.ts").BookProgress; sections: BookContents["entries"] };

	it("finds a sheet's exercises the first time, marks them, and keeps the marks through a new search", async () => {
		const { service, outlineReads } = progressService();
		const id = await addBook(service, writeSheet("progress-sheet.pdf"));
		const first = await (await service.progress(id)).json() as Detail;
		assert.deepEqual(first.progress.exercises.map((exercise) => [exercise.label, exercise.title, exercise.page, exercise.status]), [
			["Exercice 1", "Interieur et adherence", 1, "todo"],
			["Exercice 2", "Suites", 1, "todo"],
			["Exercice 3", "Calculer l'integrale.", 2, "todo"],
		]);
		assert.deepEqual(first.sections, []);
		await service.progress(id);
		assert.equal(outlineReads(), 1, "read once");

		assert.equal(service.markExercise(id, "x-exercice_1-1", "done").status, 200);
		assert.equal(service.markExercise(id, "x-exercice_2-1", "review").status, 200);
		assert.equal(service.markExercise(id, "x-exercice_7-1", "done").status, 404);
		const added = await service.addExercise(id, { label: "Exo bonus", page: 2 }).json() as { progress: Detail["progress"] };
		assert.deepEqual(added.progress.exercises.map((exercise) => exercise.label), ["Exercice 1", "Exercice 2", "Exercice 3", "Exo bonus"]);
		assert.equal(service.removeExercise(id, "x-exercice_3-1").status, 200);

		const again = await (await service.progress(id, { findAgain: true })).json() as Detail;
		assert.deepEqual(again.progress.exercises.map((exercise) => [exercise.label, exercise.status]), [["Exercice 1", "done"], ["Exercice 2", "review"], ["Exo bonus", "todo"]]);
		assert.deepEqual(again.progress.dismissed, ["x-exercice_3-1"]);
		assert.equal(outlineReads(), 2);

		const summary = service.list().find((book) => book.id === id)!;
		assert.deepEqual(summary.progress, { sectionsDone: 0, sectionsTotal: 0, exercisesDone: 2, exercisesToReview: 1, exercisesTotal: 3 });
		assert.equal((await service.progress("book_nope_00000000")).status, 404);
		assert.equal(service.addExercise(id, { label: "Far away", page: 99 }).status, 200, "the page count is not known until the reader reports it");
	});

	it("counts a book's reading over its bookmarks, by pages", async () => {
		const outline = [
			{ title: "Chapter 1", depth: 0, label: "", page: 1 },
			{ title: "Chapter 2", depth: 0, label: "", page: 2 },
		];
		const { service } = progressService(outline);
		const id = await addBook(service, writeSheet("progress-book.pdf"));
		const { sections } = await (await service.progress(id)).json() as Detail;
		assert.deepEqual(sections, outline);
		const keys = core.sectionKeys(outline);
		assert.equal(service.setSections(id, [keys[1]!]).status, 200);
		service.update(id, { pageCount: 2 });
		const summary = service.list().find((book) => book.id === id)!;
		assert.equal(summary.progress.read, 0.5);
		assert.equal(summary.progress.sectionsDone, 1);
		assert.equal(summary.progress.sectionsTotal, 2);
	});
});

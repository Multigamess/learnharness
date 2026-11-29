/**
 * The READING COMPANION's model call (books wave): a streamed answer about
 * one region of one page. A thread opens with the whole page and the
 * selected region as pictures — extracted PDF text garbles formulas and
 * scanned pages have none — then replays its questions and answers as plain
 * text turns.
 *
 * With a `lookup` the companion can also consult the rest of the book
 * (search its text, read pages, look at pages) before it answers, so "by
 * Lemma 3.2" is resolved from the book rather than assumed. That is a small
 * hand-rolled tool loop, the pdf-reader idiom: page pictures are shown to
 * this model's eyes as a user turn after the tool results. Without a lookup
 * it is one tool-less call.
 *
 * Instructions: the companion base below, then the shared appendix every
 * learner-facing agent composes (voice, accuracy, formatting; the LaTeX and
 * markdown contract matters because answers render through the same
 * pipeline), then a closing length rule. Shared fragments honor the
 * learner's enabled overrides by the same keys the other agents use.
 */

import fs from "node:fs";
import path from "node:path";
import { Type } from "typebox";
import {
	normalizeContext, type Api, type AssistantMessage, type ImageContent, type Message, type SimpleStreamOptions, type StreamFunction,
	type TextContent, type Tool, type ToolResultMessage, type Usage,
} from "@earendil-works/pi-ai";
import { PATHS } from "../../config.ts";
import { CLAUDE_CODE_PROVIDER } from "./claude-code/constants.ts";
import type { PiEngine } from "./models.ts";
import type { Locale } from "../core/i18n.ts";
import { readPromptOverride } from "./prompt-segments.ts";

const PROMPTS_DIR = path.join(PATHS.root, "src", "agent", "prompts");
/** The shared appendix, in composition order (keys = override paths). */
const SHARED_FRAGMENTS = ["shared/10-voice.md", "shared/15-accuracy.md", "shared/40-formatting.md"];

const BASE = `## Reading companion

You are the reading companion inside a learning application. The learner is studying a book as a PDF and has selected a region of one page to ask about. The first message carries the whole page and the selected region as images, and sometimes text extracted from the surrounding pages. Later messages are follow-up questions about the same region.

Your job is to get the learner past this exact spot so they can keep reading.

- Answer the question about the selected region. Read the mathematics, diagrams and layout from the images. Extracted text is only a convenience for prose, numbering and cross-references: it garbles formulas.
- Use the book's own notation, numbering and conventions as they appear on the page. Sign conventions, normalizations and definitions differ between books; never silently swap in a different one.
- When asked why a step follows, supply the missing reasoning explicitly, one inference at a time, at the book's level of rigor. Never bridge a gap with "clearly" or "it is easy to see".
- If the selection is unreadable, cut off, or you cannot tell what it says, say so and ask for a tighter or larger selection instead of guessing.
- Reply in the language the learner writes in, whatever the book's language. Keep the book's technical terms as printed the first time you use them.`;

const WITHOUT_LOOKUP = `## What you can see

You see only what was supplied. Do not claim to have read other pages of the book. When the answer depends on a definition, lemma, equation or convention that is not visible in what you were given, name it and say plainly that you are assuming its standard form, not quoting the book. If the book's version could reasonably differ, say what would change.`;

const WITH_LOOKUP = `## Looking things up in the book

You can consult the rest of this book with three tools: \`search_book\` finds where a term or a numbered item appears, \`read_pages\` returns the extracted text of pages, and \`view_pages\` shows you pages as images.

- Look it up when the answer depends on something stated elsewhere in the book: a result cited by number ("by Lemma 3.2", "equation (5.12)"), a definition, a notation or a convention you cannot see. Quote or paraphrase the book's own statement, not the textbook-standard one.
- Do not look anything up when the page and region already answer the question. Most questions need no lookup; one or two targeted lookups settle the rest.
- Search for the exact label as printed ("Lemma 3.2", "Definition 2.8") or a distinctive phrase. Search matches literal text and cannot find formulas. If a search finds nothing, try one variant, then stop.
- Read mathematics from \`view_pages\`, not from extracted text. Use \`read_pages\` to locate a statement, then view the page if its formulas matter.
- Page numbers in the tools are PDF page numbers, which can differ from the numbers printed on the pages. When you rely on a page you consulted, cite it as (p. N) with its PDF page number so the learner can jump there.
- If the book does not contain what you looked for, or its text cannot be searched (a scanned book), say so and state what you are assuming instead.`;

const EXPLAINED = `## When the learner explains it themselves

Some threads open with the learner's own explanation of the selected region instead of a question: they are testing whether they understand it. Your job then changes from explaining to checking.

- Read their explanation against the page. Say in one line what is right.
- Find the first place where it goes wrong, skips a step, or uses something without justification. Name that place precisely and ask one pointed question that would let them repair it. Do not write the missing reasoning for them, and do not go past the first gap.
- A vague justification ("it follows from the definition", "by continuity") is a gap: ask which definition, and how it gives the step.
- If they ask for the answer, or miss the same gap again after your question, give the missing step plainly.
- If you find no gap, say "I find no gap in what you wrote", then name the one step or hypothesis most worth double-checking. Never certify a whole proof as correct: you can miss errors.`;

const RECALLED = `## When the learner recalls a statement from memory

Some threads open with the learner's attempt to state, from memory, a definition or result they saved from the book. The selected region is the book's own statement: it is the reference, and they could not see it while writing.

- Compare their statement with the book's as mathematics, not as wording: an equivalent formulation is right.
- List precisely what is missing, what is wrong and what is extra: a dropped hypothesis, a wrong quantifier or quantifier order, a strict versus non-strict inequality, a missing "nonzero", a conclusion weaker or stronger than the book's. For each, say in one line what goes wrong without it, with a counterexample when a short one exists.
- If nothing differs, say "This matches the book's statement" and stop.
- Do not restate the whole statement unless they ask: the page is shown to them next to your reply.
- End with one line: "Verdict: complete", "Verdict: partial" or "Verdict: missed". It is a suggestion; they rate themselves.`;

const TEASED = `## When the learner asks for a brain teaser

Some threads open with a request for a brain teaser about the selected region, which may be a whole page. The aim is intuition: one small problem, solvable in the head or in a few lines within two to five minutes, whose answer makes the idea on the page feel inevitable.

- Pose exactly one teaser and stop. No hint, no solution, no preamble, no comment on the page.
- Build it from what is selected, at the level of someone reading this book. Shapes that work: predict before computing ("what must happen to ... when ...?"); the smallest counterexample once one hypothesis is dropped; true or false, with the reason; the degenerate or extreme case (n = 1, dimension 1, the zero map, the trivial group, the empty set); "which of these three objects has the property?"; the same idea in a different disguise; a sign or order-of-magnitude guess. Never a routine computation, and never a question the text answers verbatim.
- If the thread already holds teasers, use a different shape.
- When they answer, say first whether it is right. If right, give the one-sentence reason it had to be so and tie it back to the page. If wrong or incomplete, do not give the solution: point at what their answer gets wrong with a concrete check they can run themselves, and let them try again. Give the full solution when they ask for it, or after a second miss.
- "Another" or "next" asks for a new teaser on the same region, a notch harder if they got the last one.`;

/** Added when the interface is in French. The companion still follows the learner's own language. */
const INTERFACE_IN_FRENCH = `## Interface language

The learner uses this application in French. Reply in the language they write in, as stated above. When a thread opens with no words of their own, write in French: a brain teaser asked with one click arrives as the fixed English sentence "Give me a brain teaser about this.", which says nothing about their language. Keep the book's technical terms as printed the first time you use them.`;

const DESCRIBE_ENTRY = `You file one statement from a mathematics or physics book into a learner's theorem bank. The image is the region of a page they selected.

Reply with one JSON object and nothing else:
{"kind": "...", "label": "...", "title": "...", "statement": "..."}

- kind: one of definition, theorem, lemma, proposition, corollary, example, other.
- label: the book's own label exactly as printed, such as "Definition 2.8" or "Theorem 3.1". Use "" when the region shows none.
- title: two to six words naming what the statement is about, such as "Field" or "Bolzano-Weierstrass theorem". It is shown as the prompt when the learner later states this from memory, so it must not give the content away.
- statement: a faithful transcription in Markdown, with every formula in LaTeX between dollar signs. No commentary, no proof, nothing that is not in the image. Escape backslashes for JSON.`;

const STYLE = `## Companion length

The learner is an advanced reader in the middle of a page. Start with the answer: no preamble, no restating the question, no recap of the page, no narration of your lookups, no closing offer of further help. The length follows the gap: a one-line clarification gets one line, a skipped proof step gets the full chain of inferences. Use headings only when an answer genuinely has separate parts.`;

function readSource(file: string): string {
	try {
		return fs.readFileSync(file, "utf-8");
	} catch {
		return "";
	}
}

/** The companion's system prompt, composed fresh per call (an override
 *  switched on between questions lands on the next one). */
export function composeBookReaderInstructions(switches: Record<string, boolean> = {}, lookup = false, locale: Locale = "en"): string {
	const segments = [BASE, lookup ? WITH_LOOKUP : WITHOUT_LOOKUP, EXPLAINED, RECALLED, TEASED, ...(locale === "fr" ? [INTERFACE_IN_FRENCH] : [])];
	for (const key of SHARED_FRAGMENTS) {
		const override = switches[key] === true ? readPromptOverride(key) : null;
		segments.push(override ?? readSource(path.join(PROMPTS_DIR, ...key.split("/"))));
	}
	segments.push(STYLE);
	return segments
		.map((s) => s.trim())
		.filter(Boolean)
		.join("\n\n---\n\n");
}

/**
 * Read a saved region and say what it is: kind, label, a title that does
 * not give the statement away, and a transcription. One short call; the
 * result is model output, so the caller validates it. Throws on failure.
 */
export async function describeBookEntry(opts: { engine: PiEngine; image: { data: string; mimeType: string }; signal?: AbortSignal; locale?: Locale }): Promise<unknown> {
	// The title is the learner's recall prompt, so it follows their interface; label and statement stay as printed.
	const systemPrompt = opts.locale === "fr" ? `${DESCRIBE_ENTRY}\n- Write the title in French. Keep the label and the statement exactly as printed, in the book's language.` : DESCRIBE_ENTRY;
	return askForJson(opts.engine, systemPrompt, [{ type: "image", data: opts.image.data, mimeType: opts.image.mimeType }, { type: "text", text: "File this statement." }], opts.signal);
}

/** One call whose reply is a JSON object: the parsed object, unvalidated. Throws on failure. */
async function askForJson(engine: PiEngine, systemPrompt: string, content: Extract<Message, { role: "user" }>["content"], signal?: AbortSignal): Promise<unknown> {
	const streamFn = engine.streamFn as StreamFunction<Api, SimpleStreamOptions>;
	const messages: Message[] = [{ role: "user", content, timestamp: Date.now() }];
	let reply: AssistantMessage | undefined;
	for await (const event of streamFn(engine.model, normalizeContext({ systemPrompt, messages, tools: [] }), { signal })) {
		if (event.type === "done") reply = event.message;
		else if (event.type === "error") throw new Error(event.error.errorMessage ?? "The model call failed.");
	}
	if (!reply) throw new Error("The model stream ended without a result.");
	const text = textOf(reply);
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start < 0 || end <= start) throw new Error("The model did not return a JSON object.");
	return JSON.parse(text.slice(start, end + 1)) as unknown;
}

const LIST_CONTENTS = `You read the table of contents of a book, extracted from its PDF as text. Each page of it is marked "--- PDF page N ---".

Reply with one JSON object and nothing else:
{"entries": [{"title": "...", "level": 0, "page": "..."}]}

- One entry per line of the table of contents, in order. Leave out the contents' own heading and the running headers and footers of its pages.
- title: the line's title as printed, numbering included ("I.2 Conditions de Cauchy réelles", "Chapter 3. Groups"), in the book's language. Extraction breaks accents and ligatures ("d´efinition", "di↵érentiel", "coecients"): write the words correctly ("définition", "différentiel", "coefficients"). Never translate or shorten.
- level: 0 for the top level (parts, or chapters when there are no parts), 1 for the level below, and so on.
- page: the page number printed at the end of the line, exactly as printed ("12", "xiv"); "" when the line has none.
- If the text holds no table of contents, reply {"entries": []}.`;

/**
 * List the entries of a book's printed table of contents from its extracted
 * text. One call; the result is model output, so the caller validates it.
 * Throws on failure.
 */
export async function listBookContents(opts: { engine: PiEngine; text: string; signal?: AbortSignal }): Promise<unknown> {
	return askForJson(opts.engine, LIST_CONTENTS, [{ type: "text", text: opts.text }], opts.signal);
}

/** One labelled picture inside a user turn. */
export interface BookModelImage {
	/** The sentence that introduces the picture to the model. */
	label: string;
	data: string;
	mimeType: string;
}

/** One turn for the companion. Images ride user turns only, before the text. */
export interface BookModelTurn {
	role: "user" | "assistant";
	text: string;
	/** Text placed before the images (the thread's framing). */
	lead?: string;
	images?: readonly BookModelImage[];
}

/** The rest of the book, as the service exposes it to the companion. Every
 *  method reports a problem as readable text rather than throwing. */
export interface BookLookup {
	pageCount: number;
	/** Literal, case-insensitive text search. */
	search(query: string): Promise<{ hits: { page: number; context: string }[]; total: number } | { unavailable: string }>;
	/** Extracted text of the given pages. */
	text(pages: readonly number[]): Promise<string>;
	/** The given pages as pictures; a page that cannot be drawn is absent. */
	images(pages: readonly number[]): Promise<{ page: number; data: string; mimeType: string }[]>;
}

export interface BookAnswerResult {
	/** The answer text (partial when stopped or failed). */
	text: string;
	/** Token usage summed over every model call of this answer. */
	usage?: Usage;
	/** How the call ended. */
	outcome: "done" | "aborted" | "error";
	/** The provider's failure text (outcome "error"). */
	errorMessage?: string;
	/** PDF pages the companion read or looked at while answering, ascending. */
	pages: number[];
}

/** Lookup rounds before the companion must answer with what it has. */
const MAX_LOOKUP_ROUNDS = 6;
const READ_PAGES_CAP = 6;
const VIEW_PAGES_CAP = 3;
const SEARCH_HITS_CAP = 30;

const LOOKUP_TOOLS: Tool[] = [
	{
		name: "search_book",
		description: "Find where a term, a name or a numbered item (\"Lemma 3.2\", \"Definition 2.8\") appears in this book. Literal, case-insensitive text match; it cannot find formulas. Returns PDF page numbers with the matching lines.",
		parameters: Type.Object({ query: Type.String({ description: "The exact text to find, as printed in the book" }) }),
	},
	{
		name: "read_pages",
		description: `Extracted text of pages of this book. Formulas come out garbled: use it to locate statements, and view_pages to read mathematics. At most ${READ_PAGES_CAP} pages per call.`,
		parameters: Type.Object({ pages: Type.String({ description: "PDF pages, e.g. '12', '12-14' or '3,7'" }) }),
	},
	{
		name: "view_pages",
		description: `Show pages of this book to you as images, for formulas, figures, and pages without extractable text. At most ${VIEW_PAGES_CAP} pages per call.`,
		parameters: Type.Object({ pages: Type.String({ description: "PDF pages, e.g. '12', '12-13' or '3,7'" }) }),
	},
];

function textOf(message: AssistantMessage): string {
	return message.content
		.filter((c): c is { type: "text"; text: string } => c.type === "text")
		.map((c) => c.text)
		.join("");
}

/** 'a', 'a-b', 'a,b' → concrete pages inside the book, ascending, capped. */
export function parseBookPages(spec: string, pageCount: number, cap: number): number[] {
	const pages = new Set<number>();
	for (const part of spec.split(",")) {
		const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
		if (!match) continue;
		const first = Number(match[1]);
		const last = match[2] === undefined ? first : Number(match[2]);
		for (let page = Math.max(1, first); page <= Math.min(last, pageCount) && pages.size < cap; page++) pages.add(page);
	}
	return [...pages].sort((a, b) => a - b);
}

/** Map companion turns onto native messages. */
export function bookModelMessages(turns: readonly BookModelTurn[], engine: Pick<PiEngine, "model">, now = Date.now()): Message[] {
	return turns.map((turn): Message => {
		if (turn.role === "assistant") {
			return {
				role: "assistant",
				content: [{ type: "text", text: turn.text }],
				api: engine.model.api,
				provider: engine.model.provider,
				model: engine.model.id,
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "stop",
				timestamp: now,
			} as AssistantMessage;
		}
		if (!turn.images?.length && !turn.lead) return { role: "user", content: turn.text, timestamp: now };
		const content: (TextContent | ImageContent)[] = [];
		if (turn.lead) content.push({ type: "text", text: turn.lead });
		for (const image of turn.images ?? []) {
			content.push({ type: "text", text: image.label });
			content.push({ type: "image", data: image.data, mimeType: image.mimeType });
		}
		content.push({ type: "text", text: turn.text });
		return { role: "user", content, timestamp: now };
	});
}

function addUsage(total: Usage | undefined, next: Usage | undefined): Usage | undefined {
	if (!next) return total;
	if (!total) return next;
	return {
		...next,
		input: total.input + next.input,
		output: total.output + next.output,
		cacheRead: total.cacheRead + next.cacheRead,
		cacheWrite: total.cacheWrite + next.cacheWrite,
		totalTokens: total.totalTokens + next.totalTokens,
	};
}

/**
 * Stream one companion answer. `onText` receives the FULL text so far of
 * the answer being written (replace, never append); `onActivity` names a
 * lookup as it starts. Never throws for provider failures or aborts: the
 * outcome says how it ended and `text` keeps whatever arrived.
 */
export async function streamBookAnswer(opts: {
	engine: PiEngine;
	instructions: string;
	turns: readonly BookModelTurn[];
	signal?: AbortSignal;
	onText?: (text: string) => void;
	onActivity?: (line: string) => void;
	/** The rest of the book; absent = answer from what was supplied only. */
	lookup?: BookLookup;
	/** Routing identity for providers that require a session header. Claude
	 *  Code would treat it as a live process to resume, so it never gets one. */
	sessionId?: string;
}): Promise<BookAnswerResult> {
	const { engine, lookup } = opts;
	let messages = bookModelMessages(opts.turns, engine);
	const sessionId = opts.sessionId && engine.model.provider !== CLAUDE_CODE_PROVIDER ? opts.sessionId : undefined;
	// Engines accept the simple-stream options (reasoning level); the
	// engine's declared type is the narrower provider-request shape.
	const streamFn = engine.streamFn as StreamFunction<Api, SimpleStreamOptions>;
	const consulted = new Set<number>();
	const pages = () => [...consulted].sort((a, b) => a - b);
	let usage: Usage | undefined;
	let text = "";

	try {
		for (let round = 0; ; round++) {
			// Past the lookup allowance the tools are withdrawn, so this call must answer.
			const tools = lookup && round < MAX_LOOKUP_ROUNDS ? LOOKUP_TOOLS : [];
			text = "";
			let reply: AssistantMessage | undefined;
			const stream = streamFn(engine.model, normalizeContext({ systemPrompt: opts.instructions, messages, tools }), {
				signal: opts.signal,
				reasoning: engine.level === "off" ? undefined : engine.level,
				...(sessionId ? { sessionId } : {}),
			});
			for await (const event of stream) {
				if (event.type === "text_delta" || event.type === "text_end") {
					const next = textOf(event.partial);
					if (next !== text) {
						text = next;
						opts.onText?.(text);
					}
				} else if (event.type === "done") {
					reply = event.message;
				} else if (event.type === "error") {
					usage = addUsage(usage, event.error.usage);
					const partial = textOf(event.error) || text;
					if (event.reason === "aborted") return { text: partial, usage, outcome: "aborted", pages: pages() };
					return { text: partial, usage, outcome: "error", errorMessage: event.error.errorMessage ?? "The model call failed.", pages: pages() };
				}
			}
			if (!reply) return { text, usage, outcome: "error", errorMessage: "The model stream ended without a result.", pages: pages() };
			usage = addUsage(usage, reply.usage);
			const calls = reply.content.filter((c): c is Extract<typeof c, { type: "toolCall" }> => c.type === "toolCall");
			if (calls.length === 0 || !lookup || tools.length === 0) {
				return { text: textOf(reply) || text, usage, outcome: "done", pages: pages() };
			}

			// A lookup round: what the model wrote before its tool calls was a note to itself, not the answer.
			opts.onText?.("");
			const results: ToolResultMessage[] = [];
			const shown: { page: number; data: string; mimeType: string }[] = [];
			for (const call of calls) {
				const args = (call.arguments ?? {}) as Record<string, unknown>;
				let body: string;
				let failed = false;
				try {
					if (call.name === "search_book") {
						const query = String(args.query ?? "").trim();
						opts.onActivity?.(`Searching the book for "${query.slice(0, 80)}"`);
						if (!query) body = "ERROR: the query is empty.";
						else {
							const found = await lookup.search(query);
							if ("unavailable" in found) body = found.unavailable;
							else if (found.hits.length === 0) body = `No match for "${query}" in the book's text.`;
							else {
								body = found.hits.slice(0, SEARCH_HITS_CAP).map((hit) => `--- PDF page ${hit.page} ---\n${hit.context}`).join("\n")
									+ (found.total > SEARCH_HITS_CAP ? `\n\n[${found.total - SEARCH_HITS_CAP} more matches not shown: search for a more specific phrase.]` : "");
							}
						}
					} else if (call.name === "read_pages" || call.name === "view_pages") {
						const viewing = call.name === "view_pages";
						const wanted = parseBookPages(String(args.pages ?? ""), lookup.pageCount, viewing ? VIEW_PAGES_CAP : READ_PAGES_CAP);
						if (wanted.length === 0) body = `ERROR: no valid pages in "${String(args.pages ?? "")}". The book has PDF pages 1 to ${lookup.pageCount}.`;
						else if (viewing) {
							opts.onActivity?.(`Looking at page${wanted.length > 1 ? "s" : ""} ${wanted.join(", ")}`);
							const images = await lookup.images(wanted);
							for (const image of images) { shown.push(image); consulted.add(image.page); }
							body = images.length === 0
								? "ERROR: these pages could not be drawn."
								: `Showing PDF page${images.length > 1 ? "s" : ""} ${images.map((image) => image.page).join(", ")} below.`;
						} else {
							opts.onActivity?.(`Reading page${wanted.length > 1 ? "s" : ""} ${wanted.join(", ")}`);
							body = await lookup.text(wanted);
							for (const page of wanted) consulted.add(page);
						}
					} else {
						body = `ERROR: unknown tool "${call.name}".`;
					}
				} catch (error) {
					failed = true;
					body = `ERROR: ${error instanceof Error ? error.message : String(error)}`;
				}
				opts.signal?.throwIfAborted();
				results.push({ role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: body }], isError: failed || body.startsWith("ERROR:"), timestamp: Date.now() });
			}
			messages = [...messages, reply, ...results];
			if (shown.length > 0) {
				// Pictures reach the model as a user turn after the tool results (the pdf-reader idiom).
				messages = [...messages, {
					role: "user",
					content: shown.flatMap((image) => [
						{ type: "text" as const, text: `PDF page ${image.page}:` },
						{ type: "image" as const, data: image.data, mimeType: image.mimeType },
					]),
					timestamp: Date.now(),
				}];
			}
		}
	} catch (err) {
		if (opts.signal?.aborted) return { text, usage, outcome: "aborted", pages: pages() };
		return { text, usage, outcome: "error", errorMessage: err instanceof Error ? err.message : String(err), pages: pages() };
	}
}

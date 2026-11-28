/**
 * Ask about a region of a page.
 *
 * POST → { page, region, crop, pageImage?, context?, text } opens a thread
 *        on a freshly selected region; { threadId, text } asks a follow-up;
 *        { threadId, retry: true } re-answers a failed last answer.
 *        Streams NDJSON (src/server/books.ts documents the wire); refusals
 *        are ordinary JSON errors (400/404/409/503).
 */
import { BookInputError, parseBookAskInput } from "@/src/core";
import { books } from "@/src/server";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	let input;
	try {
		input = parseBookAskInput(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof BookInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	return books.ask(id, input);
}

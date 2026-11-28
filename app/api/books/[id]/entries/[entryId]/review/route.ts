/** POST → { rating, threadId? }: the learner's verdict on a recall; reschedules the entry. */
import { BookInputError, parseBookEntryReview } from "@/src/core";
import { books } from "@/src/server";

export async function POST(request: Request, ctx: { params: Promise<{ id: string; entryId: string }> }): Promise<Response> {
	const { id, entryId } = await ctx.params;
	let input;
	try {
		input = parseBookEntryReview(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof BookInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	return books.reviewEntry(id, entryId, input);
}

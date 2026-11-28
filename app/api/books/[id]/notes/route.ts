/**
 * The learner's remarks on a book.
 *
 * POST → pin a new, empty note to a region: { page, region }. Answers { note }.
 */
import { BookInputError, parseBookNoteInput } from "@/src/core";
import { books } from "@/src/server";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	let input;
	try {
		input = parseBookNoteInput(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof BookInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	return books.addNote(id, input);
}

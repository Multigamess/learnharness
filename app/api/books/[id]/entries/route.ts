/**
 * The book's theorem bank.
 *
 * POST → save a region of a page: { page, region, crop, pageImage? }. The
 *        model titles and transcribes it when one is configured; otherwise
 *        the entry is saved untitled. Answers { entry, described }.
 */
import { BookInputError, parseBookEntryInput } from "@/src/core";
import { books } from "@/src/server";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	let input;
	try {
		input = parseBookEntryInput(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof BookInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	return books.addEntry(id, input);
}

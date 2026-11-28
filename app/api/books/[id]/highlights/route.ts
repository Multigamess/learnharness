/** POST → highlight a region of a page: { page, region, color? }. */
import { BookInputError, parseBookHighlightInput } from "@/src/core";
import { books } from "@/src/server";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	let input;
	try {
		input = parseBookHighlightInput(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof BookInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	return books.addHighlight(id, input);
}

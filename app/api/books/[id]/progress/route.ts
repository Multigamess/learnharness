/**
 * A book's progress: the sections the learner has finished and the
 * exercises they have done.
 *
 * GET   → { progress, sections }: the marks, and the sections they are
 *         counted over. The first time, the PDF's bookmarks are read and its
 *         text searched for exercises, which can take a few seconds.
 * PATCH → { sections }: the finished sections (keys), all of them. Answers { progress }.
 * POST  → { find: true }: search the text for exercises again, the marks kept.
 *         Answers like GET.
 */
import { BookInputError, parseBookSectionsUpdate } from "@/src/core";
import { books } from "@/src/server";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Context): Promise<Response> {
	const { id } = await ctx.params;
	return books.progress(id);
}

export async function PATCH(request: Request, ctx: Context): Promise<Response> {
	const { id } = await ctx.params;
	let input;
	try {
		input = parseBookSectionsUpdate(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof BookInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	return books.setSections(id, input.sections);
}

export async function POST(request: Request, ctx: Context): Promise<Response> {
	const { id } = await ctx.params;
	const body = await request.json().catch(() => null) as { find?: unknown } | null;
	if (body?.find !== true) return Response.json({ error: "find must be true" }, { status: 400 });
	return books.progress(id, { findAgain: true });
}

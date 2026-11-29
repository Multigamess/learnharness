/**
 * A book's contents read from its printed contents page, for a PDF without
 * bookmarks.
 *
 * POST { rebuild? } → { contents }: the saved contents, or read them now
 * (the model lists the entries; their pages are found in the book). Can take
 * a little while; a reading already under way is joined, not repeated.
 */
import { books } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const body = await request.json().catch(() => null) as { rebuild?: unknown } | null;
	if (body?.rebuild !== undefined && typeof body.rebuild !== "boolean") return Response.json({ error: "rebuild must be a boolean" }, { status: 400 });
	return books.buildContents(id, { rebuild: body?.rebuild === true });
}

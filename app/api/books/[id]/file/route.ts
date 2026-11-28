/**
 * The book's PDF bytes, read from its saved path. Supports single byte
 * ranges, so the reader loads a large book in chunks instead of all at once.
 */
import { books } from "@/src/server";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, ctx: Context): Promise<Response> {
	const { id } = await ctx.params;
	return books.file(id, request);
}

export async function HEAD(request: Request, ctx: Context): Promise<Response> {
	const { id } = await ctx.params;
	return books.file(id, request);
}

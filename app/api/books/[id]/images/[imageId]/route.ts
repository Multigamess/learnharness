/** A region or page image stored with a book's threads. Never opens a source path. */
import { books } from "@/src/server";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string; imageId: string }> }): Promise<Response> {
	const { id, imageId } = await ctx.params;
	return books.image(id, imageId);
}

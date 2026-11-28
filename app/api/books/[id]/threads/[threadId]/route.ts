/** DELETE → remove one thread (stopping its answer if one is running) and its images. */
import { books } from "@/src/server";

export async function DELETE(_request: Request, ctx: { params: Promise<{ id: string; threadId: string }> }): Promise<Response> {
	const { id, threadId } = await ctx.params;
	return books.deleteThread(id, threadId);
}

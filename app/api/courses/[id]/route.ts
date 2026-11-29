/**
 * One course.
 *
 * GET   → { course, books, sessions, unfiled, info }: its material, its
 *         sessions and its own page.
 * PATCH → { links?, notes? } → { info }: save the course's own page, the
 *         links and notes the learner keeps about it.
 */
import { BookInputError, isCourseId, parseCourseInfoUpdate } from "@/src/core";
import { getCourse, updateCourseInfo } from "@/src/server";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Context): Promise<Response> {
	const { id } = await ctx.params;
	try {
		const detail = getCourse(id);
		if (!detail) return Response.json({ error: "Unknown course" }, { status: 404 });
		return Response.json(detail, { headers: { "Cache-Control": "no-store" } });
	} catch {
		return Response.json({ error: "Could not read the course." }, { status: 500 });
	}
}

export async function PATCH(request: Request, ctx: Context): Promise<Response> {
	const { id } = await ctx.params;
	if (!isCourseId(id)) return Response.json({ error: "Unknown course" }, { status: 404 });
	let update;
	try {
		update = parseCourseInfoUpdate(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof BookInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	try {
		const info = updateCourseInfo(id, update);
		if (!info) return Response.json({ error: "Unknown course" }, { status: 404 });
		return Response.json({ info });
	} catch {
		return Response.json({ error: "The course's page could not be saved." }, { status: 500 });
	}
}

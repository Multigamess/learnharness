/**
 * Courses: the top-level session folders, with what is filed under each.
 *
 * GET → { courses }. A course is created, renamed and filled through the
 * source organization (POST /api/graph/sources) and the book record
 * (PATCH /api/books/:id { courseId }); this route only reads.
 */
import { listCourses } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
	try {
		return Response.json({ courses: listCourses() }, { headers: { "Cache-Control": "no-store" } });
	} catch {
		return Response.json({ error: "Could not read the courses." }, { status: 500 });
	}
}

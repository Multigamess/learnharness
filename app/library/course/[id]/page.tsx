import { notFound } from "next/navigation";
import { CourseScreen } from "@/components/library/course-screen";
import { isCourseId } from "@/src/core";
import { getCourse } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function CoursePage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!isCourseId(id) || !getCourse(id)) notFound();
	return <CourseScreen key={id} courseId={id} />;
}

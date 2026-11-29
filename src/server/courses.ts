/**
 * COURSES (books wave): a course is a top-level session folder seen from the
 * Library. The folder is the one the sidebar already shows, so a session
 * filed there belongs to the course with no second bookkeeping; books carry
 * the folder's id as their `courseId`. Both views are read fresh from the
 * source organization and the book records. The one thing stored for a
 * course is its own page, the links and notes the learner keeps about it
 * (CourseInfoStore).
 */
import { applyCourseInfoUpdate, emptyCourseInfo, type BookSummary, type CourseDetail, type CourseInfo, type CourseInfoUpdate, type CourseSession, type CourseSummary } from "../core/books.ts";
import { placementOf, type SourceDirectory } from "../core/source-organization.ts";
import { books } from "./books.ts";
import { sourceDirectory } from "./source-organization.ts";
import { stores } from "./stores.ts";

/** folder id → the top-level folder it sits under (itself, when top-level). */
function courseOfFolder(directory: SourceDirectory): (folderId: string | null | undefined) => string | null {
	const parents = new Map(directory.organization.folders.map((folder) => [folder.id, folder.parentId]));
	return (folderId) => {
		let current = folderId ?? null;
		// Bounded walk: a corrupt cycle must not hang the page.
		for (let depth = 0; current !== null && depth < 64; depth++) {
			if (!parents.has(current)) return null;
			const parent: string | null = parents.get(current) ?? null;
			if (parent === null) return current;
			current = parent;
		}
		return null;
	};
}

function sessionsByCourse(directory: SourceDirectory): Map<string | null, CourseSession[]> {
	const courseOf = courseOfFolder(directory);
	const map = new Map<string | null, CourseSession[]>();
	for (const source of directory.sources) {
		if (source.kind !== "chat") continue;
		const course = courseOf(placementOf(directory.organization, source.id)?.folderId);
		const session: CourseSession = { id: source.id, title: source.label ?? "Untitled session", kind: source.chatKind === "practice" ? "practice" : "teach", createdAt: source.createdAt };
		map.set(course, [...(map.get(course) ?? []), session]);
	}
	for (const sessions of map.values()) sessions.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
	return map;
}

function booksByCourse(directory: SourceDirectory, all: BookSummary[]): Map<string | null, BookSummary[]> {
	const courseOf = courseOfFolder(directory);
	const map = new Map<string | null, BookSummary[]>();
	// A book filed under a folder that no longer exists is simply unfiled.
	for (const book of all) {
		const course = courseOf(book.courseId);
		map.set(course, [...(map.get(course) ?? []), book]);
	}
	return map;
}

/** Both views of the courses, from one reading of the folders and the books. Pure: the tests build their own inputs. */
export function courseViews(
	directory: SourceDirectory,
	all: BookSummary[],
	infoOf: (id: string) => CourseInfo = () => emptyCourseInfo(),
): { list(): CourseSummary[]; get(id: string): CourseDetail | null } {
	const sessions = sessionsByCourse(directory);
	const filed = booksByCourse(directory, all);
	const top = directory.organization.folders.filter((folder) => folder.parentId === null);
	return {
		list: () => top
			.map((folder) => {
				const mine = filed.get(folder.id) ?? [];
				return {
					id: folder.id, name: folder.name, bookCount: mine.length, sessionCount: sessions.get(folder.id)?.length ?? 0,
					entryCount: mine.reduce((sum, book) => sum + book.entryCount, 0), dueCount: mine.reduce((sum, book) => sum + book.dueCount, 0),
				};
			})
			.sort((a, b) => a.name.localeCompare(b.name)),
		get: (id) => {
			const folder = top.find((candidate) => candidate.id === id);
			if (!folder) return null;
			return {
				course: { id: folder.id, name: folder.name },
				books: [...(filed.get(folder.id) ?? [])].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true })),
				sessions: sessions.get(folder.id) ?? [],
				unfiled: sessions.get(null) ?? [],
				info: infoOf(folder.id),
			};
		},
	};
}

export function listCourses(): CourseSummary[] {
	return courseViews(sourceDirectory.read(), books.list()).list();
}

export function getCourse(id: string): CourseDetail | null {
	return courseViews(sourceDirectory.read(), books.list(), (course) => stores.courseInfoStore.readCourseInfo(course)).get(id);
}

/** Save the learner's links and notes for a course. Null when there is no such course. */
export function updateCourseInfo(id: string, update: CourseInfoUpdate): CourseInfo | null {
	const { folders } = sourceDirectory.read().organization;
	if (!folders.some((folder) => folder.id === id && folder.parentId === null)) return null;
	const next = applyCourseInfoUpdate(stores.courseInfoStore.readCourseInfo(id), update, new Date().toISOString());
	stores.courseInfoStore.writeCourseInfo(id, next);
	return next;
}

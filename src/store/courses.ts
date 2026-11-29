/**
 * CourseInfoStore — the fs adapter for a course's own page (books wave).
 *
 *   <data>/courses/<courseId>.json   { version, links, notes, updatedAt }
 *
 * Implements core/ports.ts CourseInfoStore. A course is a session folder
 * (src/server/courses.ts); this file is the only thing stored for it. When the
 * folder is deleted the file stays behind, unread. Idioms follow the book
 * store: sync fs, id-guarded names, tab-indented JSON, atomic replacement and
 * a refusal to read a file stamped newer than this build.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { CourseInfoStore } from "../core/ports.ts";
import { CURRENT_COURSE_INFO_VERSION, emptyCourseInfo, isCourseId, readCourseInfoFile, type CourseInfo } from "../core/books.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

function coursesRoot(): string {
	return path.join(/* turbopackIgnore: true */ PATHS.data, "courses");
}

function infoFile(id: string): string {
	if (!isCourseId(id)) throw new Error(`Invalid course id: ${id}`);
	return path.join(/* turbopackIgnore: true */ coursesRoot(), `${id}.json`);
}

export const courseInfoStore: CourseInfoStore = {
	readCourseInfo(id: string): CourseInfo {
		if (!isCourseId(id)) return emptyCourseInfo();
		let parsed: unknown;
		try {
			parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ infoFile(id), "utf-8"));
		} catch {
			return emptyCourseInfo(); // none saved yet, or unreadable
		}
		const version = (parsed as { version?: unknown } | null)?.version;
		if (typeof version === "number" && version > CURRENT_COURSE_INFO_VERSION) {
			console.error(`[course ${id}] page stamped with schema version ${version} > ${CURRENT_COURSE_INFO_VERSION} — this app build is older; refusing to read it`);
			return emptyCourseInfo();
		}
		return readCourseInfoFile(parsed);
	},

	writeCourseInfo(id: string, info: CourseInfo): void {
		const file = infoFile(id);
		fs.mkdirSync(coursesRoot(), { recursive: true });
		writeFileAtomicSync(file, JSON.stringify({ version: CURRENT_COURSE_INFO_VERSION, ...info }, null, "\t"), { allowInPlaceFallback: true });
	},
};

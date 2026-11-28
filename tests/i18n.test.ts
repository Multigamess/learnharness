/**
 * Interface language (i18n wave): the pure translate/format functions, and
 * the guarantee that makes a partial translation safe to ship: every string
 * the interface wraps in `t()` or `tn()` has its French.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import ts from "typescript";
import {
	BOOK_ENTRY_KINDS, BOOK_ENTRY_RATINGS, BOOK_HIGHLIGHT_COLORS, formatMessage, hasTranslation, isLocale, isSingular, LOCALES, sourceText, translate, translateCount,
} from "../src/core/index.ts";
import { FR } from "../src/core/i18n/fr.ts";
import { parseGeneralSettingsBody } from "../src/server/settings-body.ts";
import { composeBookReaderInstructions } from "../src/agent/book-reader.ts";

const ROOT = path.resolve(import.meta.dirname, "..");

function sourceFiles(dir: string, out: string[] = []): string[] {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) sourceFiles(full, out);
		else if (/\.tsx?$/.test(entry.name)) out.push(full);
	}
	return out;
}

/** Every literal key passed to t() or tn(), with the file that first uses it. */
function interfaceKeys(): Map<string, string> {
	const keys = new Map<string, string>();
	for (const file of [...sourceFiles(path.join(ROOT, "components")), ...sourceFiles(path.join(ROOT, "app"))]) {
		const text = fs.readFileSync(file, "utf8");
		if (!/\btn?\(/.test(text)) continue;
		const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
		const visit = (node: ts.Node): void => {
			if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && (node.expression.text === "t" || node.expression.text === "tn")) {
				const args = node.expression.text === "t" ? node.arguments.slice(0, 1) : node.arguments.slice(1, 3);
				for (const arg of args) {
					if ((ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) && !keys.has(arg.text)) keys.set(arg.text, path.relative(ROOT, file));
				}
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	return keys;
}

const placeholders = (text: string) => [...text.matchAll(/\{(\d+)\}/g)].map((match) => match[1]).sort().join(",");

describe("interface language: translate and format", () => {
	it("returns the English source in English, the French in French, and English when French is missing", () => {
		assert.equal(translate("en", "Library"), "Library");
		assert.equal(translate("fr", "Library"), "Bibliothèque");
		assert.equal(translate("fr", "A sentence nobody translated."), "A sentence nobody translated.");
	});

	it("fills positional values, in whatever order the language puts them", () => {
		assert.equal(formatMessage("page {0} of {1}", [3, 14]), "page 3 of 14");
		assert.equal(formatMessage("{1} before {0}", ["a", "b"]), "b before a");
		assert.equal(formatMessage("{0} and {2}", ["a"]), "a and {2}");
		assert.equal(translate("fr", "page {0} of {1}", [3, 14]), "page 3 sur 14");
	});

	it("never shows a key's context", () => {
		assert.equal(sourceText("Save##bank"), "Save");
		assert.equal(translate("en", "Save##bank"), "Save");
		assert.equal(translate("fr", "Save##bank"), "Retenir");
		assert.equal(translate("fr", "Save"), "Enregistrer");
	});

	it("counts in the language's own number: French keeps zero singular", () => {
		assert.deepEqual([0, 1, 2].map((count) => isSingular("en", count)), [false, true, false]);
		assert.deepEqual([0, 1, 2].map((count) => isSingular("fr", count)), [true, true, false]);
		assert.equal(translateCount("en", 0, "question", "questions"), "0 questions");
		assert.equal(translateCount("fr", 0, "highlight", "highlights"), "0 surlignage");
		assert.equal(translateCount("fr", 3, "highlight", "highlights"), "3 surlignages");
	});

	it("knows its languages", () => {
		assert.deepEqual([...LOCALES], ["en", "fr"]);
		assert.equal(isLocale("fr"), true);
		assert.equal(isLocale("de"), false);
		assert.equal(hasTranslation("en", "anything at all"), true);
		assert.equal(hasTranslation("fr", "anything at all"), false);
	});
});

describe("interface language: the French dictionary", () => {
	const keys = interfaceKeys();

	it("has French for every string the interface wraps", () => {
		assert.ok(keys.size > 200, `expected the scan to find the interface's strings, found ${keys.size}`);
		const missing = [...keys].filter(([key]) => !Object.hasOwn(FR, key)).map(([key, file]) => `${file}: ${JSON.stringify(key)}`);
		assert.deepEqual(missing, []);
	});

	it("has French for the words shown from data: kinds, ratings, inks", () => {
		const shown = [...BOOK_ENTRY_KINDS, ...BOOK_HIGHLIGHT_COLORS, "Missed", "Partly", "Got it", "Explain this.", "Why does this step follow?", "What is being assumed here?"];
		assert.equal(BOOK_ENTRY_RATINGS.length, 3);
		assert.deepEqual(shown.filter((word) => !Object.hasOwn(FR, word)), []);
	});

	it("keeps every value of a sentence, and leaves none empty", () => {
		const broken = Object.entries(FR).filter(([key, french]) => !french.trim() || placeholders(key) !== placeholders(french)).map(([key]) => key);
		assert.deepEqual(broken, []);
	});

	it("keeps the spacing a key carries for the text around it", () => {
		const edge = (text: string) => [/^\s/.test(text), /\s$/.test(text)];
		const shifted = Object.entries(FR).filter(([key, french]) => String(edge(sourceText(key))) !== String(edge(french))).map(([key]) => key);
		assert.deepEqual(shifted, []);
	});
});

describe("interface language: setting and model", () => {
	it("accepts the two languages in the general section and refuses any other", () => {
		assert.deepEqual(parseGeneralSettingsBody({ language: "fr" }), { ok: true, settings: { language: "fr" } });
		assert.deepEqual(parseGeneralSettingsBody({ autoUpdate: false, language: "en" }), { ok: true, settings: { autoUpdate: false, language: "en" } });
		assert.equal(parseGeneralSettingsBody({ language: "de" }).ok, false);
	});

	it("tells the companion about a French interface, and only then", () => {
		assert.match(composeBookReaderInstructions({}, false, "fr"), /## Interface language/);
		assert.doesNotMatch(composeBookReaderInstructions({}, false, "en"), /## Interface language/);
		assert.doesNotMatch(composeBookReaderInstructions(), /## Interface language/);
	});
});

// Wrap a screen's interface strings in t() (i18n wave; see docs/i18n.md).
//   node scripts/i18n-wrap.mjs scan  components/some-screen.tsx   what would change, and what needs a human
//   node scripts/i18n-wrap.mjs apply components/some-screen.tsx   rewrite the file
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..").replace(/\\/g, "/") + "/";
const ts = createRequire(ROOT + "package.json")("typescript");

const PROSE_ATTRS = new Set(["title", "aria-label", "placeholder", "alt", "label", "action", "hint", "aria-description"]);
const PROSE_PROPS = new Set(["label", "title", "hint", "description", "placeholder"]);
const SKIP_CALLEES = new Set(["t", "tn", "fetch", "closest", "querySelector", "querySelectorAll", "getAttribute", "setAttribute", "includes", "startsWith", "endsWith", "test", "match", "replace", "split", "join", "encodeURIComponent", "getItem", "setItem", "removeItem", "addEventListener", "removeEventListener", "dispatchEvent", "push", "getContext", "toDataURL", "createElement", "require", "localeCompare", "toLocaleDateString"]);
const ENTITIES = { "&apos;": "'", "&quot;": "\"", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&nbsp;": "\u00a0", "&rsquo;": "\u2019", "&hellip;": "\u2026" };

const [mode, ...files] = process.argv.slice(2);
const hasLetters = (text) => /[A-Za-z\u00c0-\u00ff]{2}/.test(text);
/** Prose, not an identifier or a class list: starts with a capital (after an opening quote or bracket) and has a space, or ends like a sentence. */
const looksLikeProse = (text) => hasLetters(text) && /^[\s"'(\u201c]*[A-Z]/.test(text) && (/\s/.test(text.trim()) || /[.!?\u2026:]$/.test(text.trim()));
const literal = (text) => JSON.stringify(text);

for (const file of files) {
	const full = path.isAbsolute(file) ? file : ROOT + file;
	const original = fs.readFileSync(full, "utf8");
	const eol = original.includes("\r\n") ? "\r\n" : "\n";
	const text = original.replace(/\r\n/g, "\n");
	const source = ts.createSourceFile(full, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
	const edits = [];
	const review = [];
	const line = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

	const inFunction = (node) => {
		for (let parent = node.parent; parent; parent = parent.parent) {
			if (ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent) || ts.isArrowFunction(parent) || ts.isMethodDeclaration(parent)) return true;
		}
		return false;
	};
	const calleeName = (call) => ts.isIdentifier(call.expression) ? call.expression.text : ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : "";
	/** Is this literal a piece of code rather than something shown? */
	const isCodePosition = (node) => {
		const parent = node.parent;
		if (!parent) return true;
		if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isLiteralTypeNode(parent) || ts.isCaseClause(parent)) return true;
		if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
		if (ts.isElementAccessExpression(parent)) return true;
		if (ts.isBinaryExpression(parent) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(parent.operatorToken.kind)) return true;
		if (ts.isCallExpression(parent) && SKIP_CALLEES.has(calleeName(parent))) return true;
		if (ts.isNewExpression(parent)) return true; // new Error("…"): for developers
		if (ts.isJsxAttribute(parent)) return !PROSE_ATTRS.has(parent.name.getText(source));
		for (let child = node, up = parent; up; child = up, up = up.parent) {
			if (ts.isTypeNode(up)) return true;
			// Inside the value of a non-prose attribute (className, data-testid, variant…): code.
			if (ts.isJsxAttribute(up)) return !PROSE_ATTRS.has(up.name.getText(source)) && !looksLikeProse(node.text ?? "");
			// Only an ARGUMENT of such a call is code; the object the method is called on is not.
			if (ts.isCallExpression(up) && child !== up.expression && SKIP_CALLEES.has(calleeName(up)) && calleeName(up) !== "push") return true;
			if (ts.isFunctionLike(up) || ts.isJsxExpression(up)) break;
		}
		return false;
	};

	const visit = (node) => {
		if (ts.isJsxText(node)) {
			const raw = text.slice(node.pos, node.end);
			const lead = /^\s*/.exec(raw)[0];
			const trail = /\s*$/.exec(raw.slice(lead.length))[0];
			const middle = raw.slice(lead.length, raw.length - trail.length);
			let normal = middle.split("\n").map((part) => part.trim()).filter(Boolean).join(" ");
			for (const [entity, char] of Object.entries(ENTITIES)) normal = normal.split(entity).join(char);
			if (normal && hasLetters(normal)) {
				if (!inFunction(node)) review.push([line(node), "MODULE-JSX", normal]);
				else {
					const before = lead.includes("\n") ? lead : lead ? "{\" \"}" : "";
					const after = trail.includes("\n") ? trail : trail ? "{\" \"}" : "";
					edits.push({ start: node.pos, end: node.end, text: `${before}{t(${literal(normal)})}${after}`, show: normal });
				}
			}
			return;
		}
		if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
			const value = node.text;
			const parent = node.parent;
			if (!hasLetters(value) || (ts.isCallExpression(parent) && ["t", "tn"].includes(calleeName(parent)))) return;
			// An attribute such as action="toggle-sidebar" names a shortcut, it is not shown.
			const proseAttr = ts.isJsxAttribute(parent) && PROSE_ATTRS.has(parent.name.getText(source)) && !/^[a-z0-9]+(-[a-z0-9]+)+$/.test(value);
			if (ts.isJsxAttribute(parent) && !proseAttr) return;
			const proseProp = ts.isPropertyAssignment(parent) && parent.initializer === node && PROSE_PROPS.has(parent.name.getText(source));
			if (isCodePosition(node) && !proseAttr) return;
			if (proseAttr || proseProp || looksLikeProse(value)) {
				if (!inFunction(node)) { review.push([line(node), "MODULE", value]); return; }
				const call = `t(${literal(value)})`;
				edits.push({ start: node.getStart(source), end: node.end, text: ts.isJsxAttribute(parent) ? `{${call}}` : call, show: value });
			} else if (/^[A-Z][A-Za-z]+[.!?\u2026]?$/.test(value) && inFunction(node)) {
				review.push([line(node), "WORD", value]);
			} else if (inFunction(node) && /[a-z]{3}/.test(value) && /\s/.test(value.trim()) && value.trim().split(/\s+/).every((token) => !/[-:[\]/=<>{}#_]/.test(token))) {
				review.push([line(node), "lower", value]);
			}
			return;
		}
		if (ts.isTemplateExpression(node)) {
			const statics = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
			const flat = statics.join("\u0000");
			if (hasLetters(flat) && !isCodePosition(node) && !(ts.isCallExpression(node.parent) && ["t", "tn"].includes(calleeName(node.parent)))) {
				const prose = /^[\s"'(]*[A-Z]/.test(statics[0]) || (ts.isJsxAttribute(node.parent?.parent ?? node) && PROSE_ATTRS.has(node.parent.parent.name.getText(source)));
				const simple = node.templateSpans.every((span) => !/[?`]/.test(span.expression.getText(source)));
				if (prose && simple && inFunction(node)) {
					let key = node.head.text;
					const values = [];
					node.templateSpans.forEach((span, index) => { key += `{${index}}${span.literal.text}`; values.push(span.expression.getText(source)); });
					edits.push({ start: node.getStart(source), end: node.end, text: `t(${literal(key)}, [${values.join(", ")}])`, show: key });
					return; // the spans are now values; do not descend
				}
				if (/[A-Za-z]{3}/.test(flat.replace(/[a-z0-9-]+:|\b[a-z]+-[a-z0-9-[\]./%:]+/g, "")) && (prose || /\s[a-z]+\s/.test(flat))) review.push([line(node), prose ? "TEMPLATE" : "template?", node.getText(source).slice(0, 150)]);
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);

	if (mode === "scan") {
		console.log(`\n=== ${file}: ${edits.length} automatic, ${review.length} to review`);
		for (const edit of edits) console.log(`  + ${edit.show}`);
		for (const [at, kind, value] of review) console.log(`  ? ${at} ${kind}: ${value}`);
		continue;
	}
	let out = text;
	for (const edit of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
	if (edits.length && !/from "@\/components\/i18n"/.test(out)) {
		const imports = source.statements.filter(ts.isImportDeclaration);
		const last = imports.at(-1);
		const at = last ? last.end : 0;
		// Positions before `at` are unchanged only if no edit precedes it, which holds: imports hold no prose.
		out = out.slice(0, at) + `\nimport { t } from "@/components/i18n";` + out.slice(at);
	}
	fs.writeFileSync(full, eol === "\n" ? out : out.replace(/\n/g, eol));
	console.log(`\n=== ${file}: ${edits.length} wrapped, ${review.length} to review`);
	for (const [at, kind, value] of review) console.log(`  ? ${at} ${kind}: ${value}`);
}

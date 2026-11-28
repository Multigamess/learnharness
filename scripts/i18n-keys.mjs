// List the interface strings that have no French yet (i18n wave; see docs/i18n.md).
//   node scripts/i18n-keys.mjs         keys missing from src/core/i18n/fr.ts, one JSON string per line
//   node scripts/i18n-keys.mjs --all   every key
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..").replace(/\\/g, "/") + "/";
const ts = createRequire(ROOT + "package.json")("typescript");

function walk(dir, out = []) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) walk(full, out);
		else if (/\.tsx?$/.test(entry.name)) out.push(full);
	}
	return out;
}

export function collectKeys() {
	const keys = new Map();
	for (const file of [...walk(ROOT + "components"), ...walk(ROOT + "app")]) {
		const text = fs.readFileSync(file, "utf8");
		if (!/\bt[n]?\(/.test(text)) continue;
		const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
		const visit = (node) => {
			if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && (node.expression.text === "t" || node.expression.text === "tn")) {
				const args = node.expression.text === "t" ? node.arguments.slice(0, 1) : node.arguments.slice(1, 3);
				for (const arg of args) {
					if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
						if (!keys.has(arg.text)) keys.set(arg.text, path.relative(ROOT, file).replace(/\\/g, "/"));
					}
				}
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	return keys;
}

if (process.argv[1]?.endsWith("i18n-keys.mjs")) {
	const keys = collectKeys();
	let known = {};
	try {
		const fr = fs.readFileSync(ROOT + "src/core/i18n/fr.ts", "utf8");
		for (const match of fr.matchAll(/^\t("(?:[^"\\]|\\.)*"):/gm)) known[JSON.parse(match[1])] = true;
	} catch { /* no dictionary yet */ }
	const all = process.argv.includes("--all");
	let shown = 0;
	for (const key of keys.keys()) if (all || !known[key]) { console.log(JSON.stringify(key)); shown++; }
	console.error(`${keys.size} keys, ${shown} listed`);
}

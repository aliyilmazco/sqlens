/**
 * Prints what SQLens finds in the PHP files of this folder:
 *
 *   npx esbuild test-project/run-test.ts --bundle --platform=node --outfile=out/run-test.js
 *   node out/run-test.js
 */

import * as fs from "fs";
import * as path from "path";
import { AntiPatternDetector } from "../src/analysis/antiPatterns";
import { SQLDetector } from "../src/analysis/sqlDetect";
import { IgnoreComments } from "../src/analysis/suppression";

const folder = path.join(process.cwd(), "test-project");
const detector = new SQLDetector();
const rules = new AntiPatternDetector();
const totals = { queries: 0, error: 0, warning: 0, info: 0 };

for (const file of fs.readdirSync(folder).filter((name) => name.endsWith(".php"))) {
	const source = fs.readFileSync(path.join(folder, file), "utf8");
	const { queries } = detector.detectSQLInDocument(source);
	const comments = new IgnoreComments(source);
	console.log(`${file}: ${queries.length} queries`);
	totals.queries += queries.length;
	for (const query of queries) {
		const findings = rules.detectAntiPatterns(query).filter(({ type }) => !comments.isIgnored(type, query));
		findings.forEach(({ severity }) => totals[severity]++);
		console.log(`  line ${query.line}: ${findings.map(({ type, severity }) => `${type} (${severity})`).join(", ") || "nothing"}`);
	}
}
console.log(`${totals.queries} queries: ${totals.error} errors, ${totals.warning} warnings, ${totals.info} hints`);

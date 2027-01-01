import { createMathPlugin } from "@streamdown/math";
import type { Element, Root } from "hast";
import type { Plugin, Transformer } from "unified";

const math = createMathPlugin({ singleDollarTextMath: true });
type KatexOptions = { output?: "html"; errorColor?: string };
type File = Parameters<Transformer<Root>>[1];
type RenderKatex = (this: ThisParameterType<Plugin>, options: KatexOptions) => (tree: Root, file: File) => void;
// @streamdown/math supplies a [rehype-katex, options] tuple. Keep its
// parsing, error recovery and defaults, changing only the output format.
const [renderKatex, options] = math.rehypePlugin as [RenderKatex, KatexOptions];

function hasClass(node: Element, name: string): boolean {
	const classes = node.properties.className;
	return Array.isArray(classes) && classes.includes(name);
}

/** FORK (money is not math): accept only a single price, retaining the
 * author's digits and precision. Calculations and numeric math stay TeX. */
export function inlinePrice(tex: string): string | null {
	if (!/[€£¥$]|\\textdollar/.test(tex)) return null;
	// Native \$ is made safe for micromark before parsing. Legacy \(...\)
	// leaves it intact. Either can also be wrapped in a model's \text.
	let text = tex.trim().replace("\\text{\\textdollar}", "\\$");
	// A sentence ending can be inside the math delimiters, after a loss
	// or a closing \text brace. Keep it in the same position.
	const punctuation = /[.,;:]$/.exec(text)?.[0] ?? "";
	if (punctuation) text = text.slice(0, -1).trimEnd();
	const parens = text.startsWith("(") && text.endsWith(")");
	if (parens) text = text.slice(1, -1).trim();
	if (text.startsWith("\\text{") && text.endsWith("}")) text = text.slice(6, -1).trim();
	text = text.replace("\\text{\\$}", "\\$").replace(/^\\textdollar(?:\{\})?/, "\\$").replaceAll("{,}", ",");
	if (!/^[+−-]?[ \t]*(?:\\\$|[€£¥])[ \t]*(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)[.,;:]?$/.test(text)) return null;
	const price = text.replace(/[ \t\\]/g, "");
	return (parens ? "(" + price + ")" : price) + punctuation;
}

/** FORK (money is not math): replace parsed inline math before punctuation
 * glue and KaTeX. Markdown has already resolved links, emphasis and code.
 * Retain the old TeX for existing highlights and table copies. */
export const rehypeInlinePrices: Plugin<[], Root> = function () {
	const walk = (parent: Root | Element) => {
		for (const node of parent.children) {
			if (node.type !== "element" || node.tagName === "pre") continue;
			if (node.tagName !== "code") { walk(node); continue; }
			// The sanitizer keeps language-math and can strip math-inline.
			if (!hasClass(node, "math-inline") && !hasClass(node, "language-math")) continue;
			const token = node.children[0];
			if (node.children.length !== 1 || token?.type !== "text") continue;
			const price = inlinePrice(token.value);
			if (price === null) continue;
			node.tagName = "span";
			node.properties = { dataPriceTex: token.value };
			token.value = price;
		}
	};
	return walk;
};

const htmlWithSource: Plugin<[], Root> = function () {
	const render = renderKatex.call(this, { ...options, output: "html" });
	return (tree, file) => {
		const sources: { parent: Root | Element; index: number; tex: string }[] = [];
		const collect = (parent: Root | Element) => {
			parent.children.forEach((node, index) => {
				if (node.type !== "element") return;
				// Display math is <pre><code class=language-math>; rehype-katex
				// swaps the whole <pre>. Inline math replaces just its own node.
				const token = node.tagName === "pre"
					? node.children.find((child): child is Element => child.type === "element" && child.tagName === "code" && hasClass(child, "language-math"))
					: node;
				if (token && (hasClass(token, "language-math") || hasClass(token, "math-inline") || hasClass(token, "math-display"))) {
					const tex = token.children.map((child) => child.type === "text" ? child.value : "").join("");
					sources.push({ parent, index, tex });
				} else collect(node);
			});
		};
		collect(tree);
		// rehype-katex replaces each token with a single span in place. Reuse
		// that span rather than keeping a second tree just to recover the TeX.
		render(tree, file);
		for (const { parent, index, tex } of sources) {
			const result = parent.children[index];
			if (result?.type !== "element") continue;
			const formula = hasClass(result, "katex-display")
				? result.children.find((child): child is Element => child.type === "element" && hasClass(child, "katex"))
				: result;
			if (formula && hasClass(formula, "katex")) formula.properties.dataTex = tex;
		}
	};
};

export const transcriptMath = { ...math, rehypePlugin: htmlWithSource };

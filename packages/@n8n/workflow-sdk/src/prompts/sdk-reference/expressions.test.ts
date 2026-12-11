import { EXPRESSION_REFERENCE } from './expressions';

describe('EXPRESSION_REFERENCE', () => {
	it('documents plain string expression syntax and keeping $() inside {{ }}', () => {
		expect(EXPRESSION_REFERENCE).toContain("'={{ $json.name }}'");
		expect(EXPRESSION_REFERENCE).toMatch(
			/keep `?\$\(\)`? and `?\$json`? \*\*inside\*\* `\{\{ \}\}`/i,
		);
	});

	it('explains paired item references versus first item references', () => {
		expect(EXPRESSION_REFERENCE).toContain("$('NodeName').item.json");
		expect(EXPRESSION_REFERENCE).toContain("ref('NodeName', 'field.path')");
		expect(EXPRESSION_REFERENCE).toContain('paired item');
		expect(EXPRESSION_REFERENCE).toMatch(/never use `\.first\(\)` for per-item data/i);
		expect(EXPRESSION_REFERENCE).toContain('reuses item 0 for every item');
	});

	it('warns that AI subnodes, fan-in, and replacing nodes require explicit upstream references', () => {
		expect(EXPRESSION_REFERENCE).toContain('`$json` is unsafe');
		expect(EXPRESSION_REFERENCE).toMatch(/AI subnodes/i);
		expect(EXPRESSION_REFERENCE).toMatch(/multi-branch fan-in\/Merge/i);
		expect(EXPRESSION_REFERENCE).toContain('after payload-replacing write nodes');
		expect(EXPRESSION_REFERENCE).toContain('further-upstream fields');
		expect(EXPRESSION_REFERENCE).toContain("ref(sourceNode, 'path')");
		expect(EXPRESSION_REFERENCE).toContain('\'={{ $("Node").item.json.path }}\'');
	});
});

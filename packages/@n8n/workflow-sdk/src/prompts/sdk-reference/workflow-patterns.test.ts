import { WORKFLOW_SDK_PATTERNS } from './workflow-patterns';

describe('WORKFLOW_SDK_PATTERNS', () => {
	it('uses fields() with non-empty mappings for Set node examples', () => {
		const setNodeExamples = [...WORKFLOW_SDK_PATTERNS.matchAll(/n\('set@[^']+',[^\n]+/g)].map(
			(match) => match[0],
		);

		expect(setNodeExamples.length).toBeGreaterThan(0);
		for (const example of setNodeExamples) {
			expect(example).toMatch(/fields\(\{[^}]+/);
			expect(example).not.toContain('parameters: {}');
			expect(example).not.toContain('fields({})');
		}
	});

	it('uses current Switch fallback syntax with 0-based .onCase()', () => {
		expect(WORKFLOW_SDK_PATTERNS).not.toContain('.onDefault(');
		expect(WORKFLOW_SDK_PATTERNS).not.toMatch(/\.onCase\(['"]/);
		expect(WORKFLOW_SDK_PATTERNS).toContain("fallbackOutput: 'extra'");
		expect(WORKFLOW_SDK_PATTERNS).toContain('{ fallback: true }');
		expect(WORKFLOW_SDK_PATTERNS).toContain(".onCase(2, n('noOp@1', 'Archive'))");
	});
});

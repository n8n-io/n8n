import { describe, expect, it } from 'vitest';
import { useDocsFixture } from './__tests__/docs-fixture.ts';
import { componentMarkdown } from './component-markdown.ts';

useDocsFixture({
	'src/components/demos/Button/ButtonDemo.vue': '<template>\n  <N8nButton />\n</template>\n\n',
});

describe('componentMarkdown', () => {
	it('keeps the source and turns the title and description into body text', () => {
		const output = componentMarkdown(
			'---\ntitle: Button\ndescription: Starts an action.\nsource: https://example.com/Button.vue\nhide: false\n---\n\nBody text.\n',
		);

		expect(output).toBe(
			'---\nsource: https://example.com/Button.vue\n---\n\n# Button\n\nStarts an action.\n\nBody text.\n',
		);
	});

	it('removes the quotes around a quoted title', () => {
		expect(componentMarkdown('---\ntitle: "Alert [beta]"\n---\n\nBody text.\n')).toBe(
			'# Alert \\[beta]\n\nBody text.\n',
		);
	});

	it('removes imports and exports', () => {
		expect(componentMarkdown('import X from "./x.vue";\nexport const a = 1;\n\nText.\n')).toBe(
			'Text.\n',
		);
	});

	it('removes MDX comments', () => {
		expect(componentMarkdown('{/* note */}\n\nText.\n')).toBe('Text.\n');
	});

	it('throws for other MDX expressions', () => {
		expect(() => componentMarkdown('{1 + 1}\n')).toThrow(
			'MDX expressions need an explicit Markdown conversion',
		);
	});

	it('omits the API reference section until a heading of the same or higher level', () => {
		const output = componentMarkdown(
			'## Usage\n\nUse it.\n\n## API reference\n\n### Props\n\nHidden.\n\n## Changelog\n\nShown.\n',
		);

		expect(output).toBe('## Usage\n\nUse it.\n\n## Changelog\n\nShown.\n');
	});

	it('keeps MarkdownOnly guidance after the API reference heading', () => {
		const output = componentMarkdown(
			'## API reference\n\n<RefTable name="N8nButton" />\n\n<MarkdownOnly>\n\n## Guidance for agents\n\nUse a slot for the label.\n\n</MarkdownOnly>\n',
		);

		expect(output).toBe('## Guidance for agents\n\nUse a slot for the label.\n');
	});

	it('unwraps MarkdownOnly content', () => {
		expect(componentMarkdown('<MarkdownOnly>\n\nAgent guidance.\n\n</MarkdownOnly>\n')).toBe(
			'Agent guidance.\n',
		);
	});

	it('converts CodeLink to a link with inline code', () => {
		expect(
			componentMarkdown('See <CodeLink href="/components/button">N8nButton</CodeLink>.\n'),
		).toBe('See [`N8nButton`](/components/button).\n');
	});

	it('throws when CodeLink has no literal href', () => {
		expect(() => componentMarkdown('<CodeLink href={url}>X</CodeLink>\n')).toThrow(
			'CodeLink needs a literal href for Markdown output',
		);
	});

	it('removes RefTable', () => {
		expect(componentMarkdown('<RefTable name="N8nButton" />\n\nText.\n')).toBe('Text.\n');
	});

	it('replaces CodeExample with the trimmed demo source', () => {
		expect(componentMarkdown('<CodeExample code="ButtonDemo" />\n')).toBe(
			'```vue\n<template>\n  <N8nButton />\n</template>\n```\n',
		);
	});

	it('removes CodeExample without a code attribute', () => {
		expect(componentMarkdown('<CodeExample>\n  <Demo />\n</CodeExample>\n\nText.\n')).toBe(
			'Text.\n',
		);
	});

	it('throws when CodeExample has no literal code name', () => {
		expect(() => componentMarkdown('<CodeExample code={name} />\n')).toThrow(
			'CodeExample needs a literal code name for Markdown output',
		);
	});

	it('throws for an unknown demo', () => {
		expect(() => componentMarkdown('<CodeExample code="Missing" />\n')).toThrow(
			'Could not find demo "Missing"',
		);
	});

	it('throws for unsupported MDX elements', () => {
		expect(() => componentMarkdown('<Unknown />\n')).toThrow(
			'Unsupported MDX element in Markdown output: Unknown',
		);
	});

	it('keeps GFM tables', () => {
		expect(componentMarkdown('| A | B |\n| - | - |\n| 1 | 2 |\n')).toBe(
			'| A | B |\n| - | - |\n| 1 | 2 |\n',
		);
	});
});

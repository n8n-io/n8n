import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const markdownStyles = readFileSync(resolve(process.cwd(), 'src/css/markdown.scss'), 'utf8');

function ruleBody(selector: string) {
	const lines = markdownStyles.split('\n');
	const start = lines.findIndex((line) => line.trim() === `${selector} {`);
	expect(start).toBeGreaterThanOrEqual(0);
	const rule = lines.slice(start).join('\n');
	return rule.slice(0, rule.indexOf('}'));
}

describe('Markdown consumer style contracts', () => {
	it('uses default text styles unless the consumer sets an override', () => {
		const root = ruleBody('.n8n-markdown');
		expect(root).toContain(
			'color: var(--n8n-markdown--color, color-mix(in oklch, var(--text-color), transparent 10%))',
		);
		expect(root).toContain('font-size: var(--n8n-markdown--font-size--base, var(--font-size--md))');
		expect(root).toContain('line-height: var(--n8n-markdown--line-height, var(--line-height--xl))');
	});

	it('keeps the chat inline code background override', () => {
		const inlineCode = ruleBody(':not(pre) > code:not(:where(.not-prose, .not-prose *))');
		expect(inlineCode).toContain(
			'background-color: var(--chat--message--pre--background, var(--background--subtle))',
		);
	});

	it('lets tables size their columns without clipping content', () => {
		const table = ruleBody('table:not(:where(.not-prose, .not-prose *))');
		expect(table).toContain('table-layout: auto');
		expect(table).not.toContain('overflow: hidden');
		expect(
			ruleBody('.n8n-markdown-table-container:not(:where(.not-prose, .not-prose *))'),
		).toContain('overflow-x: auto');
	});

	it('rounds the outer corners of the header cells, so they do not cover the table border', () => {
		expect(
			ruleBody('thead tr:first-child > :first-child:not(:where(.not-prose, .not-prose *))'),
		).toContain(
			'border-start-start-radius: calc(var(--n8n-markdown--radius) - var(--border-width))',
		);
		expect(
			ruleBody('thead tr:first-child > :last-child:not(:where(.not-prose, .not-prose *))'),
		).toContain('border-start-end-radius: calc(var(--n8n-markdown--radius) - var(--border-width))');
	});

	it('paints the header background on the header cells, so the cell rounding clips it', () => {
		expect(ruleBody('thead:not(:where(.not-prose, .not-prose *))')).not.toContain('background');
		expect(ruleBody('thead th:not(:where(.not-prose, .not-prose *))')).toContain(
			'background: var(--background--subtle)',
		);
	});

	it('draws the table borders with the border-width token that the header corners subtract', () => {
		expect(ruleBody('table:not(:where(.not-prose, .not-prose *))')).toContain(
			'border: var(--border)',
		);
		expect(
			ruleBody('.n8n-markdown-table-container:not(:where(.not-prose, .not-prose *))'),
		).toContain('border: var(--border)');
	});
});

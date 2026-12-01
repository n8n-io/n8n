import { parseMarkdown } from 'chat';

import { renderSlackRichText } from '../../slack/slack-rich-text';

function render(markdown: string) {
	return renderSlackRichText(parseMarkdown(markdown), markdown);
}

const section = (text: string, style?: Record<string, true>) => ({
	type: 'rich_text_section',
	elements: [style ? { type: 'text', text, style } : { type: 'text', text }],
});

describe('renderSlackRichText', () => {
	// Slack rewrites literal bullets in markdown blocks, so lists with bullets need rich text too.
	it('renders bullet lists with literal bullets as rich_text_list', () => {
		const result = render('- `r • x = r • x` by rfl\n- plain item');

		expect(result?.blocks).toEqual([
			{
				type: 'rich_text',
				elements: [
					{
						type: 'rich_text_list',
						style: 'bullet',
						indent: 0,
						elements: [
							{
								type: 'rich_text_section',
								elements: [
									{ type: 'text', text: 'r • x = r • x', style: { code: true } },
									{ type: 'text', text: ' by rfl' },
								],
							},
							section('plain item'),
						],
					},
				],
			},
		]);
		expect(result?.text).toBe('• r • x = r • x by rfl\n• plain item');
	});

	it('keeps the numbering of ordered lists and flattens nested lists by indent', () => {
		const result = render('3. first •\n   - nested\n4. second');

		expect(result?.blocks).toEqual([
			{
				type: 'rich_text',
				elements: [
					{
						type: 'rich_text_list',
						style: 'ordered',
						indent: 0,
						offset: 2,
						elements: [section('first •')],
					},
					{ type: 'rich_text_list', style: 'bullet', indent: 1, elements: [section('nested')] },
					{
						type: 'rich_text_list',
						style: 'ordered',
						indent: 0,
						offset: 3,
						elements: [section('second')],
					},
				],
			},
		]);
		expect(result?.text).toBe('3. first •\n  • nested\n4. second');
	});

	it('joins lists and paragraphs into one rich_text block', () => {
		const result = render('Intro • text\n\n- **bold** item');

		expect(result?.blocks).toEqual([
			{
				type: 'rich_text',
				elements: [
					section('Intro • text'),
					{
						type: 'rich_text_list',
						style: 'bullet',
						indent: 0,
						elements: [
							{
								type: 'rich_text_section',
								elements: [
									{ type: 'text', text: 'bold', style: { bold: true } },
									{ type: 'text', text: ' item' },
								],
							},
						],
					},
				],
			},
		]);
	});

	it.each([
		['task lists', '- [ ] todo •\n- [x] done'],
		['items with code blocks', '- item •\n\n  ```\n  code\n  ```'],
		['items with a second paragraph', '- item •\n\n  more text'],
	])('keeps %s as markdown', (_name, list) => {
		const markdown = `Intro •\n\n${list}`;
		const result = render(markdown);

		expect(result?.blocks).toEqual([
			{ type: 'rich_text', elements: [section('Intro •')] },
			{ type: 'markdown', text: list },
		]);
	});

	it('keeps deeply nested lists as markdown', () => {
		const list = Array.from(
			{ length: 8 },
			(_, depth) => `${'  '.repeat(depth)}- level ${depth} •`,
		).join('\n');

		expect(render(list)).toBeUndefined();
	});
});

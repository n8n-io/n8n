import { parseAgentRichBlock } from '../utils/agentRichBlock';

describe('parseAgentRichBlock', () => {
	it('draws a JSON object or array as a tree', () => {
		expect(parseAgentRichBlock('json', '{"name":"Ada"}')).toEqual({
			kind: 'json',
			data: { name: 'Ada' },
		});
		expect(parseAgentRichBlock('JSON', '[1]')).toEqual({ kind: 'json', data: [1] });
	});

	it('keeps a JSON value that is not a tree as code', () => {
		expect(parseAgentRichBlock('json', '"Ada"').kind).toBe('code');
		expect(parseAgentRichBlock('json', '{').kind).toBe('code');
	});

	it('draws an html fence as a page', () => {
		expect(parseAgentRichBlock('html', '<p>Hello</p>')).toEqual({
			kind: 'html',
			html: '<p>Hello</p>',
		});
		expect(parseAgentRichBlock('html', '   ').kind).toBe('code');
	});

	it('draws a table, a card, and a stack', () => {
		expect(
			parseAgentRichBlock(
				'n8n-ui',
				JSON.stringify({
					type: 'stack',
					children: [
						{ type: 'card', title: 'Orders', text: 'Today' },
						{ type: 'table', columns: ['Name'], rows: [['Ada'], [1]] },
					],
				}),
			),
		).toEqual({
			kind: 'ui',
			node: {
				type: 'stack',
				children: [
					{ type: 'card', title: 'Orders', text: 'Today' },
					{ type: 'table', columns: ['Name'], rows: [['Ada'], ['1']] },
				],
			},
		});
	});

	it('keeps an invalid layout as code', () => {
		expect(parseAgentRichBlock('n8n-ui', '{"type":"table","columns":[],"rows":[]}').kind).toBe(
			'code',
		);
		expect(
			parseAgentRichBlock(
				'n8n-ui',
				JSON.stringify({ type: 'table', columns: ['Name'], rows: [[{ nested: true }]] }),
			).kind,
		).toBe('code');
	});

	it('leaves other languages as code', () => {
		expect(parseAgentRichBlock('ts', 'const n = 1')).toEqual({
			kind: 'code',
			code: 'const n = 1',
			language: 'ts',
		});
	});
});

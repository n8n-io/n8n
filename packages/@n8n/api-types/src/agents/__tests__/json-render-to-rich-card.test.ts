import { jsonRenderSpecSchema } from '../json-render-spec.schema';
import { jsonRenderSpecToRichCard } from '../json-render-to-rich-card';
import { richMessageSchema } from '../rich-card.schema';

const flagsSpec = jsonRenderSpecSchema.parse({
	root: 'card',
	elements: {
		card: {
			type: 'Card',
			props: { title: 'Feature flags', subtitle: 'Rollout status' },
			children: ['intro', 'table', 'fields', 'actions'],
		},
		intro: { type: 'Text', props: { content: '2 flags changed.' } },
		table: {
			type: 'Table',
			props: {
				headers: ['Flag', 'Rollout'],
				rows: [
					['agent_cards', '10%'],
					['teams_streaming', '0%'],
				],
			},
		},
		fields: { type: 'Fields', children: ['runs'] },
		runs: { type: 'Field', props: { label: 'Runs', value: '12,480' } },
		actions: { type: 'Actions', children: ['details', 'open'] },
		details: { type: 'Button', props: { id: 'details', label: 'Show failures' } },
		open: { type: 'LinkButton', props: { label: 'Open', url: 'https://example.com' } },
	},
});

describe('jsonRenderSpecToRichCard', () => {
	it('maps the supported components onto the rich-card contract', () => {
		const result = jsonRenderSpecToRichCard(flagsSpec);

		expect(result).toEqual({
			ok: true,
			card: {
				title: 'Feature flags',
				message: 'Rollout status',
				components: [
					{ type: 'section', text: '2 flags changed.' },
					{
						type: 'table',
						headers: ['Flag', 'Rollout'],
						rows: [
							['agent_cards', '10%'],
							['teams_streaming', '0%'],
						],
					},
					{ type: 'fields', fields: [{ label: 'Runs', value: '12,480' }] },
					{ type: 'button', label: 'Show failures', value: 'details' },
					{ type: 'section', text: '[Open](https://example.com)' },
				],
			},
		});
	});

	it('reports a chart as unsupported so the caller can fall back to text', () => {
		const spec = jsonRenderSpecSchema.parse({
			root: 'card',
			elements: {
				card: { type: 'Card', children: ['chart'] },
				chart: { type: 'Chart', props: {} },
			},
		});

		expect(jsonRenderSpecToRichCard(spec)).toEqual({
			ok: false,
			issues: ['Chart "chart" is not supported in this channel.'],
		});
	});

	it('reports a table with a missing header list', () => {
		const spec = jsonRenderSpecSchema.parse({
			root: 'card',
			elements: {
				card: { type: 'Card', children: ['table'] },
				table: { type: 'Table', props: { rows: [['a', '100%']] } },
			},
		});

		const result = jsonRenderSpecToRichCard(spec);

		expect(result.ok).toBe(false);
	});

	it('tells the model to list child ids when the Card has no children', () => {
		const spec = jsonRenderSpecSchema.parse({
			root: 'card',
			elements: { card: { type: 'Card', props: { title: 'Flags' } } },
		});

		expect(jsonRenderSpecToRichCard(spec)).toEqual({
			ok: false,
			issues: [expect.stringContaining('list its id in the children array')],
		});
	});

	it('rejects a root that is not a Card', () => {
		const spec = jsonRenderSpecSchema.parse({
			root: 'text',
			elements: { text: { type: 'Text', props: { content: 'hi' } } },
		});

		expect(jsonRenderSpecToRichCard(spec)).toEqual({
			ok: false,
			issues: ['Root element "text" must be a Card.'],
		});
	});
});

describe('richMessageSchema with a spec', () => {
	it('accepts a spec without a card', () => {
		expect(richMessageSchema.safeParse({ spec: flagsSpec }).success).toBe(true);
	});

	it('rejects a card and a spec together', () => {
		const card = { components: [{ type: 'divider' }] };

		expect(richMessageSchema.safeParse({ card, spec: flagsSpec }).success).toBe(false);
	});
});

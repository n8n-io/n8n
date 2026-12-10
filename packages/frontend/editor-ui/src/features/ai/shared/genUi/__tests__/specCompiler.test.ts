import { describe, expect, it } from 'vitest';

import { compileGenUiSpec } from '../specCompiler';

const SAMPLE_JSONL = [
	'{"op":"add","path":"/root","value":"card"}',
	'{"op":"add","path":"/state","value":{"tab":"summary"}}',
	'{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"Summary"},"children":["text-1"]}}',
	'{"op":"add","path":"/elements/text-1","value":{"type":"Text","props":{"text":"All good"},"children":[]}}',
].join('\n');

describe('compileGenUiSpec', () => {
	it('returns streaming status when source is incomplete while streaming', () => {
		const partial = '{"op":"add","path":"/root","value":"card"}\n{"op":"add","path":"/ele';
		const result = compileGenUiSpec(partial, true);

		expect(result.status).toBe('streaming');
		expect(result.spec).toBeNull();
	});

	it('compiles progressively as soon as root and its element arrive', () => {
		const partial = [
			'{"op":"add","path":"/root","value":"card"}',
			'{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"Summary"},"children":["text-1"]}}',
			'{"op":"add","path":"/elements/text-1","value":{"type":"Text","pr',
		].join('\n');

		const result = compileGenUiSpec(partial, true);

		expect(result.status).toBe('ready');
		expect(result.spec?.root).toBe('card');
		expect(result.spec?.elements.card?.type).toBe('Card');
	});

	it('compiles a complete JSONL spec without a trailing newline once settled', () => {
		const result = compileGenUiSpec(SAMPLE_JSONL, false);

		expect(result.status).toBe('ready');
		expect(result.spec?.root).toBe('card');
		expect(result.spec?.state).toEqual({ tab: 'summary' });
		expect(result.spec?.elements['text-1']?.props).toEqual({ text: 'All good' });
	});

	it('falls back to parsing a single raw JSON spec object once settled', () => {
		const rawSpec = JSON.stringify({
			root: 'card',
			elements: {
				card: { type: 'Card', props: { title: 'Raw' }, children: [] },
			},
		});

		const result = compileGenUiSpec(rawSpec, false);

		expect(result.status).toBe('ready');
		expect(result.spec?.root).toBe('card');
	});

	it('returns invalid for malformed settled input', () => {
		const result = compileGenUiSpec('not valid json at all', false);

		expect(result.status).toBe('invalid');
		expect(result.spec).toBeNull();
	});
});

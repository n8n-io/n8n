import type { TypeDescriptions } from '@n8n/frontend-module-sdk';

import {
	defaultEventName,
	eventNameError,
	eventTriggerNodeTypes,
	filterDraftErrors,
	fromFilterDrafts,
	jsonStringUrl,
	jsonTokens,
	parseEventPayload,
	toFilterDrafts,
} from './mcp-server-events';

type NodeTypeDescription = ReturnType<TypeDescriptions['nodeTypes']>[number];

function nodeType(
	name: string,
	displayName: string,
	version: number | number[],
	overrides: Partial<NodeTypeDescription> = {},
) {
	return {
		name,
		displayName,
		version,
		group: ['trigger'],
		description: '',
		...overrides,
	} as NodeTypeDescription;
}

describe('defaultEventName', () => {
	it.each([
		['n8n-nodes-base.webhook', 'webhook.received'],
		['n8n-nodes-base.formTrigger', 'form.submitted'],
		['n8n-nodes-base.scheduleTrigger', 'schedule.fired'],
		['n8n-nodes-base.googleSheetsTrigger', 'google_sheets.received'],
	])('derives the name of %s', (type, expected) => {
		expect(defaultEventName(type, new Set())).toBe(expected);
	});

	it('adds a number when the server has the name already', () => {
		const taken = new Set(['webhook.received', 'webhook.received_2']);

		expect(defaultEventName('n8n-nodes-base.webhook', taken)).toBe('webhook.received_3');
	});

	it('gives a name that the server accepts', () => {
		const name = defaultEventName(`n8n-nodes-base.${'veryLongName'.repeat(10)}Trigger`, new Set());

		expect(eventNameError(name, new Set())).toBeNull();
	});
});

describe('eventNameError', () => {
	it('refuses a name with capital letters, and a name that the server has', () => {
		expect(eventNameError('Incident.Opened', new Set())).toBe('invalid');
		expect(eventNameError('incident.opened', new Set(['incident.opened']))).toBe('taken');
		expect(eventNameError('incident.opened', new Set())).toBeNull();
	});
});

describe('eventTriggerNodeTypes', () => {
	it('keeps one entry for each trigger node, at its latest version, with the common ones first', () => {
		const result = eventTriggerNodeTypes([
			nodeType('n8n-nodes-base.slackTrigger', 'Slack Trigger', 1),
			nodeType('n8n-nodes-base.githubTrigger', 'Github Trigger', 1),
			nodeType('n8n-nodes-base.webhook', 'Webhook', [1, 1.1]),
			nodeType('n8n-nodes-base.webhook', 'Webhook', [2, 2.1]),
			nodeType('n8n-nodes-base.formTrigger', 'n8n Form Trigger', 2.3),
			nodeType('n8n-nodes-base.slack', 'Slack', 2, { group: ['output'] }),
			nodeType('n8n-nodes-base.oldTrigger', 'Old Trigger', 1, { hidden: true }),
			nodeType('n8n-nodes-base.manualTrigger', 'Manual Trigger', 1),
			nodeType('@n8n/n8n-nodes-langchain.chatTrigger', 'Chat Trigger', 1),
		]);

		expect(result.map(({ name, version }) => [name, version])).toEqual([
			['n8n-nodes-base.webhook', [2, 2.1]],
			['n8n-nodes-base.formTrigger', 2.3],
			['n8n-nodes-base.githubTrigger', 1],
			['n8n-nodes-base.slackTrigger', 1],
		]);
	});
});

describe('parseEventPayload', () => {
	it('reads a JSON object, and gives no payload for no text', () => {
		expect(parseEventPayload('{"severity": "critical"}')).toEqual({
			ok: true,
			value: { severity: 'critical' },
		});
		expect(parseEventPayload('  ')).toEqual({ ok: true, value: null });
	});

	it.each(['{"severity": ', '["critical"]', '"critical"', 'null'])('refuses %s', (text) => {
		expect(parseEventPayload(text)).toEqual({ ok: false });
	});
});

describe('filter drafts', () => {
	it('turns the editor rows into filters, without the empty rows and the empty options', () => {
		const drafts = [
			{ key: 1, name: ' severity ', description: ' How bad it is ', options: 'low, high,, ' },
			{ key: 2, name: '', description: '', options: '' },
			{ key: 3, name: 'team', description: '', options: '' },
		];

		expect(fromFilterDrafts(drafts)).toEqual([
			{ name: 'severity', description: 'How bad it is', options: ['low', 'high'] },
			{ name: 'team', description: '' },
		]);
		expect(filterDraftErrors(drafts)).toEqual({});
	});

	it('reports a bad field name and a name that two rows have', () => {
		const drafts = [
			{ key: 1, name: 'severity', description: '', options: '' },
			{ key: 2, name: '1st', description: '', options: '' },
			{ key: 3, name: 'severity', description: '', options: '' },
			{ key: 4, name: '', description: 'No name', options: '' },
		];

		expect(filterDraftErrors(drafts)).toEqual({
			2: 'invalidName',
			3: 'duplicateName',
			4: 'invalidName',
		});
	});

	it('shows the options of a filter as text with commas', () => {
		const [draft] = toFilterDrafts([
			{ name: 'severity', description: 'How bad it is', options: ['low', 'high'] },
		]);

		expect(draft).toEqual(
			expect.objectContaining({
				name: 'severity',
				description: 'How bad it is',
				options: 'low, high',
			}),
		);
	});
});

describe('jsonStringUrl', () => {
	it.each([
		['"https://acme.n8n.cloud/form-waiting/1042?signature=abc"'],
		['"http://localhost:5678/webhook/incidents"'],
	])('gives the URL of %s', (text) => {
		expect(jsonStringUrl(text)).toBe(JSON.parse(text));
	});

	it.each([
		['"See https://acme.com for more"'],
		['"javascript:alert(1)"'],
		['"ftp://acme.com/file"'],
		['"https://"'],
		['"critical"'],
		['not JSON'],
	])('gives no URL for %s', (text) => {
		expect(jsonStringUrl(text)).toBeNull();
	});
});

describe('jsonTokens', () => {
	it('tells keys, strings, numbers, and literals apart, and keeps all of the text', () => {
		const text = '{"title": "Checkout: down", "count": -2.5, "open": true, "owner": null}';
		const tokens = jsonTokens(text);

		expect(tokens.map((token) => token.text).join('')).toBe(text);
		expect(tokens.filter((token) => token.kind !== 'plain')).toEqual([
			{ text: '"title"', kind: 'key' },
			{ text: '"Checkout: down"', kind: 'string' },
			{ text: '"count"', kind: 'key' },
			{ text: '-2.5', kind: 'number' },
			{ text: '"open"', kind: 'key' },
			{ text: 'true', kind: 'literal' },
			{ text: '"owner"', kind: 'key' },
			{ text: 'null', kind: 'literal' },
		]);
	});
});

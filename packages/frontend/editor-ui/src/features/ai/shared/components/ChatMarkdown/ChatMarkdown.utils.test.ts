import { describe, expect, it } from 'vitest';
import {
	decorateResourceNames,
	decorateRestrictedTypeMentions,
	parseRestrictedTypeHref,
} from './ChatMarkdown.utils';

describe('decorateResourceNames', () => {
	const resources = [{ type: 'workflow', id: 'wf/1', name: 'My Workflow' }];

	it('decorates names and encodes resource ids', () => {
		expect(decorateResourceNames('Open My Workflow', resources)).toBe(
			'Open [My Workflow](n8n-resource://workflow/wf%2F1)',
		);
	});

	it.each([
		'`My Workflow`',
		'```\nMy Workflow\n```',
		'[My Workflow](https://example.com)',
		'[Open My Workflow now](https://example.com/path_(nested))',
		'[My Workflow](n8n-resource://workflow/abc)',
	])('protects code and existing links: %s', (content) => {
		expect(decorateResourceNames(content, resources)).toBe(content);
	});

	it('ignores names shorter than three characters', () => {
		expect(decorateResourceNames('Go AB', [{ type: 'workflow', id: '1', name: 'AB' }])).toBe(
			'Go AB',
		);
	});

	it('replaces the longest name first without nesting links', () => {
		const result = decorateResourceNames('My Workflow My Workflow Extra', [
			...resources,
			{ type: 'workflow', id: 'long', name: 'My Workflow Extra' },
		]);
		expect(result).toBe(
			'[My Workflow](n8n-resource://workflow/wf%2F1) [My Workflow Extra](n8n-resource://workflow/long)',
		);
	});

	it('replaces each occurrence', () => {
		expect(decorateResourceNames('My Workflow, My Workflow!', resources)).toBe(
			'[My Workflow](n8n-resource://workflow/wf%2F1), [My Workflow](n8n-resource://workflow/wf%2F1)!',
		);
	});

	it.each(['[Sales]', '(Sales)', 'Sales+'])('handles non-word characters in %s', (name) => {
		const escaped = name.replace(/\[/g, '\\[').replace(/\]/g, '\\]');
		expect(decorateResourceNames(`Open ${name}!`, [{ type: 'workflow', id: '1', name }])).toBe(
			`Open [${escaped}](n8n-resource://workflow/1)!`,
		);
	});

	it('does not replace partial words or URL path segments', () => {
		const content = 'My Workflows https://example.com/My Workflow';
		expect(decorateResourceNames(content, resources)).toBe(content);
	});

	it('protects generated links with escaped brackets from overlapping names', () => {
		expect(
			decorateResourceNames('[Sales] Report', [
				{ type: 'workflow', id: 'long', name: '[Sales] Report' },
				{ type: 'workflow', id: 'short', name: 'Sales' },
			]),
		).toBe('[\\[Sales\\] Report](n8n-resource://workflow/long)');
	});
});

describe('decorateRestrictedTypeMentions', () => {
	const gmailTrigger = {
		name: 'Gmail Trigger',
		violation: {
			kind: 'node-type-unavailable',
			checkId: 'node-type-availability',
			message: 'Blocked',
			subject: 'n8n-nodes-base.gmailTrigger',
			subjectType: 'nodeType',
			scope: 'instance',
		},
	};
	const link = (text: string) =>
		`[${text}](n8n-resource://restricted-type/nodeType%3An8n-nodes-base.gmailTrigger)`;

	it('puts the marker after "restricted" in the sentence that names the type', () => {
		expect(
			decorateRestrictedTypeMentions(
				'The **Gmail Trigger** node is restricted on this instance, so I cannot use it.',
				[gmailTrigger],
			),
		).toBe(
			`The **Gmail Trigger** node is ${link('restricted')} on this instance, so I cannot use it.`,
		);
	});

	it('marks only the first mention of a type in a text block', () => {
		expect(
			decorateRestrictedTypeMentions(
				'Gmail Trigger is restricted here. Gmail Trigger is restricted, so ask.',
				[gmailTrigger],
			),
		).toBe(`Gmail Trigger is ${link('restricted')} here. Gmail Trigger is restricted, so ask.`);
	});

	it('puts the marker after the name when no sentence with the name says "restricted"', () => {
		expect(
			decorateRestrictedTypeMentions('Le Gmail Trigger est bloqué. Restricted later.', [
				gmailTrigger,
			]),
		).toBe(`Le ${link('Gmail Trigger')} est bloqué. Restricted later.`);
	});

	it.each([
		['a code span', '`Gmail Trigger` is restricted'],
		['a code block', '```\nGmail Trigger is restricted\n```'],
		['another word', 'Gmail Triggers are restricted'],
	])('does not mark the name inside %s', (_, content) => {
		expect(decorateRestrictedTypeMentions(content, [gmailTrigger])).toBe(content);
	});

	it('changes nothing without restricted types', () => {
		const content = 'The Gmail Trigger node is restricted on this instance.';
		expect(decorateRestrictedTypeMentions(content, [])).toBe(content);
	});

	it('reads back the type of a marker link and ignores other links', () => {
		expect(
			parseRestrictedTypeHref(
				'#n8n-resource://restricted-type/nodeType%3An8n-nodes-base.gmailTrigger',
			),
		).toBe('nodeType:n8n-nodes-base.gmailTrigger');
		expect(parseRestrictedTypeHref('#n8n-resource://workflow/wf1')).toBeUndefined();
		expect(parseRestrictedTypeHref('#n8n-resource://restricted-type/%E0%A4%A')).toBeUndefined();
	});
});

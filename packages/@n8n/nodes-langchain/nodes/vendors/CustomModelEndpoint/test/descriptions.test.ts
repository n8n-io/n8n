import type { INodeProperties } from 'n8n-workflow';

import { actionNodeOptions, inputField, instructionsField, messagesField } from '../descriptions';

import {
	sharedOptions,
	CHAT_COMPLETIONS_FORMAT,
	RESPONSES_FORMAT,
} from '@utils/custom-model-endpoint/descriptions';

describe('the format fields', () => {
	it.each([
		['messages', messagesField, CHAT_COMPLETIONS_FORMAT],
		['instructions', instructionsField, RESPONSES_FORMAT],
		['input', inputField, RESPONSES_FORMAT],
	])('shows %s on its own format alone', (_name, field, format) => {
		expect(field.displayOptions).toEqual({ show: { apiFormat: [format] } });
	});
});

describe('actionNodeOptions', () => {
	const offered = actionNodeOptions.options as INodeProperties[];

	it('carries every shared gateway option it does not replace', () => {
		const inherited = sharedOptions.filter(
			({ name }) => !['maxTokens', 'maxRetries'].includes(name),
		);

		expect(offered).toEqual(expect.arrayContaining(inherited));
	});

	// The node offers both formats, so every option has to say which one it belongs to
	it('shows each option on the format that accepts it', () => {
		const shownOn = (format: string) =>
			offered
				.filter((option) => option.displayOptions?.show?.['/apiFormat']?.includes(format))
				.map(({ name }) => name);

		expect(shownOn(RESPONSES_FORMAT)).toEqual([
			'maxOutputTokens',
			'metadata',
			'previousResponseId',
			'reasoningSummary',
			'storeResponse',
			'truncation',
		]);
		expect(shownOn(CHAT_COMPLETIONS_FORMAT)).toEqual([
			'frequencyPenalty',
			'maxCompletionTokens',
			'maxTokens',
			'presencePenalty',
			'seed',
			'stop',
		]);
	});

	// Anything ungated reaches both routes, so it has to be a field both accept
	it('leaves ungated only the options both formats take', () => {
		const ungated = offered
			.filter((option) => option.displayOptions?.show?.['/apiFormat'] === undefined)
			.map(({ name }) => name);

		expect(ungated).toEqual(['temperature', 'timeout', 'topP']);
	});

	it('replaces the one auto-switching cap with two, and drops the retry count', () => {
		// Alphabetical by display name, which is the order the editor shows them in
		expect(offered.map(({ name }) => name)).toEqual([
			'frequencyPenalty',
			'maxCompletionTokens',
			'maxOutputTokens',
			'maxTokens',
			'metadata',
			'presencePenalty',
			'previousResponseId',
			'reasoningSummary',
			'temperature',
			'seed',
			'stop',
			'storeResponse',
			'timeout',
			'topP',
			'truncation',
		]);
	});
});

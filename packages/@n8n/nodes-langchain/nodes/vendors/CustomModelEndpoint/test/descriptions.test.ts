import type { INodeProperties } from 'n8n-workflow';

import { actionNodeOptions } from '../descriptions';

import {
	chatCompletionsOptions,
	CHAT_COMPLETIONS_FORMAT,
	RESPONSES_FORMAT,
} from '@utils/custom-model-endpoint/descriptions';

describe('actionNodeOptions', () => {
	const offered = actionNodeOptions.options as INodeProperties[];

	it('carries every shared gateway option it does not replace', () => {
		const inherited = chatCompletionsOptions.filter(
			({ name }) => !['maxTokens', 'maxRetries'].includes(name),
		);

		expect(offered).toEqual(expect.arrayContaining(inherited));
	});

	// This node sends Chat Completions alone, so a Responses option added to the shared
	// list later must not reach it: the gate reads `/apiFormat`, which this node has not got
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

	// Anything left ungated reaches both routes, so it has to be a field both accept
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

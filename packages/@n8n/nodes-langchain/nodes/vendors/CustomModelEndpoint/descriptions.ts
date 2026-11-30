import type { INodeProperties } from 'n8n-workflow';

import {
	bothFormatOptions,
	CHAT_COMPLETIONS_FORMAT,
	RESPONSES_FORMAT,
} from '@utils/custom-model-endpoint/descriptions';

export const messagesField: INodeProperties = {
	displayName: 'Messages',
	name: 'messages',
	type: 'fixedCollection',
	typeOptions: { multipleValues: true, sortable: true },
	placeholder: 'Add Message',
	default: { message: [{ role: 'user', content: '' }] },
	description: 'The conversation to send, in order',
	displayOptions: { show: { apiFormat: [CHAT_COMPLETIONS_FORMAT] } },
	options: [
		{
			displayName: 'Message',
			name: 'message',
			values: [
				{
					displayName: 'Role',
					name: 'role',
					type: 'options',
					options: [
						{ name: 'System', value: 'system' },
						{ name: 'User', value: 'user' },
						{ name: 'Assistant', value: 'assistant' },
					],
					default: 'user',
				},
				{
					displayName: 'Content',
					name: 'content',
					type: 'string',
					typeOptions: { rows: 3 },
					default: '',
				},
			],
		},
	],
};

/** Responses takes one instruction and one input, where Chat Completions takes a list. */
export const instructionsField: INodeProperties = {
	displayName: 'Instructions',
	name: 'instructions',
	type: 'string',
	typeOptions: { rows: 2 },
	default: '',
	description: 'How the model should behave, sent as the instructions of the request',
	displayOptions: { show: { apiFormat: [RESPONSES_FORMAT] } },
};

export const inputField: INodeProperties = {
	displayName: 'Input',
	name: 'input',
	type: 'string',
	typeOptions: { rows: 3 },
	default: '',
	required: true,
	description: 'The prompt to send',
	displayOptions: { show: { apiFormat: [RESPONSES_FORMAT] } },
};

/**
 * The action node carries both token caps as separate fields rather than the one
 * auto-switching field the chat model uses: here the user is writing the request
 * body themselves, and a gateway in front of several providers may accept only one
 * of the two whatever the model name suggests. Responses takes neither, it has
 * Max Output Tokens of its own in the shared list.
 */
const tokenCapFields: INodeProperties[] = [
	{
		displayName: 'Max Completion Tokens',
		name: 'maxCompletionTokens',
		type: 'number',
		default: -1,
		description: 'The cap on the tokens generated, sent as max_completion_tokens',
		displayOptions: { show: { '/apiFormat': [CHAT_COMPLETIONS_FORMAT] } },
	},
	{
		displayName: 'Maximum Number of Tokens',
		name: 'maxTokens',
		type: 'number',
		default: -1,
		description: 'The cap on the tokens generated, sent as max_tokens',
		displayOptions: { show: { '/apiFormat': [CHAT_COMPLETIONS_FORMAT] } },
	},
];

/** Responses fields the sub-node has no use for, so they are not in the shared list. */
const responsesOnlyFields: INodeProperties[] = [
	{
		displayName: 'Metadata',
		name: 'metadata',
		type: 'json',
		default: '',
		placeholder: '{ "run": "nightly" }',
		description:
			'Key-value pairs stored on the response, for your own filtering later. Every value is text.',
		displayOptions: { show: { '/apiFormat': [RESPONSES_FORMAT] } },
	},
	{
		displayName: 'Previous Response ID',
		name: 'previousResponseId',
		type: 'string',
		default: '',
		description: 'The ID of the response to continue from, so the model keeps the thread',
		displayOptions: { show: { '/apiFormat': [RESPONSES_FORMAT] } },
	},
];

/** The chat model's single auto-switching cap, and a retry count the node does not own. */
const REPLACED = new Set(['maxTokens', 'maxRetries']);

export const actionNodeOptions: INodeProperties = {
	displayName: 'Options',
	name: 'options',
	type: 'collection',
	placeholder: 'Add Option',
	description: 'Additional options to add',
	default: {},
	options: [
		...bothFormatOptions.filter(({ name }) => !REPLACED.has(name)),
		...tokenCapFields,
		...responsesOnlyFields,
	].sort((left, right) => left.displayName.localeCompare(right.displayName)),
};

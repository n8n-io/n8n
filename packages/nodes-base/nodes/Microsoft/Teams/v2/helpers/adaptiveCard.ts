import { randomUUID } from 'node:crypto';

import { isRecord } from '@n8n/utils/is-record';
import type { IExecuteFunctions } from 'n8n-workflow';
import { jsonParse, NodeOperationError } from 'n8n-workflow';

export type ChatMessageBody = {
	body: {
		contentType: 'html';
		content: string;
	};
	attachments: Array<{
		id: string;
		contentType: 'application/vnd.microsoft.card.adaptive';
		contentUrl: null;
		content: string;
	}>;
};

const MAX_ENVELOPE_BYTES = 102400;

function isUnsupportedActionType(type: string): boolean {
	return type.startsWith('Action.') && type !== 'Action.OpenUrl';
}

type UnsupportedAction = { type: string; path: string };

/**
 * Graph messages can run only `Action.OpenUrl`. Other actions need a bot, so a card that carries
 * one either fails or renders a control that does nothing. Walk the whole card and flag any object
 * whose `type` is an `Action.*` other than `Action.OpenUrl`, so nested carriers such as
 * `Input.Text.inlineAction`, `refresh.action` and `selectAction` are covered too. The `data`
 * property is a user payload blob, so its subtree is skipped. `path` points at the offending node.
 */
function findUnsupportedAction(value: unknown, path = ''): UnsupportedAction | undefined {
	if (Array.isArray(value)) {
		for (let index = 0; index < value.length; index++) {
			const found = findUnsupportedAction(value[index], `${path}[${index}]`);
			if (found !== undefined) return found;
		}
		return undefined;
	}

	if (!isRecord(value)) return undefined;

	if (typeof value.type === 'string' && isUnsupportedActionType(value.type)) {
		return { type: value.type, path };
	}

	for (const [key, child] of Object.entries(value)) {
		if (key === 'data') continue;
		const childPath = path === '' ? key : `${path}.${key}`;
		const found = findUnsupportedAction(child, childPath);
		if (found !== undefined) return found;
	}

	return undefined;
}

/**
 * Builds the Graph message envelope for an Adaptive Card. The card may arrive as an object or
 * as a JSON string. The card must be an object with `type: "AdaptiveCard"`, it must not carry an
 * interactive action that needs a bot, and the serialized envelope must stay under a conservative
 * ceiling; Graph's actual limit is lower and will reject first.
 */
export function buildAdaptiveCardMessage(
	this: IExecuteFunctions,
	cardInput: unknown,
	itemIndex: number,
): ChatMessageBody {
	let parsed: unknown = cardInput;

	if (typeof cardInput === 'string') {
		try {
			parsed = jsonParse<unknown>(cardInput);
		} catch {
			throw new NodeOperationError(this.getNode(), 'The adaptive card must be valid JSON', {
				itemIndex,
			});
		}
	}

	if (!isRecord(parsed)) {
		throw new NodeOperationError(this.getNode(), 'The adaptive card must be a JSON object', {
			itemIndex,
		});
	}

	if (parsed.type !== 'AdaptiveCard') {
		throw new NodeOperationError(
			this.getNode(),
			'The adaptive card must have type "AdaptiveCard"',
			{
				itemIndex,
			},
		);
	}

	const unsupportedAction = findUnsupportedAction(parsed);
	if (unsupportedAction !== undefined) {
		throw new NodeOperationError(
			this.getNode(),
			`The adaptive card contains an unsupported action: ${unsupportedAction.type}`,
			{
				itemIndex,
				description: `Microsoft Graph messages support only Action.OpenUrl. Unsupported action at ${unsupportedAction.path}. Use a bot to handle other actions.`,
			},
		);
	}

	const id = randomUUID();
	const envelope: ChatMessageBody = {
		body: {
			contentType: 'html',
			content: `<attachment id="${id}"></attachment>`,
		},
		attachments: [
			{
				id,
				contentType: 'application/vnd.microsoft.card.adaptive',
				contentUrl: null,
				content: JSON.stringify(parsed),
			},
		],
	};

	if (Buffer.byteLength(JSON.stringify(envelope), 'utf8') > MAX_ENVELOPE_BYTES) {
		throw new NodeOperationError(
			this.getNode(),
			'The adaptive card exceeds the size limit for Teams messages',
			{ itemIndex },
		);
	}

	return envelope;
}

import type { ModelMessage } from 'ai';

import { filterLlmMessages, isRuntimeMessage, markRuntimeMessage } from '../../../sdk/message';
import { toAiMessages } from '../../model/messages';
import { AgentMessageList } from '../../model/message-list';
import {
	lastUserMessageText,
	withLastUserMessageText,
	withStoredUserText,
} from '../model-call-content';

describe('lastUserMessageText', () => {
	it('skips a runtime cue after the user message', () => {
		const messages = toAiMessages(
			filterLlmMessages([
				{ role: 'user', content: [{ type: 'text', text: 'Call 555-0100' }] },
				{
					type: 'custom',
					data: {
						type: 'n8n:runtime-context-cue',
						cueIds: ['cue-1'],
						content: 'Use the ledger.',
					},
				},
			]),
		);

		expect(lastUserMessageText(messages)).toBe('Call 555-0100');
		expect(JSON.stringify(messages)).toContain('Use the ledger.');
	});

	it('skips a copied runtime reminder', () => {
		const reminder = markRuntimeMessage({
			role: 'user' as const,
			content: '<system-reminder>Continue the tool.</system-reminder>',
		});
		const messages: ModelMessage[] = [
			{ role: 'user', content: [{ type: 'text', text: 'Call 555-0100' }] },
			{ ...reminder },
		];

		expect(isRuntimeMessage(messages[1])).toBe(true);
		expect(lastUserMessageText(messages)).toBe('Call 555-0100');
	});
});

describe('withLastUserMessageText', () => {
	it('rewrites the user message and leaves the runtime cue', () => {
		const messages = toAiMessages(
			filterLlmMessages([
				{ role: 'user', content: [{ type: 'text', text: 'Call 555-0100' }] },
				{
					type: 'custom',
					data: {
						type: 'n8n:runtime-skill-update',
						skillUpdate: {
							skillId: 'skill-1',
							version: 'v2',
							content: 'Load the skill again.',
						},
					},
				},
			]),
		);

		const rewritten = withLastUserMessageText(messages, 'Call [phone]');

		expect(lastUserMessageText(rewritten)).toBe('Call [phone]');
		expect(JSON.stringify(rewritten)).toContain('Load the skill again.');
		expect(JSON.stringify(rewritten)).not.toContain('555-0100');
	});
});

describe('withStoredUserText', () => {
	it('replaces the stored user text and keeps a file label and observation notes', () => {
		const list = new AgentMessageList();
		list.observationLogMemory = 'Remember 555-0199';
		list.observationLogPlacement = 'message';
		list.addInput([
			{
				role: 'user',
				content: [
					{ type: 'text', text: 'Call 555-0100' },
					{
						type: 'file',
						mediaType: 'text/plain',
						data: new Uint8Array([1]),
						fileRef: { id: 'file-1', fileName: 'note.txt' },
					},
				],
			},
		]);
		const storedTextParts = list.lastUserTextParts() ?? [];

		const rewritten = withStoredUserText(
			list.forLlm('base').messages,
			storedTextParts,
			'Call [phone]',
		);
		const modelCopy = JSON.stringify(rewritten);

		expect(modelCopy).toContain('Call [phone]');
		expect(modelCopy).not.toContain('555-0100');
		expect(modelCopy).toContain('Remember 555-0199');
		expect(modelCopy.split('File attachment')).toHaveLength(2);
		expect(modelCopy).toContain('fileId: file-1');
	});
});

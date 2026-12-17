import type * as AiImport from 'ai';
import type { LanguageModel } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';

import type { BuiltTelemetry } from '../../types';
import {
	generateTitleAndEmojiFromMessage,
	generateTitleFromMessage,
} from '../memory/title-generation';

type GenerateTextCall = {
	instructions?: string;
	messages: Array<{ role: string; content: string }>;
	telemetry?: Record<string, unknown>;
	providerOptions?: Record<string, Record<string, unknown>>;
};

type GenerateTextResult = { text: string; usage?: { totalTokens?: number } };

const { mockGenerateText } = vi.hoisted(() => ({
	mockGenerateText: vi.fn<(...args: [GenerateTextCall]) => Promise<GenerateTextResult>>(),
}));

vi.mock('ai', async () => {
	const actual = await vi.importActual<typeof AiImport>('ai');
	return {
		...actual,
		generateText: async (call: GenerateTextCall) => {
			const result = await mockGenerateText(call);
			return { ...result, finalStep: { providerMetadata: undefined } };
		},
	};
});

const fakeModel = {} as LanguageModel;

describe('generateTitleFromMessage', () => {
	beforeEach(() => {
		mockGenerateText.mockReset();
	});

	it('returns null for empty input without calling the LLM', async () => {
		const result = await generateTitleFromMessage(fakeModel, '   ');
		expect(result).toBeNull();
		expect(mockGenerateText).not.toHaveBeenCalled();
	});

	it('returns null for trivial greetings without calling the LLM', async () => {
		const result = await generateTitleFromMessage(fakeModel, 'hey');
		expect(result).toBeNull();
		expect(mockGenerateText).not.toHaveBeenCalled();
	});

	it('returns null for short multi-word messages without calling the LLM', async () => {
		const result = await generateTitleFromMessage(fakeModel, 'hi there');
		expect(result).toBeNull();
		expect(mockGenerateText).not.toHaveBeenCalled();
	});

	it('strips markdown heading prefixes from the LLM response', async () => {
		mockGenerateText.mockResolvedValue({ text: '# Daily Berlin rain alert' });
		const result = await generateTitleFromMessage(
			fakeModel,
			'Build a daily Berlin rain alert workflow',
		);
		expect(result).toBe('Daily Berlin rain alert');
	});

	it('strips inline emphasis markers from the LLM response', async () => {
		mockGenerateText.mockResolvedValue({ text: 'Your **Berlin** rain alert' });
		const result = await generateTitleFromMessage(
			fakeModel,
			'Build a daily Berlin rain alert workflow',
		);
		expect(result).toBe('Your Berlin rain alert');
	});

	it('strips <think> reasoning blocks from the LLM response', async () => {
		mockGenerateText.mockResolvedValue({
			text: '<think>Let me think about this</think>Deploy release pipeline',
		});
		const result = await generateTitleFromMessage(
			fakeModel,
			'Help me set up an automated deploy pipeline',
		);
		expect(result).toBe('Deploy release pipeline');
	});

	it('strips surrounding quotes from the LLM response', async () => {
		mockGenerateText.mockResolvedValue({ text: '"Build Gmail to Slack workflow"' });
		const result = await generateTitleFromMessage(
			fakeModel,
			'Build a workflow that forwards Gmail to Slack',
		);
		expect(result).toBe('Build Gmail to Slack workflow');
	});

	it('truncates titles longer than 80 characters at a word boundary', async () => {
		mockGenerateText.mockResolvedValue({
			text: 'Create a data table for users, then build a workflow that syncs them to our CRM every hour',
		});
		const result = await generateTitleFromMessage(
			fakeModel,
			'Create a data table for users and sync them to our CRM every hour with error alerting',
		);
		expect(result).not.toBeNull();
		expect(result!.length).toBeLessThanOrEqual(81);
		expect(result!.endsWith('\u2026')).toBe(true);
	});

	it('returns null when the LLM returns empty text', async () => {
		mockGenerateText.mockResolvedValue({ text: '   ' });
		const result = await generateTitleFromMessage(
			fakeModel,
			'Build a daily Berlin rain alert workflow',
		);
		expect(result).toBeNull();
	});

	it('passes the default instructions to the LLM', async () => {
		mockGenerateText.mockResolvedValue({ text: 'Berlin rain alert' });
		await generateTitleFromMessage(fakeModel, 'Build a daily Berlin rain alert workflow');
		const call = mockGenerateText.mock.calls[0][0];
		expect(call.instructions).toContain('markdown');
		expect(call.instructions).toContain('sentence case');
	});

	it('accepts custom instructions', async () => {
		mockGenerateText.mockResolvedValue({ text: 'Custom title' });
		await generateTitleFromMessage(fakeModel, 'Build a daily Berlin rain alert workflow', {
			instructions: 'Custom system prompt',
		});
		const call = mockGenerateText.mock.calls[0][0];
		expect(call.instructions).toBe('Custom system prompt');
	});

	it('passes generic telemetry to the title LLM call', async () => {
		mockGenerateText.mockResolvedValue({ text: 'Berlin rain alert' });
		const telemetry: BuiltTelemetry = {
			enabled: true,
			functionId: 'instance-ai.thread-title',
			metadata: { thread_id: 'thread-1' },
			recordInputs: true,
			recordOutputs: false,
			runtimeRootSpanEnabled: false,
			integrations: [],
		};

		await generateTitleFromMessage(fakeModel, 'Build a daily Berlin rain alert workflow', {
			telemetry,
		});

		const call = mockGenerateText.mock.calls[0][0];
		expect(call.telemetry).toEqual({
			isEnabled: true,
			functionId: 'instance-ai.thread-title',
			recordInputs: true,
			recordOutputs: false,
			integrations: undefined,
		});
	});

	it('counts title generation tokens when usage is available', async () => {
		mockGenerateText.mockResolvedValue({ text: 'Berlin rain alert', usage: { totalTokens: 9 } });
		const counter = {
			incrementMessageCount: vi.fn(),
			incrementToolCallCount: vi.fn(),
			incrementTokenCount: vi.fn(),
		};

		await generateTitleFromMessage(fakeModel, 'Build a daily Berlin rain alert workflow', {
			executionCounter: counter,
		});

		expect(counter.incrementTokenCount).toHaveBeenCalledWith(9);
		expect(counter.incrementMessageCount).not.toHaveBeenCalled();
		expect(counter.incrementToolCallCount).not.toHaveBeenCalled();
	});

	it('wraps the user message in a title-generation instruction so the model does not answer it', async () => {
		mockGenerateText.mockResolvedValue({ text: 'Berlin rain alert' });
		await generateTitleFromMessage(fakeModel, 'Build a daily Berlin rain alert workflow');
		const call = mockGenerateText.mock.calls[0][0];
		expect(call.messages[0].role).toBe('user');
		expect(call.messages[0].content).toContain('Generate a title');
		expect(call.messages[0].content).toContain('<message>');
		expect(call.messages[0].content).toContain('Build a daily Berlin rain alert workflow');
		expect(call.messages[0].content).toContain('</message>');
	});

	it('drops a streamed code fence and everything after it', async () => {
		mockGenerateText.mockResolvedValue({
			text: 'Here\'s your chat workflow with the requested configuration:\n\n```json\n{\n  "nodes": []\n}\n```',
		});
		const result = await generateTitleFromMessage(
			fakeModel,
			'build me a chat workflow with openai',
		);
		expect(result).toBe("Here's your chat workflow with the requested configuration");
		expect(result).not.toContain('```');
		expect(result).not.toContain('\n');
	});

	it('collapses embedded newlines and stray backticks into a single-line title', async () => {
		mockGenerateText.mockResolvedValue({
			text: 'Scryfall\nrandom `card` workflow',
		});
		const result = await generateTitleFromMessage(
			fakeModel,
			'build a workflow that queries Scryfall for a random card',
		);
		expect(result).toBe('Scryfall random card workflow');
	});
});

describe('generateTitleAndEmojiFromMessage', () => {
	beforeEach(() => {
		mockGenerateText.mockReset();
	});

	it('wraps the user message as conversation context so the model does not answer it', async () => {
		mockGenerateText.mockResolvedValue({ text: '{"title":"Berlin rain alert","emoji":"rain"}' });
		await generateTitleAndEmojiFromMessage(fakeModel, 'Build a daily Berlin rain alert workflow');

		const call = mockGenerateText.mock.calls[0][0];
		expect(call.messages[0]).toEqual({
			role: 'user',
			content: `
Here's the conversation:
<conversation>
Build a daily Berlin rain alert workflow
</conversation>`,
		});
	});

	it('passes low effort providerOptions for Claude 5+ LanguageModels', async () => {
		mockGenerateText.mockResolvedValue({ text: '{"title":"Berlin rain alert","emoji":"rain"}' });
		const anthropicModel = new MockLanguageModelV3({
			provider: 'anthropic.messages',
			modelId: 'claude-haiku-5-5',
		});

		await generateTitleFromMessage(anthropicModel, 'Build a daily Berlin rain alert workflow');
		await generateTitleAndEmojiFromMessage(
			anthropicModel,
			'Build a daily Berlin rain alert workflow',
		);

		expect(mockGenerateText.mock.calls[0][0].providerOptions).toEqual({
			anthropic: { effort: 'low' },
		});
		expect(mockGenerateText.mock.calls[1][0].providerOptions).toEqual({
			anthropic: { effort: 'low' },
		});
	});
});

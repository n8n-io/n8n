import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { AIMessage } from '@langchain/core/messages';
import { PromptTemplate } from '@langchain/core/prompts';
import type { INode, ISupplyDataFunctions } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod/v3';

import { N8nOutputFixingParser } from './N8nOutputFixingParser';
import { N8nStructuredOutputParser } from './N8nStructuredOutputParser';

describe('N8nOutputFixingParser', () => {
	const createParser = (retryResult: unknown) => {
		const mockContext = mock<ISupplyDataFunctions>();
		mockContext.addInputData.mockReturnValue({ index: 0 });
		mockContext.getNode.mockReturnValue(mock<INode>({ name: 'Structured Output Parser' }));

		const schema = z.object({
			output: z.object({
				city: z.string(),
			}),
		});
		const structuredParser = new N8nStructuredOutputParser(mockContext, schema);
		const model = mock<BaseLanguageModel>();
		const prompt = PromptTemplate.fromTemplate('{instructions}\n{completion}\n{error}');
		const fixingParser = new N8nOutputFixingParser(mockContext, model, structuredParser, prompt);

		fixingParser.getRetryChain = vi.fn().mockReturnValue({
			invoke: vi.fn().mockResolvedValue(retryResult),
		});

		return fixingParser;
	};

	it('extracts text from content-block AIMessage returned by the auto-fix model', async () => {
		const multiBlockReply = new AIMessage({
			content: [
				{ type: 'thinking', thinking: 'Let me fix the JSON.', signature: 'sig_1' },
				{ type: 'text', text: '{"output":{"city":"Berlin"}}' },
			],
		});
		const parser = createParser(multiBlockReply);

		const result = await parser.parse('not valid json');

		expect(result).toEqual({ output: { city: 'Berlin' } });
	});

	it('handles string completions returned by non-chat retry models', async () => {
		const parser = createParser('{"output":{"city":"Paris"}}');

		const result = await parser.parse('not valid json');

		expect(result).toEqual({ output: { city: 'Paris' } });
	});
});

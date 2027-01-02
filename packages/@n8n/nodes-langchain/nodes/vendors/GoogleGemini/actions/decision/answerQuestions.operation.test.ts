import type { IExecuteFunctions, INode } from 'n8n-workflow';
import { requestUrl } from 'n8n-workflow';
import { mock, mockDeep, mockReset } from 'vitest-mock-extended';

import { execute } from './answerQuestions.operation';

describe('Google Gemini Decision: Answer Questions', () => {
	const executeFunctionsMock = mockDeep<IExecuteFunctions>();
	const input = 'The blue mug I ordered on Monday arrived cracked on Wednesday.';
	let questions: Array<Record<string, unknown>>;

	beforeEach(() => {
		mockReset(executeFunctionsMock);
		executeFunctionsMock.getNode.mockReturnValue(mock<INode>({ typeVersion: 1.2 }));
		executeFunctionsMock.getCredentials.mockResolvedValue({});
		questions = [
			{ name: 'is_damaged', type: 'noul', instructions: 'Did the item arrive damaged?' },
			{
				name: 'queue',
				type: 'choice',
				instructions: 'Which support queue should handle this message?',
				criteria: '{"billing": "Payment questions", "replacements": "Damaged items"}',
			},
			{
				name: 'severity',
				type: 'score',
				instructions: 'How severe is the problem?',
				criteria: ['Cosmetic', 'Item unusable'],
			},
		];
		executeFunctionsMock.getNodeParameter.mockImplementation((parameter, _itemIndex, fallback) => {
			const parameters: Record<string, unknown> = {
				modelId: 'models/gemini-decision-1',
				inputType: 'text',
				input,
				defineQuestions: 'fields',
				'questions.values': questions,
			};
			return parameters[parameter] ?? fallback;
		});
	});

	it('should send the questions to the Decisions API and return the response', async () => {
		const response = {
			answers: {
				is_damaged: { type: 'noul', noul: 0.97, confidence: 0.97 },
			},
			usage: { total_input_tokens: 100, total_output_tokens: 0, total_tokens: 100 },
		};
		executeFunctionsMock.helpers.httpRequestWithAuthentication.mockResolvedValue(response);

		const result = await execute.call(executeFunctionsMock, 0);

		expect(executeFunctionsMock.helpers.httpRequestWithAuthentication).toHaveBeenCalledWith(
			'googlePalmApi',
			expect.objectContaining({
				method: 'POST',
				url: requestUrl`https://generativelanguage.googleapis.com/v1beta/decisions`,
				body: {
					model: 'models/gemini-decision-1',
					input,
					questions: {
						is_damaged: { type: 'noul', instructions: 'Did the item arrive damaged?' },
						queue: {
							type: 'choice',
							instructions: 'Which support queue should handle this message?',
							criteria: { billing: 'Payment questions', replacements: 'Damaged items' },
						},
						severity: {
							type: 'score',
							instructions: 'How severe is the problem?',
							criteria: ['Cosmetic', 'Item unusable'],
						},
					},
				},
			}),
		);
		expect(result).toEqual([{ json: response, pairedItem: { item: 0 } }]);
	});

	it('should reject a duplicate question name without sending a request', async () => {
		questions.push({ name: 'queue', type: 'noul', instructions: 'Is this a refund request?' });

		await expect(execute.call(executeFunctionsMock, 0)).rejects.toThrow(
			'Question name "queue" is used twice',
		);
		expect(executeFunctionsMock.helpers.httpRequestWithAuthentication).not.toHaveBeenCalled();
	});

	it('should reject Questions (JSON) that is not an object without sending a request', async () => {
		executeFunctionsMock.getNodeParameter.mockImplementation((parameter, _itemIndex, fallback) => {
			const parameters: Record<string, unknown> = {
				modelId: 'models/gemini-decision-1',
				inputType: 'text',
				input,
				defineQuestions: 'json',
				questionsJson: 'null',
			};
			return parameters[parameter] ?? fallback;
		});

		await expect(execute.call(executeFunctionsMock, 0)).rejects.toThrow(
			'Questions (JSON) must be an object',
		);
		expect(executeFunctionsMock.helpers.httpRequestWithAuthentication).not.toHaveBeenCalled();
	});
});

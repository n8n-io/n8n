import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { SystemMessage } from '@langchain/core/messages';
import { ChatPromptTemplate, HumanMessagePromptTemplate } from '@langchain/core/prompts';
import type { Runnable, RunnableConfig } from '@langchain/core/runnables';
import { RunnableSequence } from '@langchain/core/runnables';
import { OperationalError } from '@n8n/errors';
import type { z } from 'zod/v3';

import type { SimpleWorkflow } from '../../../src/types/workflow';

interface EvaluatorChainInput {
	userPrompt: string;
	generatedWorkflow: string;
	referenceSection: string;
	agentTextResponse?: string;
	workflowBefore?: string;
}

export interface EvaluatorInvokeInput {
	userPrompt: string;
	generatedWorkflow: SimpleWorkflow;
	existingWorkflow?: SimpleWorkflow;
	referenceWorkflows?: SimpleWorkflow[];
	agentTextResponse?: string;
}

export function createEvaluatorChain<TResult extends Record<string, unknown>>(
	llm: BaseChatModel,
	schema: z.ZodType<TResult>,
	systemPrompt: string,
	humanTemplate: string,
): RunnableSequence<EvaluatorChainInput, TResult> {
	if (!llm.bindTools) {
		throw new OperationalError("LLM doesn't support binding tools");
	}

	const prompt = ChatPromptTemplate.fromMessages([
		new SystemMessage(systemPrompt),
		HumanMessagePromptTemplate.fromTemplate(humanTemplate),
	]);

	const llmWithStructuredOutput = llm.withStructuredOutput<TResult>(schema);

	return RunnableSequence.from<EvaluatorChainInput, TResult>([prompt, llmWithStructuredOutput]);
}

export async function invokeEvaluatorChain<TResult>(
	chain: Runnable<EvaluatorChainInput, TResult>,
	input: EvaluatorInvokeInput,
	config?: RunnableConfig,
): Promise<TResult> {
	const referenceSection =
		input.referenceWorkflows && input.referenceWorkflows.length > 0
			? `<reference_workflows>\n${JSON.stringify(input.referenceWorkflows, null, 2)}\n</reference_workflows>`
			: '';

	return await chain.invoke(
		{
			userPrompt: input.userPrompt,
			generatedWorkflow: JSON.stringify(input.generatedWorkflow, null, 2),
			referenceSection,
			agentTextResponse: input.agentTextResponse ?? '',
			workflowBefore: input.existingWorkflow
				? JSON.stringify(input.existingWorkflow, null, 2)
				: '{"nodes": [], "connections": {}}',
		},
		config,
	);
}

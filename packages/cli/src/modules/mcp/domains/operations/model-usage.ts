import {
	MODEL_USAGE_TOP_GROUPS,
	ModelUsageCallsQueryDto,
	ModelUsageRangeQueryDto,
	type ModelUsageCallItem,
} from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import type { ModelUsageService } from '@n8n/backend-module-model-usage';
import { Container } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';
import { z } from 'zod';

import { editorRead } from './access';
import { type Operation, OperationError } from '../../operation';

function enabled() {
	const modules = Container.get(ModuleRegistry);
	return modules.isActive('model-usage') && modules.settings.get('model-usage')?.enabled === true;
}

async function query<T>(read: (service: ModelUsageService) => Promise<T>) {
	const usage = await import('@n8n/backend-module-model-usage');
	const { ModelUsageService } = await usage.loadModelUsageService();
	try {
		return await read(Container.get(ModelUsageService));
	} catch (error) {
		if (!(error instanceof BadRequestError)) throw error;
		throw new OperationError(
			'Use a positive range within the retention period and at most one year.',
		);
	}
}

const range = ModelUsageRangeQueryDto.schema.shape;
const { sortBy, sortOrder } = ModelUsageCallsQueryDto.schema.shape;

function callDetails(call: ModelUsageCallItem) {
	return {
		callId: call.callId,
		finishedAt: call.finishedAt,
		durationMs: call.durationMs,
		callerType: call.callerType,
		workflowId: call.workflowId,
		workflowName: call.workflowName,
		executionId: call.executionId,
		nodeName: call.nodeName,
		agentId: call.agentId,
		agentName: call.agentName,
		projectId: call.projectId,
		accountableUserId: call.accountableUserId,
		credentialId: call.credentialId,
		managedBy: call.managedBy,
		provider: call.provider,
		model: call.model,
		inputTokens: call.inputTokens,
		outputTokens: call.outputTokens,
		reasoningTokens: call.reasoningTokens,
		cacheReadTokens: call.cacheReadTokens,
		cacheWriteTokens: call.cacheWriteTokens,
		usageEstimated: call.usageEstimated,
		estimatedCostUsd: call.estimatedCostUsd,
	};
}

export function modelUsageActions(): Operation[] {
	return [
		editorRead('modelUsage:read', enabled, {
			name: 'get_model_usage_summary',
			description:
				'Get instance model calls, token use, estimated USD cost and unpriced counts by UTC day and top five spenders per group. Use ISO timestamps from (inclusive) to (exclusive). Cache reads are part of input tokens.',
			input: z.strictObject({
				...range,
				breakdown: z
					.enum(MODEL_USAGE_TOP_GROUPS)
					.optional()
					.describe('Omit to include all groups.'),
			}),
			run: async (_, { breakdown, ...dates }) => {
				const { totals, daily, top } = await query(
					async (service) => await service.getSummary(dates),
				);
				const groups = breakdown ? [breakdown] : MODEL_USAGE_TOP_GROUPS;
				const entries = groups.map((group) => [
					group,
					group === 'user' || group === 'credential'
						? top[group].map(({ label: _label, ...usage }) => usage)
						: top[group],
				]);
				return { totals, daily, top: Object.fromEntries(entries) };
			},
		}),
		editorRead('modelUsage:read', enabled, {
			name: 'list_model_usage_calls',
			description:
				'Page through instance model calls by cost, tokens, duration, provider, model or time. Use ISO timestamps from (inclusive) to (exclusive). A null cost means no price was available.',
			input: z.strictObject({
				...range,
				sortBy,
				sortOrder,
				skip: z.int().min(0).max(1_000_000).default(0),
				take: z.int().min(1).max(100).default(25),
			}),
			run: async (_, input) => {
				const { count, items } = await query(async (service) => await service.listCalls(input));
				return { count, items: items.map(callDetails) };
			},
		}),
	];
}

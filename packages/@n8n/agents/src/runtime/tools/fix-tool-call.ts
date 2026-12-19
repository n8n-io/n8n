import type { ToolCall } from '@ai-sdk/provider-utils';
import { isRecord } from '@n8n/utils/is-record';
import type { InvalidToolInputError, NoSuchToolError, ToolCallRepairFunction, ToolSet } from 'ai';

import {
	findDispatcherForCall,
	isResolvedByLegacyAction,
	resolveToolForCall,
} from './tool-adapter';
import type { BuiltTool } from '../../types';
import { isZodSchema } from '../../utils/zod';

/** The call input without `action`, which a tool split by action does not accept. */
function withoutAction(input: unknown): unknown {
	let value = input;
	if (typeof value === 'string') {
		try {
			value = JSON.parse(value);
		} catch {
			return input;
		}
	}
	if (!isRecord(value)) return input;
	return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'action'));
}

/** A former name that the tool keeps for stored calls only. A new call must stay unknown. */
function isResumeOnlyFormerName(tool: BuiltTool, toolName: string): boolean {
	return tool.legacyResumeOnly !== undefined && tool.name !== toolName;
}

const isZodEmptyObject = (schema: unknown) => {
	if (!isZodSchema(schema)) return false;
	// zod 4 names the type in `_zod.def.type`, zod 3 in `_def.typeName`.
	const isObject =
		'_zod' in schema
			? schema._zod.def.type === 'object'
			: (schema._def as { typeName?: string }).typeName === 'ZodObject';
	const shape = 'shape' in schema && isObject ? schema.shape : undefined;
	if (typeof shape === 'object' && shape !== null && Object.keys(shape).length === 0) {
		return true;
	}
	return false;
};

const isEmptyInputError = (tool: BuiltTool, toolCall: ToolCall<string, unknown>) => {
	const isNullInput = toolCall.input === 'null' || toolCall.input === null;
	const isEmtpyInputError = isZodEmptyObject(tool.inputSchema) && isNullInput;
	return isEmtpyInputError && isNullInput;
};

export const fixToolCall = async (
	options: {
		toolCall: ToolCall<string, unknown>;
		error: NoSuchToolError | InvalidToolInputError;
	},
	toolMap: Map<string, BuiltTool>,
	// eslint-disable-next-line @typescript-eslint/require-await
): ReturnType<ToolCallRepairFunction<NoInfer<ToolSet>>> => {
	if (options.toolCall.providerExecuted) return null;
	const tool = resolveToolForCall(toolMap, options.toolCall.toolName, options.toolCall.input);
	if (tool && isResumeOnlyFormerName(tool, options.toolCall.toolName)) return null;
	if (!tool) {
		// A direct call to a tool from the tool catalog, by its name or a former name, for
		// example after the model reads an older conversation. Run it through its dispatcher.
		if (options.error.name !== 'AI_NoSuchToolError') return null;
		const routed = findDispatcherForCall(
			toolMap,
			options.toolCall.toolName,
			options.toolCall.input,
		);
		if (!routed) return null;
		const target = routed.dispatcher.dispatch?.resolve(routed.input);
		if (target && isResumeOnlyFormerName(target.tool, options.toolCall.toolName)) return null;
		return {
			type: 'tool-call' as const,
			toolCallId: options.toolCall.toolCallId,
			toolName: routed.dispatcher.name,
			input: JSON.stringify(routed.input),
			providerExecuted: false,
			dynamic: options.toolCall.dynamic,
		};
	}

	// The tool map also registers former tool names. A model can still call a
	// tool by a former name, for example after it reads an older conversation.
	const isNoSuchToolError = options.error.name === 'AI_NoSuchToolError';
	if (isNoSuchToolError && tool.name !== options.toolCall.toolName) {
		const input = isResolvedByLegacyAction(tool, options.toolCall.toolName)
			? withoutAction(options.toolCall.input)
			: options.toolCall.input;
		return {
			type: 'tool-call' as const,
			toolCallId: options.toolCall.toolCallId,
			toolName: tool.name,
			input: typeof input === 'string' ? input : JSON.stringify(input ?? {}),
			providerExecuted: false,
			dynamic: options.toolCall.dynamic,
		};
	}

	const isInvalidToolInputError = options.error.name === 'AI_InvalidToolInputError';
	if (!isInvalidToolInputError) return null;

	if (isEmptyInputError(tool, options.toolCall)) {
		return {
			type: 'tool-call' as const,
			toolCallId: options.toolCall.toolCallId,
			toolName: options.toolCall.toolName,
			input: '{}',
			providerExecuted: false,
			dynamic: options.toolCall.dynamic,
		};
	}
	return null;
};

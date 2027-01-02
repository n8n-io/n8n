import { isRecord } from '@n8n/utils/is-record';
import type { ZodIssue } from 'zod/v3';
import type { z as z4 } from 'zod';

import type { BuiltTool } from '../../types';
import { parseWithSchema } from '../../utils/parse';
import { isZodSchema, zodToJsonSchema } from '../../utils/zod';

/**
 * Every model-recoverable input error starts with this text. The AI SDK uses
 * the same wording, and the editor matches it to keep the chat quiet while the
 * model retries.
 */
export const INVALID_TOOL_INPUT_PREFIX = 'Invalid input for tool';

/**
 * The parts of a built tool that an input-error description needs. A handler that
 * validates an input schema of its own can describe the failure with this shape.
 */
export type ToolInputSchemaSource = Pick<BuiltTool, 'name' | 'inputSchema'>;

export function isInvalidToolInputError(error: unknown): boolean {
	return typeof error === 'string' && error.includes(`${INVALID_TOOL_INPUT_PREFIX} `);
}

function formatZodIssue(issue: ZodIssue | z4.core.$ZodIssue): string {
	const at = issue.path.length > 0 ? `\`${issue.path.map(String).join('.')}\`: ` : '';
	if (issue.code === 'unrecognized_keys') {
		return `${at}unknown ${issue.keys.length === 1 ? 'key' : 'keys'} ${issue.keys.map((key) => `\`${key}\``).join(', ')}`;
	}
	return `${at}${issue.message}`;
}

async function describeIssues(
	tool: ToolInputSchemaSource,
	input: unknown,
): Promise<string | undefined> {
	if (!tool.inputSchema) return undefined;
	if (isZodSchema(tool.inputSchema)) {
		const result = await tool.inputSchema.safeParseAsync(input);
		return result.success ? undefined : result.error.issues.map(formatZodIssue).join('; ');
	}
	const result = await parseWithSchema(tool.inputSchema, input);
	return result.success ? undefined : result.error;
}

function allowedKeys(tool: ToolInputSchemaSource): string[] {
	const properties = zodToJsonSchema(tool.inputSchema)?.properties;
	return isRecord(properties) ? Object.keys(properties) : [];
}

/**
 * Builds the tool error that the model gets for an input that does not match
 * the tool schema. It names what is wrong and the keys that the tool accepts,
 * so that the model can correct the call. Returns undefined when the input is
 * valid.
 */
export async function describeInvalidToolInput(
	tool: ToolInputSchemaSource,
	input: unknown,
): Promise<string | undefined> {
	const issues = await describeIssues(tool, input);
	if (issues === undefined) return undefined;

	const keys = allowedKeys(tool);
	return [
		`${INVALID_TOOL_INPUT_PREFIX} ${tool.name}: ${issues}.`,
		keys.length > 0 ? `Allowed keys: ${keys.map((key) => `\`${key}\``).join(', ')}.` : '',
		`Use only the keys in the ${tool.name} schema, with their exact names, and call the tool again.`,
	]
		.filter(Boolean)
		.join(' ');
}

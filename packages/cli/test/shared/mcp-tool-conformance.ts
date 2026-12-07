import { UnexpectedError } from '@n8n/errors';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020';
import type z from 'zod';

import type { ToolDefinition, ToolHandlerResult } from '@/modules/mcp/mcp.types';
import { shapeToStandardSchema } from '@/modules/mcp/tool-schema.util';

// Formats are not checked: clients differ there, and a format is not a shape mismatch.
const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
const validators = new WeakMap<z.ZodRawShape, ValidateFunction>();

function getValidator(outputSchema: z.ZodRawShape) {
	let validate = validators.get(outputSchema);
	if (!validate) {
		const jsonSchema = shapeToStandardSchema(outputSchema)['~standard'].jsonSchema.output({
			target: 'draft-2020-12',
		});
		validate = ajv.compile(jsonSchema);
		validators.set(outputSchema, validate);
	}
	return validate;
}

/**
 * Checks a tool result the way a strict MCP client does: the JSON form of
 * `structuredContent` must conform to the JSON Schema that `tools/list` publishes.
 *
 * The MCP TypeScript SDK client validates `structuredContent` also when `isError` is
 * set, so error results are checked too. A result without `structuredContent` passes
 * only when it is an error.
 */
export function assertConformsToOutputSchema(
	toolName: string,
	outputSchema: z.ZodRawShape,
	result: ToolHandlerResult,
) {
	if ('resultType' in result && result.resultType === 'input_required') return;
	if (!('content' in result)) return;

	if (result.structuredContent === undefined) {
		if (result.isError) return;
		throw new UnexpectedError(
			`Tool ${toolName} has an output schema but returned no structuredContent`,
		);
	}

	const validate = getValidator(outputSchema);
	// Check what the client receives. Unlike deepCopy, a JSON round trip drops `undefined` properties.
	// eslint-disable-next-line n8n-local-rules/no-json-parse-json-stringify
	const wire: unknown = JSON.parse(JSON.stringify(result.structuredContent));
	if (validate(wire)) return;

	const issues = (validate.errors ?? []).map((e) => {
		const extra =
			'additionalProperty' in e.params ? ` '${String(e.params.additionalProperty)}'` : '';
		return `${e.instancePath || '/'} ${e.message}${extra}`;
	});
	throw new UnexpectedError(
		`Tool ${toolName} returned structuredContent that does not match its output schema${result.isError ? ' (error result)' : ''}: ${issues.join('; ')}`,
	);
}

function isToolDefinition(value: unknown): value is ToolDefinition {
	return (
		typeof value === 'object' &&
		value !== null &&
		'config' in value &&
		'handler' in value &&
		typeof value.handler === 'function'
	);
}

function withConformanceCheck(tool: ToolDefinition): ToolDefinition {
	const { outputSchema } = tool.config;
	if (!outputSchema) return tool;

	const { handler } = tool;
	return {
		...tool,
		handler: async (args, extra) => {
			const result = await handler(args, extra);
			assertConformsToOutputSchema(tool.name, outputSchema, result);
			return result;
		},
	};
}

/**
 * Wraps an MCP tool factory so that its tool checks every handler result. The
 * `mcpToolConformance` Vite plugin applies this to each `create*Tool` export in tests.
 */
export function withToolConformanceCheck<Factory>(factory: Factory): Factory {
	if (typeof factory !== 'function') return factory;

	const checkedToolFactory = (...args: unknown[]) => {
		const tool: unknown = factory(...args);
		if (tool instanceof Promise) {
			return tool.then((resolved: unknown) =>
				isToolDefinition(resolved) ? withConformanceCheck(resolved) : resolved,
			);
		}
		return isToolDefinition(tool) ? withConformanceCheck(tool) : tool;
	};
	// The wrapper has the same call signature as the factory it wraps.
	return checkedToolFactory as Factory;
}

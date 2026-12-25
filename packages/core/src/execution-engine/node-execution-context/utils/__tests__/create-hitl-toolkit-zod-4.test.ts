import { DynamicStructuredTool } from '@langchain/core/tools';
import { toJsonSchema } from '@langchain/core/utils/json_schema';
import type { INode } from 'n8n-workflow';
import { z as z4 } from 'zod';
import { z } from 'zod/v3';

import { createHitlToolkit } from '../get-input-connection-data';

const hitlNode: INode = {
	id: 'hitl',
	name: 'HITL Node',
	type: 'test.HitlTool',
	typeVersion: 1,
	position: [0, 0],
	parameters: {
		message: "={{ $fromAI('message', 'Message for the approver', 'string') }}",
		payload: "={{ $fromAI('payload', 'Extra data for the approver', 'json') }}",
	},
};

const wrap = (schema: z.ZodTypeAny | z4.ZodType) =>
	createHitlToolkit(
		new DynamicStructuredTool({
			name: 'gated_tool',
			description: 'Gated tool',
			schema: schema as z4.ZodObject,
			func: async () => 'result',
		}),
		hitlNode,
	).tools[0].schema as { safeParse: (value: unknown) => { success: boolean; data?: unknown } };

const zod3Wrapped = wrap(z.object({ input: z.string() }));
const zod4Wrapped = wrap(z4.object({ input: z4.string() }));

describe('createHitlToolkit with a zod 4 tool keeps the zod 3 HITL validation', () => {
	const toolParameters = { input: 'x' };

	it('accepts an extra key in hitlParameters and strips it, like a zod 3 tool', () => {
		const input = {
			toolParameters,
			hitlParameters: { message: 'ok', payload: { a: 1 }, extra: 'from the model' },
		};

		const expected = {
			toolParameters,
			hitlParameters: { message: 'ok', payload: { a: 1 } },
		};

		expect(zod3Wrapped.safeParse(input).data).toEqual(expected);
		expect(zod4Wrapped.safeParse(input).data).toEqual(expected);
	});

	it('rejects an empty json parameter, like a zod 3 tool', () => {
		const input = { toolParameters, hitlParameters: { message: 'ok', payload: {} } };

		expect(zod3Wrapped.safeParse(input).success).toBe(false);
		expect(zod4Wrapped.safeParse(input).success).toBe(false);
	});

	it('shows the HITL parameters to the model, like a zod 3 tool', () => {
		const zod3JsonSchema = toJsonSchema(zod3Wrapped as z.ZodTypeAny) as {
			properties?: Record<string, unknown>;
			required?: string[];
		};
		const zod4JsonSchema = toJsonSchema(zod4Wrapped as z4.ZodType) as {
			properties?: Record<string, unknown>;
			required?: string[];
		};

		expect(zod4JsonSchema.properties?.hitlParameters).toEqual(
			zod3JsonSchema.properties?.hitlParameters,
		);
		expect(zod4JsonSchema.required).toEqual(zod3JsonSchema.required);
	});

	it('declares the HITL keys in its shape, like a zod 3 tool', () => {
		const hitlKeys = (schema: unknown) =>
			Object.keys(
				(schema as { shape: { hitlParameters: { shape: Record<string, unknown> } } }).shape
					.hitlParameters.shape,
			);

		expect(hitlKeys(zod4Wrapped)).toEqual(hitlKeys(zod3Wrapped));
	});

	it('rejects a call without hitlParameters, like a zod 3 tool', () => {
		const input = { toolParameters };

		expect(zod3Wrapped.safeParse(input).success).toBe(false);
		expect(zod4Wrapped.safeParse(input).success).toBe(false);
	});

	it('rejects a non-object json parameter, like a zod 3 tool', () => {
		const input = { toolParameters, hitlParameters: { message: 'ok', payload: 'not json' } };

		expect(zod3Wrapped.safeParse(input).success).toBe(false);
		expect(zod4Wrapped.safeParse(input).success).toBe(false);
	});
});

describe('createHitlToolkit with a zod 4 tool keeps the zod 3 HITL defaults', () => {
	const defaultsNode: INode = {
		...hitlNode,
		parameters: { count: "={{ $fromAI('count', 'Number of approvers', 'number', 5) }}" },
	};

	const wrapWithDefaults = (schema: z.ZodTypeAny | z4.ZodType) =>
		createHitlToolkit(
			new DynamicStructuredTool({
				name: 'gated_tool',
				description: 'Gated tool',
				schema: schema as z4.ZodObject,
				func: async () => 'result',
			}),
			defaultsNode,
		).tools[0].schema as { safeParse: (value: unknown) => { success: boolean; data?: unknown } };

	const zod3WithDefaults = wrapWithDefaults(z.object({ input: z.string() }));
	const zod4WithDefaults = wrapWithDefaults(z4.object({ input: z4.string() }));
	const toolParameters = { input: 'x' };

	it('fills a missing defaulted parameter, like a zod 3 tool', () => {
		const input = { toolParameters, hitlParameters: {} };
		const expected = { toolParameters, hitlParameters: { count: 5 } };

		expect(zod3WithDefaults.safeParse(input).data).toEqual(expected);
		expect(zod4WithDefaults.safeParse(input).data).toEqual(expected);
	});

	it('does not show a defaulted parameter as required, like a zod 3 tool', () => {
		const hitlJsonSchema = (schema: unknown) =>
			(toJsonSchema(schema as z4.ZodType) as { properties: { hitlParameters: unknown } }).properties
				.hitlParameters;

		expect(hitlJsonSchema(zod4WithDefaults)).toEqual(hitlJsonSchema(zod3WithDefaults));
	});
});

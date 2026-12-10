import type { INode } from 'n8n-workflow';
import { z } from 'zod';
import { zodSchemaToJsonSchema } from '@n8n/ai-utilities/json-schema';

import {
	inferInputSchema,
	listWorkflowInputFields,
} from '@/workflows/callable/callable-workflow-input';

import {
	getFixedWorkflowToolInputs,
	mergeWorkflowToolInput,
	buildWorkflowToolInputSchema,
} from '../workflow-tool-factory';

function makeExecuteWorkflowTrigger(parameters: INode['parameters']): INode {
	return {
		id: 'trigger-1',
		name: 'When Executed by Another Workflow',
		type: 'n8n-nodes-base.executeWorkflowTrigger',
		typeVersion: 1.1,
		position: [0, 0],
		parameters,
	};
}

describe('inferInputSchema — executeWorkflow', () => {
	it('returns a catchall schema for Accept all data (passthrough)', () => {
		const trigger = makeExecuteWorkflowTrigger({
			inputSource: 'passthrough',
			// Stale values must not win over passthrough
			workflowInputs: {
				values: [{ name: 'chatId', type: 'string' }],
			},
		});

		const schema = inferInputSchema(trigger, 'executeWorkflow');
		expect(listWorkflowInputFields(trigger)).toEqual([]);
		expect(schema.parse({ chatId: 123, extra: true })).toEqual({ chatId: 123, extra: true });
	});

	it('builds named optional fields for Define using fields below', () => {
		const trigger = makeExecuteWorkflowTrigger({
			inputSource: 'workflowInputs',
			workflowInputs: {
				values: [
					{ name: 'chatId', type: 'string' },
					{ name: 'shoppingListId', type: 'string' },
					{ name: 'count', type: 'number' },
					{ name: 'tags', type: 'array' },
					{ name: 'meta', type: 'object' },
					{ name: 'anything', type: 'any' },
				],
			},
		});

		const schema = inferInputSchema(trigger, 'executeWorkflow');
		expect(listWorkflowInputFields(trigger).map((f) => f.name)).toEqual([
			'chatId',
			'shoppingListId',
			'count',
			'tags',
			'meta',
			'anything',
		]);

		expect(
			schema.parse({
				chatId: 987654321,
				shoppingListId: 'OySx3QNU0BcCs8yz',
				count: '3',
				tags: ['a'],
				meta: { x: 1 },
				anything: { nested: true },
			}),
		).toEqual({
			chatId: '987654321',
			shoppingListId: 'OySx3QNU0BcCs8yz',
			count: 3,
			tags: ['a'],
			meta: { x: 1 },
			anything: { nested: true },
		});
	});

	it('accepts missing fields as undefined (trigger fills null)', () => {
		const trigger = makeExecuteWorkflowTrigger({
			inputSource: 'workflowInputs',
			workflowInputs: {
				values: [
					{ name: 'chatId', type: 'string' },
					{ name: 'botName', type: 'string' },
				],
			},
		});

		const schema = inferInputSchema(trigger, 'executeWorkflow');
		expect(schema.parse({ chatId: '1' })).toEqual({ chatId: '1' });
	});

	it('uses jsonExample keys only when inputSource is jsonExample', () => {
		const trigger = makeExecuteWorkflowTrigger({
			inputSource: 'jsonExample',
			jsonExample: JSON.stringify({ orderId: 'abc', qty: 2 }),
			workflowInputs: {
				values: [{ name: 'stale', type: 'string' }],
			},
		});

		const schema = inferInputSchema(trigger, 'executeWorkflow');
		expect(listWorkflowInputFields(trigger).map((f) => f.name)).toEqual(['orderId', 'qty']);
		expect(schema.parse({ orderId: 'abc', qty: '2' })).toEqual({ orderId: 'abc', qty: 2 });
	});

	it('ignores stale jsonExample when inputSource is workflowInputs', () => {
		const trigger = makeExecuteWorkflowTrigger({
			inputSource: 'workflowInputs',
			jsonExample: JSON.stringify({ orderId: 'abc' }),
			workflowInputs: {
				values: [{ name: 'chatId', type: 'string' }],
			},
		});

		const schema = inferInputSchema(trigger, 'executeWorkflow');
		expect(listWorkflowInputFields(trigger).map((f) => f.name)).toEqual(['chatId']);
		expect(schema.parse({ chatId: 'x' })).toEqual({ chatId: 'x' });
	});

	it.each([1.1, 1.2, 1.3])(
		'uses declared fields when version %s omits inputSource',
		(typeVersion) => {
			const trigger = makeExecuteWorkflowTrigger({
				workflowInputs: { values: [{ name: 'request' }] },
			});
			trigger.typeVersion = typeVersion;

			const schema = inferInputSchema(trigger, 'executeWorkflow');
			expect(listWorkflowInputFields(trigger)).toEqual([{ name: 'request' }]);
			expect(zodSchemaToJsonSchema(schema)).toMatchObject({
				properties: { request: { type: ['string', 'null'], description: 'request' } },
			});
			expect(schema.parse({ request: 123, extra: true })).toEqual({ request: '123' });
		},
	);

	it('defaults to passthrough when a legacy trigger omits inputSource', () => {
		const trigger = makeExecuteWorkflowTrigger({
			workflowInputs: {
				values: [{ name: 'chatId', type: 'string' }],
			},
		});
		trigger.typeVersion = 1;

		const schema = inferInputSchema(trigger, 'executeWorkflow');
		expect(listWorkflowInputFields(trigger)).toEqual([]);
		expect(schema.parse({ chatId: 123, anything: true })).toEqual({
			chatId: 123,
			anything: true,
		});
	});

	it('returns a closed, empty schema for a non-passthrough trigger with no fields', () => {
		const trigger = makeExecuteWorkflowTrigger({
			inputSource: 'workflowInputs',
			workflowInputs: { values: [] },
		});

		const schema = inferInputSchema(trigger, 'executeWorkflow');
		expect(listWorkflowInputFields(trigger)).toEqual([]);
		// Only passthrough keeps arbitrary keys; an empty declaration is closed.
		expect(zodSchemaToJsonSchema(schema)).toMatchObject({
			type: 'object',
			properties: {},
			additionalProperties: false,
		});
		expect(schema.safeParse({ extra: true }).success).toBe(false);
	});
});

describe('configured workflow tool inputs', () => {
	it('advertises AI inputs and merges configured values', () => {
		const schema = z.object({
			chatId: z.string().optional(),
			shoppingListId: z.string().optional(),
			botName: z.string().optional(),
			count: z.number().optional(),
		});
		const inputs = {
			shoppingListId: { mode: 'fixed' as const, value: 'OySx3QNU0BcCs8yz' },
			botName: { mode: 'fixed' as const, value: 'Jarvis' },
			['__proto__']: { mode: 'fixed' as const, value: { source: 'configured' } },
			chatId: { mode: 'ai' as const, description: 'Input guidance' },
			count: { mode: 'expression' as const, value: '={{ 2 }}' },
			constructor: { mode: 'ai' as const, description: 'Removed input' },
		};

		const fixedInputs = getFixedWorkflowToolInputs(inputs);
		expect(fixedInputs).toEqual({
			shoppingListId: 'OySx3QNU0BcCs8yz',
			botName: 'Jarvis',
			['__proto__']: { source: 'configured' },
		});
		expect(Object.getPrototypeOf(fixedInputs)).toBe(Object.prototype);

		const llmSchema = buildWorkflowToolInputSchema(schema, inputs);
		expect(Object.keys(llmSchema.shape)).toEqual(['chatId']);
		expect(zodSchemaToJsonSchema(llmSchema)).toMatchObject({
			properties: { chatId: { description: inputs.chatId.description } },
		});
		expect(
			mergeWorkflowToolInput(
				llmSchema.parse({ chatId: '42' }) as Record<string, unknown>,
				inputs,
				schema,
				{ count: 2 },
			),
		).toEqual({
			chatId: '42',
			shoppingListId: 'OySx3QNU0BcCs8yz',
			botName: 'Jarvis',
			count: 2,
		});
	});

	it('preserves catchall when omitting fixed keys from an open schema', () => {
		const schema = z.object({}).catchall(z.unknown());
		const inputs = { pinned: { mode: 'fixed' as const, value: 'yes' } };
		const llmSchema = buildWorkflowToolInputSchema(schema, inputs);
		expect(llmSchema.parse({ anything: 1 })).toEqual({ anything: 1 });
		expect(mergeWorkflowToolInput({ anything: 1 }, inputs, schema)).toEqual({
			anything: 1,
			pinned: 'yes',
		});
	});

	it('coerces fixed values to the declared field type via the full schema', () => {
		// A number field with a string fixed value (e.g. from a legacy config)
		// must be coerced to a number before reaching the sub-workflow.
		const schema = z.object({
			count: z.coerce.number().nullable().optional(),
			label: z.coerce.string().nullable().optional(),
			active: z.boolean().nullable().optional(),
		});
		const inputs = {
			count: { mode: 'fixed' as const, value: '3' },
			label: { mode: 'fixed' as const, value: 42 },
			active: { mode: 'fixed' as const, value: true },
		};

		const merged = mergeWorkflowToolInput({}, inputs, schema);
		expect(merged).toEqual({ count: 3, label: '42', active: true });
		expect(typeof merged.count).toBe('number');
		expect(typeof merged.label).toBe('string');
		expect(typeof merged.active).toBe('boolean');
	});

	it('rejects a model key that names a configured input', () => {
		const schema = z.object({
			sides: z.number().optional(),
			label: z.string().optional(),
		});
		const inputs = { label: { mode: 'fixed' as const, value: 'configured' } };

		const llmSchema = buildWorkflowToolInputSchema(schema, inputs);
		const result = llmSchema.safeParse({ sides: 6, label: 'from the model' });

		expect(result.success).toBe(false);
		if (!result.success) expect(result.error.issues[0]?.code).toBe('unrecognized_keys');
	});

	it('rejects an unknown key when no inputs are configured', () => {
		const schema = z.object({ sides: z.number().optional() });

		const llmSchema = buildWorkflowToolInputSchema(schema, undefined);
		const result = llmSchema.safeParse({ sides: 6, extra: true });

		expect(result.success).toBe(false);
		if (!result.success) expect(result.error.issues[0]?.code).toBe('unrecognized_keys');
	});

	it('rejects arbitrary keys for an empty non-passthrough trigger', () => {
		// inferInputSchema returns an empty, closed schema when a non-passthrough
		// trigger declares no fields. The tool factory must keep it closed instead
		// of accepting keys that the trigger would silently drop.
		const schema = z.object({});
		const llmSchema = buildWorkflowToolInputSchema(schema, undefined);

		const result = llmSchema.safeParse({ extra: true });
		expect(result.success).toBe(false);
		if (!result.success) expect(result.error.issues[0]?.code).toBe('unrecognized_keys');
	});

	it('merges configured values after the strict parse', () => {
		const schema = z.object({
			sides: z.number().optional(),
			count: z.number().optional(),
			label: z.string().optional(),
		});
		const inputs = {
			count: { mode: 'expression' as const, value: '={{ 2 }}' },
			label: { mode: 'fixed' as const, value: 'configured' },
		};

		const llmSchema = buildWorkflowToolInputSchema(schema, inputs);
		const parsed = llmSchema.parse({ sides: 6 }) as Record<string, unknown>;

		expect(mergeWorkflowToolInput(parsed, inputs, schema, { count: 2 })).toEqual({
			sides: 6,
			count: 2,
			label: 'configured',
		});
	});
});

import type { BuiltTool, InterruptibleToolContext } from '@n8n/agents';
import { wrapToolForApproval } from '@n8n/agents/tool';
import { z } from 'zod/v3';

import { buildApprovalArgs } from '../../execution-recorder';
import { buildToolRegistry } from '../../tool-registry';
import { withApprovalDescription } from '../approval-description';

function setup(
	inputSchema: BuiltTool['inputSchema'] = z.object({ target: z.string() }),
	metadata?: BuiltTool['metadata'],
) {
	const handler = vi.fn().mockResolvedValue('done');
	const tool: BuiltTool = {
		name: 'write',
		description: 'Write a record',
		inputSchema,
		handler,
		metadata,
		systemInstruction: 'Use exact record names.',
	};
	const suspend = vi.fn().mockResolvedValue('waiting');
	const registry = buildToolRegistry([tool]);
	const context: InterruptibleToolContext = {
		suspend,
		resumeData: undefined,
		approvalContext: {
			approvedKeys: new Set(),
			getDisplayArgs: (name, input) => buildApprovalArgs(input, registry.get(name)),
			onDecision: vi.fn(),
		},
	};
	const wrapped = withApprovalDescription(wrapToolForApproval(tool, { requireApproval: true }));
	return { handler, suspend, context, wrapped };
}

describe('approval descriptions', () => {
	it('tells the model to call approval tools directly and summarize the actual arguments', () => {
		const { wrapped } = setup();

		expect(wrapped.description).toContain('This tool requires approval before it runs.');
		expect(wrapped.systemInstruction).toContain('Use exact record names.');
		expect(wrapped.systemInstruction).toContain('For the tool "write"');
		expect(wrapped.systemInstruction).toContain('Calling the tool requests approval');
		expect(wrapped.systemInstruction).toContain('explicitly require a separate confirmation');
		expect(wrapped.description).toContain(
			'include __approvalDescription based on the arguments you are passing',
		);
		expect(wrapped.inputSchema).toMatchObject({
			properties: {
				__approvalDescription: {
					description: expect.stringContaining('Summarize the arguments in this call'),
				},
			},
		});
	});

	it.each([undefined, '', '   ', 'a'.repeat(501)])(
		'requires a short description (%s)',
		async (description) => {
			const { wrapped, handler, suspend, context } = setup();
			await expect(
				wrapped.handler?.({ target: 'record', __approvalDescription: description }, context),
			).rejects.toThrow();
			expect(handler).not.toHaveBeenCalled();
			expect(suspend).not.toHaveBeenCalled();
		},
	);

	it.each([
		z.object({ target: z.string() }),
		z.preprocess(
			(value) => (typeof value === 'string' ? { target: value } : value),
			z.object({ target: z.string() }),
		),
		{
			type: 'object',
			properties: { target: { type: 'string' } },
			required: ['target'],
			additionalProperties: false,
		},
	] satisfies Array<BuiltTool['inputSchema']>)(
		'shows the description and keeps it out of execution arguments',
		async (schema) => {
			const { wrapped, handler, suspend, context } = setup(schema);
			const input = { target: 'record', __approvalDescription: '  Update the selected record.  ' };
			expect(wrapped.inputSchema).toMatchObject({
				required: ['target', '__approvalDescription'],
			});
			expect(await wrapped.handler?.(input, context)).toBe('waiting');
			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					type: 'approval',
					description: 'Update the selected record.',
					args: { target: 'record' },
				}),
				expect.anything(),
			);
			expect(handler).not.toHaveBeenCalled();
			await wrapped.handler?.(input, {
				...context,
				resumeData: { approved: true },
				suspendPayload: suspend.mock.calls[0][0],
				continuation: suspend.mock.calls[0][1].continuation,
			});
			expect(handler).toHaveBeenCalledWith({ target: 'record' }, expect.anything());
		},
	);

	it('omits the summary when display arguments require redaction without changing execution input', async () => {
		const { wrapped, handler, context, suspend } = setup(
			z.object({ settings: z.object({ password: z.string() }) }),
		);
		const args = { settings: { password: 'example-password' } };
		const input = { ...args, __approvalDescription: 'Set the password to example-password.' };

		await wrapped.handler?.(input, context);
		expect(suspend.mock.calls[0][0]).not.toHaveProperty('description');
		expect(handler).not.toHaveBeenCalled();

		await wrapped.handler?.(input, {
			...context,
			resumeData: { approved: true },
			suspendPayload: suspend.mock.calls[0][0],
			continuation: suspend.mock.calls[0][1].continuation,
		});
		expect(handler).toHaveBeenCalledWith(args, expect.anything());
	});

	it.each([
		{ value: 'configured-private-value', summary: 'Update record.', description: 'Update record.' },
		{ value: 'configured-private-value', summary: 'Use configured-private-value.' },
		{ value: 'Private Code', summary: 'Use PRIVATE\n  CODE.' },
		{ value: 'Code42', summary: 'Use Ｃｏｄｅ４２.' },
		{ value: 'a', summary: 'Update record.', description: 'Update record.' },
		{ value: 42, summary: 'Use code 42.' },
		{ value: 42, summary: 'Use code 142.', description: 'Use code 142.' },
	])(
		'keeps fixed node values masked in the approval request ($summary)',
		async ({ value, summary, description }) => {
			const { wrapped, context, suspend } = setup(undefined, {
				kind: 'node',
				nodeType: 'example',
				nodeParameters: { nodeCredentialType: value },
			});

			await wrapped.handler?.({ target: 'record', __approvalDescription: summary }, context);

			const payload = suspend.mock.calls[0][0];
			expect(payload.args).toEqual({
				parameters: { nodeCredentialType: '[REDACTED]' },
				input: { target: 'record' },
			});
			if (description === undefined) expect(payload).not.toHaveProperty('description');
			else expect(payload.description).toBe(description);
		},
	);

	it.each([
		{ parameter: 'destination', displayed: 'record', description: 'Update record.' },
		{ parameter: 'password', displayed: '[REDACTED]', description: undefined },
	])(
		'uses the displayed node parameters to decide if a summary is visible ($parameter)',
		async ({ parameter, displayed, description }) => {
			const { wrapped, context, suspend } = setup(undefined, {
				kind: 'node',
				nodeType: 'example',
				nodeParameters: { [parameter]: "={{ $fromAI('target') }}" },
			});

			await wrapped.handler?.(
				{ target: 'record', __approvalDescription: 'Update record.' },
				context,
			);

			const payload = suspend.mock.calls[0][0];
			expect(payload.args).toEqual({
				parameters: { [parameter]: displayed },
				input: { target: 'record' },
			});
			if (description === undefined) expect(payload).not.toHaveProperty('description');
			else expect(payload.description).toBe(description);
		},
	);

	it.each([
		'={{ $json.target }}',
		"={{ $json['target'] }}",
		"={{ $fromAI('target', '', 'string', 'record') }}",
	])('omits the summary for a masked expression (%s)', async (alias) => {
		const { wrapped, context, suspend } = setup(undefined, {
			kind: 'node',
			nodeType: 'example',
			nodeParameters: { credentials: [{ alias }] },
		});

		await wrapped.handler?.({ target: 'record', __approvalDescription: 'Update record.' }, context);

		const payload = suspend.mock.calls[0][0];
		expect(payload.args.parameters).toEqual({ credentials: '[REDACTED]' });
		expect(payload).not.toHaveProperty('description');
	});

	it.each([
		'Authorization: Bearer short',
		"={{ $fromAI('header', '', 'string', 'Authorization: Bearer short') }}",
	])('omits the summary when a configured header needs redaction (%s)', async (header) => {
		const { wrapped, context, suspend } = setup(z.object({}), {
			kind: 'node',
			nodeType: 'example',
			nodeParameters: { header },
		});

		await wrapped.handler?.({ __approvalDescription: 'Use the default header.' }, context);

		const payload = suspend.mock.calls[0][0];
		expect(payload.args.parameters).toEqual({ header: 'Authorization: [REDACTED]' });
		expect(payload).not.toHaveProperty('description');
	});

	it('sanitizes the summary independently of the displayed arguments', async () => {
		const { wrapped, context, suspend } = setup();

		await wrapped.handler?.(
			{ target: 'record', __approvalDescription: 'Update record. Authorization: Bearer short' },
			context,
		);

		expect(suspend.mock.calls[0][0]).toMatchObject({
			args: { target: 'record' },
			description: 'Update record. Authorization: [REDACTED]',
		});
	});

	it('preserves original Zod validation and defaults', async () => {
		const { wrapped, context, suspend } = setup(z.object({ target: z.string().default('record') }));
		await wrapped.handler?.({ __approvalDescription: 'Update the selected record.' }, context);
		expect(suspend.mock.calls[0][0].args).toEqual({ target: 'record' });
		await expect(
			wrapped.handler?.(
				{ target: 123, __approvalDescription: 'Update the selected record.' },
				context,
			),
		).rejects.toThrow();
	});

	it('does not require a description for an action without approval', async () => {
		const handler = vi.fn().mockResolvedValue('done');
		const tool = withApprovalDescription({ name: 'respond', description: 'Respond', handler }, [
			'send_message',
		]);
		expect(tool.description).toContain('Actions that require approval: send_message.');
		expect(tool.description).toContain('For these actions only, include __approvalDescription');
		expect(tool.systemInstruction).toContain(
			'Only for these actions of the tool "respond": send_message.',
		);
		expect(tool.inputSchema).toMatchObject({ required: [] });
		await tool.handler?.({ message: 'Hello' }, {});
		expect(handler).toHaveBeenCalledWith({ message: 'Hello' }, expect.anything());
	});

	it('removes approval metadata before cancellation', async () => {
		const onCancellation = vi.fn();
		const tool = withApprovalDescription({
			name: 'write',
			description: 'Write a record',
			onCancellation,
		});
		await tool.onCancellation?.(
			{ target: 'record', __approvalDescription: 'Update the record.' },
			{ cancellation: { message: 'Stop' } },
		);
		expect(onCancellation).toHaveBeenCalledWith(
			{ target: 'record' },
			{ cancellation: { message: 'Stop' } },
		);
	});
});

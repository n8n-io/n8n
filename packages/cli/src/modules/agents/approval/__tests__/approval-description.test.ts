import type { BuiltTool, InterruptibleToolContext } from '@n8n/agents';
import { wrapToolForApproval } from '@n8n/agents/tool';
import { z } from 'zod';

import { withApprovalDescription } from '../approval-description';

function setup(inputSchema: BuiltTool['inputSchema'] = z.object({ target: z.string() })) {
	const handler = vi.fn().mockResolvedValue('done');
	const tool: BuiltTool = { name: 'write', description: 'Write a record', inputSchema, handler };
	const suspend = vi.fn().mockResolvedValue('waiting');
	const context: InterruptibleToolContext = { suspend, resumeData: undefined };
	const wrapped = withApprovalDescription(wrapToolForApproval(tool, { requireApproval: true }));
	return { handler, suspend, context, wrapped };
}

describe('approval descriptions', () => {
	it('tells the model to call approval tools directly and summarize the actual arguments', () => {
		const { wrapped } = setup();

		expect(wrapped.description).toContain('This tool requires approval before it runs.');
		expect(wrapped.description).toContain(
			'Once you have the required inputs, call the tool directly.',
		);
		expect(wrapped.description).toContain('Do not ask for a separate confirmation in chat');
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
		const tool = withApprovalDescription(
			{ name: 'respond', description: 'Respond', handler },
			() => false,
		);
		expect(tool.description).toContain('For those actions only');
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

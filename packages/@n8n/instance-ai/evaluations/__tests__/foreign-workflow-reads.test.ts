import { findForeignWorkflowReads } from '../outcome/foreign-reads';
import type { CapturedToolCall } from '../types';

function call(
	toolName: string,
	args: Record<string, unknown>,
	outcome: { result?: unknown; error?: string } = { result: { success: true } },
): CapturedToolCall {
	return {
		toolCallId: `${toolName}-${String(Math.random())}`,
		toolName,
		args,
		durationMs: 0,
		...outcome,
	};
}

const created = call(
	'build-workflow',
	{ filePath: 'src/workflows/digest.workflow.ts', name: 'Daily Email Digest' },
	{ result: { success: true, workflowId: 'mine' } },
);

describe('findForeignWorkflowReads', () => {
	it('flags a successful read of a workflow this build did not create or seed', () => {
		const reads = findForeignWorkflowReads(
			[call('workflows', { action: 'get', workflowId: 'other' }, { result: { id: 'other' } })],
			[],
		);

		expect(reads).toEqual(['other']);
	});

	it('ignores the workflows the build created, and later reads of them', () => {
		const reads = findForeignWorkflowReads(
			[created, call('workflows', { action: 'get', workflowId: 'mine' })],
			[],
		);

		expect(reads).toEqual([]);
	});

	it('ignores seeded workflows', () => {
		const reads = findForeignWorkflowReads(
			[call('workflows', { action: 'get', workflowId: 'seeded' })],
			['seeded'],
		);

		expect(reads).toEqual([]);
	});

	it('ignores reads that failed, so an invented id is not a leak', () => {
		const reads = findForeignWorkflowReads(
			[
				call('workflows', { action: 'get', workflowId: 'ghost' }, { error: 'Workflow not found' }),
				call(
					'workflows',
					{ action: 'setup', workflowId: 'ghost-2' },
					{ result: { success: false, error: 'not found' } },
				),
			],
			[],
		);

		expect(reads).toEqual([]);
	});

	it("flags another build's workflows in a list result", () => {
		const reads = findForeignWorkflowReads(
			[
				created,
				call(
					'workflows',
					{ action: 'list', scope: 'instance' },
					{ result: JSON.stringify({ workflows: [{ id: 'mine' }, { id: 'other' }] }) },
				),
			],
			[],
		);

		expect(reads).toEqual(['other']);
	});

	it('ignores an Agent this build selected when a later call passes its id as workflowId', () => {
		const reads = findForeignWorkflowReads(
			[
				call(
					'agent_builder_select_agent',
					{ agentRef: 'expense-filer', name: 'Expense Filer' },
					{ result: { ok: true, agentId: 'my-agent', projectId: 'p1' } },
				),
				call('setup_credentials', { target: 'agent', workflowId: 'my-agent' }),
			],
			[],
		);

		expect(reads).toEqual([]);
	});

	it('ignores a seeded Agent passed as workflowId', () => {
		const reads = findForeignWorkflowReads(
			[call('setup_credentials', { target: 'agent', workflowId: 'seeded-agent' })],
			['seeded-agent'],
		);

		expect(reads).toEqual([]);
	});

	it('still flags an Agent id this build neither selected nor seeded', () => {
		const reads = findForeignWorkflowReads(
			[call('setup_credentials', { target: 'agent', workflowId: 'other-agent' })],
			[],
		);

		expect(reads).toEqual(['other-agent']);
	});

	it("flags an edit of another build's workflow, once", () => {
		const reads = findForeignWorkflowReads(
			[
				call('workflows', { action: 'get', workflowId: 'other' }),
				call(
					'build-workflow',
					{ filePath: 'src/workflows/digest.workflow.ts', workflowId: 'other' },
					{ result: { success: true, workflowId: 'other' } },
				),
			],
			[],
		);

		expect(reads).toEqual(['other']);
	});

	it('treats empty or nullish workflowId on workflow creation as creating a new workflow', () => {
		const reads = findForeignWorkflowReads(
			[
				call(
					'build-workflow',
					{ filePath: 'src/workflows/digest.workflow.ts', workflowId: '' },
					{ result: { success: true, workflowId: 'created-from-empty' } },
				),
				call(
					'build-workflow',
					{ filePath: 'src/workflows/report.workflow.ts', workflowId: null },
					{ result: { success: true, workflowId: 'created-from-null' } },
				),
				call('workflows', { action: 'get', workflowId: 'created-from-empty' }),
				call('workflows', { action: 'get', workflowId: 'created-from-null' }),
			],
			[],
		);

		expect(reads).toEqual([]);
	});

	it('ignores blank workflowId arguments on non-creation tool calls', () => {
		const reads = findForeignWorkflowReads(
			[
				call('executions', { action: 'list', workflowId: '' }, { result: { executions: [] } }),
				call('executions', { action: 'list', workflowId: '   ' }, { result: { executions: [] } }),
			],
			[],
		);

		expect(reads).toEqual([]);
	});
});

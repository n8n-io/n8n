import type { WorkflowExecuteAfterContext } from '@n8n/decorators';
import { mock } from 'vitest-mock-extended';

import { CodeSandboxLifecycleHandler } from '../code-sandbox-lifecycle-handler';
import type { ScopeClient } from '../scope-client';

describe('CodeSandboxLifecycleHandler', () => {
	it.each(['success', 'error', 'canceled', 'crashed'] as const)(
		'closes the group of an execution that ended with the status %s',
		(status) => {
			const scopeClient = mock<ScopeClient>();
			const context = mock<WorkflowExecuteAfterContext>({ executionId: '42', runData: { status } });

			new CodeSandboxLifecycleHandler(scopeClient).closeExecutionGroup(context);

			expect(scopeClient.closeExecutionGroup).toHaveBeenCalledExactlyOnceWith('42', 'ended');
		},
	);

	it('closes the group of an execution that starts to wait as a wait', () => {
		const scopeClient = mock<ScopeClient>();
		const context = mock<WorkflowExecuteAfterContext>({
			executionId: '42',
			runData: { status: 'waiting' },
		});

		new CodeSandboxLifecycleHandler(scopeClient).closeExecutionGroup(context);

		expect(scopeClient.closeExecutionGroup).toHaveBeenCalledExactlyOnceWith('42', 'waiting');
	});
});

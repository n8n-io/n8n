import { CodeSandboxModule } from '@n8n/backend-module-code-sandbox';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import type { CodeExecutionConfig } from '@n8n/config';
import type { ExecutionStoppedEvent } from '@n8n/engine';
import { mock } from 'vitest-mock-extended';

import { EngineV2ExecutionStoppedListeners } from '@/services/engine-v2-execution-stopped-listeners.service';

import { EngineCodeSandboxGroupCloser } from '../engine-code-sandbox-group-closer';

const executionId = '019b0b2c-7c3e-7f1a-9c5d-2f4b6a8c0e12';
const executionFields = { executionId, workflowId: 'wf-1', at: '2026-01-01T00:00:00.000Z' };
const completed: ExecutionStoppedEvent = { type: 'execution:completed', ...executionFields };
const stoppedEvents: ExecutionStoppedEvent[] = [
	{ type: 'execution:waiting', ...executionFields, awaitsRequest: true },
	completed,
	{ type: 'execution:failed', ...executionFields },
	{ type: 'execution:cancelled', ...executionFields },
];

describe('EngineCodeSandboxGroupCloser', () => {
	const codeSandboxModule = mockInstance(CodeSandboxModule);
	const groupDrains = { closeGloballyUniqueExecutionGroup: vi.fn() };
	let executionStoppedListeners: EngineV2ExecutionStoppedListeners;

	const newCloser = (backend: CodeExecutionConfig['backend']) =>
		new EngineCodeSandboxGroupCloser(
			mock<CodeExecutionConfig>({ backend }),
			executionStoppedListeners,
		);

	beforeEach(() => {
		vi.resetAllMocks();
		codeSandboxModule.startGroupDrains.mockReturnValue(groupDrains);
		executionStoppedListeners = new EngineV2ExecutionStoppedListeners(mockLogger());
	});

	it.each(stoppedEvents)(
		'closes the code sandbox group of the execution on $type',
		async (event) => {
			await newCloser('sandbox').start();

			await executionStoppedListeners.notify(event);

			expect(codeSandboxModule.startGroupDrains).toHaveBeenCalledOnce();
			expect(groupDrains.closeGloballyUniqueExecutionGroup).toHaveBeenCalledExactlyOnceWith(
				executionId,
			);
		},
	);

	it('starts nothing and closes no group when the code backend is not the sandbox service', async () => {
		await newCloser('task-runners').start();

		await executionStoppedListeners.notify(completed);

		expect(codeSandboxModule.startGroupDrains).not.toHaveBeenCalled();
		expect(groupDrains.closeGloballyUniqueExecutionGroup).not.toHaveBeenCalled();
	});

	it('refuses to start and closes no group when the sandbox settings are invalid', async () => {
		const refusal = new Error('Invalid code sandbox configuration.');
		codeSandboxModule.startGroupDrains.mockImplementationOnce(() => {
			throw refusal;
		});

		await expect(newCloser('sandbox').start()).rejects.toThrow(refusal);

		await executionStoppedListeners.notify(completed);
		expect(groupDrains.closeGloballyUniqueExecutionGroup).not.toHaveBeenCalled();
	});
});

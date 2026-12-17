import { CodeSandboxModule } from '@n8n/backend-module-code-sandbox';
import { mockInstance } from '@n8n/backend-test-utils';
import type { CodeExecutionConfig } from '@n8n/config';
import type { LifecycleEvent } from '@n8n/engine';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { mock } from 'vitest-mock-extended';

import { EngineCodeSandboxGroupCloser } from '../engine-code-sandbox-group-closer';

const executionId = '019b0b2c-7c3e-7f1a-9c5d-2f4b6a8c0e12';
const executionFields = { executionId, workflowId: 'wf-1', at: '2026-01-01T00:00:00.000Z' };
const stepFields = {
	executionId,
	stepId: 'step-1',
	nodeId: 'node-a',
	nodeName: 'A',
	iteration: 0,
	at: '2026-01-01T00:00:00.000Z',
};
const completed: LifecycleEvent = { type: 'execution:completed', ...executionFields };

describe('EngineCodeSandboxGroupCloser', () => {
	const codeSandboxModule = mockInstance(CodeSandboxModule);
	const groupDeletes = {
		closeGloballyUniqueExecutionGroup: vi.fn(),
		waitForLastGroupDeletes: vi.fn(),
	};

	const newCloser = (backend: CodeExecutionConfig['backend']) =>
		new EngineCodeSandboxGroupCloser(mock<CodeExecutionConfig>({ backend }));

	const publish = async (event: LifecycleEvent) => {
		const publisher = await newCloser('sandbox').createPublisher();
		expect(publisher).toBeDefined();
		publisher?.publish(event);
	};

	beforeEach(() => {
		vi.resetAllMocks();
		codeSandboxModule.startGroupDeletes.mockReturnValue(groupDeletes);
	});

	it.each<LifecycleEvent>([
		completed,
		{ type: 'execution:failed', ...executionFields },
		{ type: 'execution:cancelled', ...executionFields },
	])('closes the code sandbox group of the execution as ended on $type', async (event) => {
		await publish(event);

		expect(codeSandboxModule.startGroupDeletes).toHaveBeenCalledOnce();
		expect(groupDeletes.closeGloballyUniqueExecutionGroup).toHaveBeenCalledExactlyOnceWith(
			executionId,
			'ended',
		);
	});

	it.each<[string, LifecycleEvent]>([
		['a request', { type: 'execution:waiting', ...executionFields, awaitsRequest: true }],
		[
			'a deadline',
			{
				type: 'execution:waiting',
				...executionFields,
				awaitsRequest: false,
				lastDeadline: '2026-01-01T00:10:00.000Z',
			},
		],
	])(
		'closes the code sandbox group of the execution as waiting when it waits for %s',
		async (_name, event) => {
			await publish(event);

			expect(groupDeletes.closeGloballyUniqueExecutionGroup).toHaveBeenCalledExactlyOnceWith(
				executionId,
				'waiting',
			);
		},
	);

	it('closes no group when the execution waits only for a sub-execution or for the actions of a round', async () => {
		await publish({ type: 'execution:waiting', ...executionFields, awaitsRequest: false });

		expect(groupDeletes.closeGloballyUniqueExecutionGroup).not.toHaveBeenCalled();
	});

	it.each<LifecycleEvent>([
		{ type: 'execution:started', ...executionFields, mode: 'production', hostMode: 'trigger' },
		{ type: 'step:started', ...stepFields },
		{ type: 'step:completed', ...stepFields },
		{ type: 'step:failed', ...stepFields, error: { name: 'Error', message: 'failed' } },
		{ type: 'step:waiting', ...stepFields },
	])('closes no group on $type', async (event) => {
		await publish(event);

		expect(groupDeletes.closeGloballyUniqueExecutionGroup).not.toHaveBeenCalled();
	});

	it('waits for the last group deletes when the publisher stops, and closes groups after that', async () => {
		const lastGroupDeletes = createDeferredPromise();
		groupDeletes.waitForLastGroupDeletes.mockReturnValueOnce(lastGroupDeletes.promise);
		const publisher = await newCloser('sandbox').createPublisher();
		const stopped = vi.fn();

		const stop = publisher?.stop().then(stopped);
		await Promise.resolve();
		expect(stopped).not.toHaveBeenCalled();

		lastGroupDeletes.resolve();
		await stop;
		expect(stopped).toHaveBeenCalledOnce();

		publisher?.publish(completed);
		expect(groupDeletes.closeGloballyUniqueExecutionGroup).toHaveBeenCalledExactlyOnceWith(
			executionId,
			'ended',
		);
	});

	it('starts nothing and gives no publisher when the code backend is not the sandbox service', async () => {
		const publisher = await newCloser('task-runners').createPublisher();

		expect(publisher).toBeUndefined();
		expect(codeSandboxModule.startGroupDeletes).not.toHaveBeenCalled();
	});

	it('refuses to give a publisher when the sandbox settings are invalid', async () => {
		const refusal = new Error('Invalid code sandbox configuration.');
		codeSandboxModule.startGroupDeletes.mockImplementationOnce(() => {
			throw refusal;
		});

		await expect(newCloser('sandbox').createPublisher()).rejects.toThrow(refusal);
	});
});

import type { WorkflowExecuteBeforeContext } from '@n8n/decorators';
import type { Cipher } from 'n8n-core';
import type { IRunExecutionData, IWorkflowBase, Workflow } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { AtExecutionStartHookContext, ExternalHooks } from '@/external-hooks';

import { RuntimeCredentialsAccessService } from '../runtime-credentials-access.service';
import { RuntimeCredentialsLifecycleHandler } from '../runtime-credentials-lifecycle-handler';
import type { RuntimeCredentialsService } from '../runtime-credentials.service';

describe('RuntimeCredentialsLifecycleHandler', () => {
	// Stores the artifacts as plain JSON, so the test can read what the hook wrote.
	const cipher = mock<Cipher>({
		encryptV2: async (data: string | object) => JSON.stringify(data),
		decryptV2: async (data: string) => data,
	});
	const rules = mock<RuntimeCredentialsService>({ hasRule: (alias) => alias === 'caller_token' });
	const accessService = new RuntimeCredentialsAccessService(cipher, rules);

	const setup = (hook?: (context: AtExecutionStartHookContext) => Promise<void>) => {
		const externalHooks = mock<ExternalHooks>({
			hasHook: () => hook !== undefined,
			run: vi.fn(async (_name, parameters) => {
				const [context] = parameters as [AtExecutionStartHookContext];
				await hook?.(context);
			}),
		});
		const handler = new RuntimeCredentialsLifecycleHandler(externalHooks, accessService);
		const executionData = {
			resultData: { runData: {} },
			executionData: {
				runtimeData: {
					version: 1,
					establishedAt: 0,
					source: 'integrated',
					parentExecutionId: 'parent-1',
					secureArtifacts: JSON.stringify({
						version: 1,
						artifacts: { caller_token: ['Bearer caller'] },
					}),
				},
			},
		} as unknown as IRunExecutionData;
		const ctx: WorkflowExecuteBeforeContext = {
			type: 'workflowExecuteBefore',
			workflow: mock<IWorkflowBase>({ id: 'wf-1' }),
			mode: 'integrated',
			workflowInstance: mock<Workflow>(),
			executionData,
			executionId: 'exec-1',
		};
		return { handler, externalHooks, ctx, executionData };
	};

	const storedArtifacts = (executionData: IRunExecutionData) =>
		JSON.parse(String(executionData.executionData?.runtimeData?.secureArtifacts)) as {
			artifacts: Record<string, unknown>;
		};

	it('runs the hook with the execution IDs, and stores what it sets in the execution', async () => {
		let received: AtExecutionStartHookContext | undefined;
		const { handler, ctx, executionData } = setup(async (context) => {
			received = context;
			const callerToken = await context.getRuntimeCredential('caller_token');
			await context.setRuntimeCredential('workflow_token', `exchanged(${String(callerToken)})`);
		});

		await handler.onWorkflowExecuteBefore(ctx);

		expect(received).toMatchObject({
			workflowId: 'wf-1',
			executionId: 'exec-1',
			parentExecutionId: 'parent-1',
			mode: 'integrated',
		});
		expect(storedArtifacts(executionData).artifacts).toEqual({
			caller_token: ['Bearer caller'],
			workflow_token: 'exchanged(Bearer caller)',
		});
	});

	it('fails the execution when the hook throws', async () => {
		const { handler, ctx } = setup(async () => {
			throw new Error('Token is not valid');
		});

		await expect(handler.onWorkflowExecuteBefore(ctx)).rejects.toThrow('Token is not valid');
	});

	it('does not let the hook overwrite an alias that a trigger rule stores', async () => {
		const { handler, ctx, executionData } = setup(async (context) => {
			await context.setRuntimeCredential('caller_token', 'other');
		});

		await expect(handler.onWorkflowExecuteBefore(ctx)).rejects.toThrow(
			'The runtime credential alias "caller_token" is reserved for a trigger rule',
		);
		expect(storedArtifacts(executionData).artifacts).toEqual({ caller_token: ['Bearer caller'] });
	});

	it('does not run the hook when no node runs in this process', async () => {
		const hook = vi.fn(async () => {});
		const { handler, externalHooks, ctx } = setup(hook);

		await handler.onWorkflowExecuteBefore({ ...ctx, workflowInstance: undefined });

		expect(externalHooks.run).not.toHaveBeenCalled();
		expect(hook).not.toHaveBeenCalled();
	});

	it('does nothing when no hook is registered', async () => {
		const { handler, externalHooks, ctx } = setup();

		await handler.onWorkflowExecuteBefore(ctx);

		expect(externalHooks.run).not.toHaveBeenCalled();
	});
});

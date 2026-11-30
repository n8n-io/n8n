import type { HooksApi, RegisterHooks } from '@n8n/hooks-api';
import { mock } from 'vitest-mock-extended';
import type { InstanceSettings } from 'n8n-core';
import { UnexpectedError } from '@n8n/errors';

import { ExternalHooks } from '@/external-hooks';

import { HooksApiService } from '../hooks-api.service';
import { PublicHttpService } from '../v1/public-http.service';
import { PublicOwnershipService } from '../v1/public-ownership.service';
import { PublicWorkflowHooksService } from '../v1/public-workflow-hooks.service';
import { PublicWorkflowsService } from '../v1/public-workflows.service';
import { ExecutionCursorFeedStorageAdapter } from '../v2/execution-cursor-feed-storage.adapter';
import { PublicExecutionActionHooksService } from '../v2/public-execution-action-hooks.service';
import { PublicExecutionAdmissionHooksService } from '../v2/public-execution-admission-hooks.service';
import { PublicExecutionCursorFeedService } from '../v2/public-execution-cursor-feed.service';
import { PublicExecutionPushHooksService } from '../v2/public-execution-push-hooks.service';

describe('HooksApiService', () => {
	const ownership = mock<PublicOwnershipService>({ version: 1 });
	const workflows = mock<PublicWorkflowsService>({ version: 1 });
	const workflowHooks = mock<PublicWorkflowHooksService>({ version: 1 });
	const http = mock<PublicHttpService>({ version: 1 });
	const admissionHooksV2 = mock<PublicExecutionAdmissionHooksService>({ version: 2 });
	const pushHooksV2 = mock<PublicExecutionPushHooksService>({ version: 2 });
	const actionHooksV2 = mock<PublicExecutionActionHooksService>({ version: 2 });
	const cursorFeedV2 = mock<PublicExecutionCursorFeedService>({ version: 2 });

	const createService = (
		registerFunctions: RegisterHooks[],
		instanceType: InstanceSettings['instanceType'] = 'main',
	) =>
		new HooksApiService(
			mock(),
			mock<ExternalHooks>({ registerFunctions }),
			mock<InstanceSettings>({ instanceType }),
			ownership,
			workflows,
			workflowHooks,
			http,
			admissionHooksV2,
			pushHooksV2,
			actionHooksV2,
			cursorFeedV2,
		);

	it('should pass the V1 and V2 APIs to every register function', async () => {
		const first = vi.fn<RegisterHooks>();
		const second = vi.fn<RegisterHooks>();

		await createService([first, second]).register();

		expect(first).toHaveBeenCalledTimes(1);
		expect(second).toHaveBeenCalledTimes(1);

		const api: HooksApi = first.mock.calls[0][0];
		expect(api.v1).toMatchObject({
			version: 1,
			instance: { type: 'main' },
			ownership,
			workflows,
			http,
			hooks: { workflow: workflowHooks },
		});
		expect(api.v2).toMatchObject({
			version: 2,
			instance: { type: 'main' },
			hooks: {
				admission: { version: 2 },
				push: { version: 2 },
				action: { version: 2 },
			},
			feeds: {
				executionCursor: { version: 2 },
			},
		});
		expect(Object.isFrozen(api)).toBe(true);
		expect(Object.isFrozen(api.v2)).toBe(true);
		expect(Object.isFrozen(api.v2?.hooks)).toBe(true);
		expect(Object.isFrozen(api.v2?.feeds)).toBe(true);
		expect(Object.isFrozen(api.v2?.feeds.executionCursor)).toBe(true);
		expect('configure' in (api.v2?.feeds.executionCursor ?? {})).toBe(false);
	});

	it('should delegate v2 facade methods to underlying services', async () => {
		const register = vi.fn<RegisterHooks>(async (api) => {
			api.v2?.hooks.admission.onPreExecute(async () => ({ action: 'allow' }));
			api.v2?.hooks.push.onBeforeNodeAfterPush(async (_ctx, td) => ({
				action: 'allow',
				taskData: td,
			}));
			api.v2?.hooks.push.onBeforeStreamChunkPush(async (_ctx, chunk) => ({
				action: 'allow',
				chunk,
			}));
			api.v2?.hooks.action.onBeforeActionDispatch(async () => ({ action: 'allow' }));
			await api.v2?.feeds.executionCursor.readBatch({ limit: 10, maxBytes: 1024 });
		});

		await createService([register]).register();

		expect(admissionHooksV2.onPreExecute).toHaveBeenCalledTimes(1);
		expect(pushHooksV2.onBeforeNodeAfterPush).toHaveBeenCalledTimes(1);
		expect(pushHooksV2.onBeforeStreamChunkPush).toHaveBeenCalledTimes(1);
		expect(actionHooksV2.onBeforeActionDispatch).toHaveBeenCalledTimes(1);
		expect(cursorFeedV2.readBatch).toHaveBeenCalledWith({ limit: 10, maxBytes: 1024 });
	});

	it('should not offer the HTTP API on workers', async () => {
		const register = vi.fn<RegisterHooks>();

		await createService([register], 'worker').register();

		expect(register.mock.calls[0][0].v1?.http).toBeUndefined();
		expect(register.mock.calls[0][0].v1?.instance.type).toBe('worker');
	});

	it('should wrap errors from a register function', async () => {
		const register = vi.fn<RegisterHooks>().mockRejectedValue(new Error('boom'));

		await expect(createService([register]).register()).rejects.toThrow(UnexpectedError);
	});

	it('configures PublicExecutionCursorFeedService with production storage adapter on register', async () => {
		const storageConfig = {
			source: { fetchAfter: vi.fn(async () => []) },
			blobWriter: { writeRedacted: vi.fn() },
		};
		const cursorFeedStorage = mock<ExecutionCursorFeedStorageAdapter>();
		cursorFeedStorage.createConfig.mockReturnValue(storageConfig);
		const unconfiguredFeed = mock<PublicExecutionCursorFeedService>({
			version: 2,
			isConfigured: false,
		});

		const service = new HooksApiService(
			mock(),
			mock<ExternalHooks>({ registerFunctions: [] }),
			mock<InstanceSettings>({ instanceType: 'main' }),
			ownership,
			workflows,
			workflowHooks,
			http,
			admissionHooksV2,
			pushHooksV2,
			actionHooksV2,
			unconfiguredFeed,
			cursorFeedStorage,
		);

		await service.register();

		expect(unconfiguredFeed.configure).toHaveBeenCalledWith(storageConfig);
	});
});

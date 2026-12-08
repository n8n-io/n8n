import { isZodSchema, type BuiltTool } from '@n8n/agents';
import { zodToJsonSchema } from '@n8n/ai-utilities/json-schema';
import {
	APP_TOOL_ACTIONS,
	APP_TOOL_NAMES,
	INSTANCE_AI_APP_TARGETS_METADATA_KEY,
	INSTANCE_AI_PENDING_APP_TARGET_METADATA_KEY,
	type AppBlueprint,
	type AppToolAction,
} from '@n8n/api-types';
import { mock } from 'vitest-mock-extended';

import { executeTool, parseToolInput } from '../../../__tests__/tool-test-utils';
import { AppNamespaceTakenError } from '../../../errors/app-namespace-taken.error';
import type { ThreadRecord } from '../../../storage/thread-patch';
import type { InstanceAiApp, InstanceAiAppService, InstanceAiContext } from '../../../types';
import { createAppTool } from '../apps.tool';
import {
	checkOutDraft,
	installSdk,
	packAppFolder,
	readBaseVersion,
	writeBaseVersion,
} from '../app-workspace';

vi.mock('../app-workspace', () => ({
	appFolder: (appId: string) => `apps/${appId}`,
	checkOutDraft: vi.fn(),
	installSdk: vi.fn(),
	packAppFolder: vi.fn(),
	readBaseVersion: vi.fn(),
	writeBaseVersion: vi.fn(),
}));

const PENDING_ID = '0190a5d2-6f4b-7c3e-8a1d-2b3c4d5e6f70';
const SERVER_ID = '0190a5d2-6f4b-7c3e-8a1d-2b3c4d5e6f71';

function createThread(metadata: Record<string, unknown> = {}) {
	const thread: ThreadRecord = {
		id: 'thread-1',
		metadata,
		resourceId: 'resource-1',
		createdAt: new Date(),
		updatedAt: new Date(),
	};
	return {
		thread,
		memory: {
			getThread: vi.fn(async () => await Promise.resolve(thread)),
			patchThread: vi.fn(
				async (args: {
					update: (current: ThreadRecord) => { metadata?: Record<string, unknown> };
				}) => {
					const patch = args.update({ ...thread, metadata: { ...(thread.metadata ?? {}) } });
					if (patch?.metadata) thread.metadata = patch.metadata;
					return await Promise.resolve(thread);
				},
			),
		},
	};
}

function app(id: string, projectId = 'project-1') {
	return mock<InstanceAiApp>({
		id,
		name: 'Todos',
		projectId,
		draftVersionId: 'someone-elses-version',
	});
}

const ARCHIVE = Buffer.from('archive');
const BLUEPRINT: AppBlueprint = {
	name: 'Todos',
	namespace: 'todos',
	description: 'Track tasks and mark them complete.',
	theme: 'both',
	bindings: [
		{
			kind: 'dataTable',
			name: 'Tasks',
			description: 'Stores the tasks shown in the app.',
			status: 'existing',
			resourceId: 'table-1',
		},
		{
			kind: 'workflow',
			name: 'Task reminders',
			description: 'Sends reminders for tasks that are due.',
			status: 'new',
		},
	],
};

function createInput(blueprint: AppBlueprint = BLUEPRINT) {
	return { blueprint };
}

async function approveCreate(
	tool: (action: AppToolAction) => BuiltTool,
	approvedBlueprint: AppBlueprint = BLUEPRINT,
) {
	return await executeTool(tool('create'), createInput(), {
		resumeData: { approved: true, blueprint: approvedBlueprint },
	});
}

function setup(metadata: Record<string, unknown> = {}) {
	const appService = mock<InstanceAiAppService>();
	const { thread, memory } = createThread(metadata);
	const trackTelemetry = vi.fn();
	const onArtifactChanged = vi.fn();
	const logger = { warn: vi.fn() };
	const sessionApprovedToolKeys = new Set<string>();
	const context = {
		userId: 'user-1',
		threadId: 'thread-1',
		projectId: 'project-1',
		threadMemory: memory,
		appService,
		workspace: {},
		trackTelemetry,
		onArtifactChanged,
		logger,
		sessionApprovedToolKeys,
		grantSessionToolApproval: vi.fn(async (key: string) => {
			sessionApprovedToolKeys.add(key);
			await Promise.resolve();
		}),
	} as unknown as InstanceAiContext;
	vi.mocked(readBaseVersion).mockResolvedValue(undefined);
	vi.mocked(checkOutDraft).mockResolvedValue(null);
	vi.mocked(packAppFolder).mockResolvedValue(ARCHIVE);
	return {
		tool: (action: AppToolAction) => createAppTool(context, action),
		appService,
		thread,
		trackTelemetry,
		onArtifactChanged,
		logger,
	};
}

describe('app tools', () => {
	beforeEach(() => vi.clearAllMocks());

	it('suspends with the proposed blueprint before creating an app', async () => {
		const { tool, appService } = setup();
		const suspend = vi.fn(async (payload: unknown) => await Promise.resolve(payload));

		await executeTool(tool('create'), createInput(), { suspend });

		expect(suspend).toHaveBeenCalledWith({
			requestId: expect.any(String),
			message: 'Review the blueprint for Todos',
			severity: 'info',
			inputType: 'app-blueprint',
			appBlueprint: BLUEPRINT,
		});
		expect(appService.createApp).not.toHaveBeenCalled();
	});

	it('does not let the model prefill additional instructions', () => {
		const { tool } = setup();
		const parsed = parseToolInput(
			tool('create'),
			createInput({ ...BLUEPRINT, additionalInstructions: 'Use compact cards.' }),
		);

		expect(parsed.success).toBe(true);
		if (parsed.success) expect(parsed.data).toEqual(createInput());
	});

	it('cancels without creating an app', async () => {
		const { tool, appService } = setup();

		const result = await executeTool(tool('create'), createInput(), {
			resumeData: { approved: false, blueprint: BLUEPRINT },
		});

		expect(result).toEqual({
			approved: false,
			blueprint: BLUEPRINT,
		});
		expect(appService.createApp).not.toHaveBeenCalled();
	});

	it('returns optional build instructions after approval', async () => {
		const { tool, appService } = setup();
		appService.createApp.mockResolvedValue(app(SERVER_ID));
		const blueprint = { ...BLUEPRINT, additionalInstructions: 'Use compact cards.' };

		const result = await executeTool(tool('create'), createInput(), {
			resumeData: {
				approved: true,
				blueprint,
			},
		});

		expect(result).toMatchObject({
			approved: true,
			blueprint,
		});
	});

	it('creates the first app under the pending id and adds it to the thread without opening it', async () => {
		const { tool, appService, thread, onArtifactChanged } = setup({
			[INSTANCE_AI_PENDING_APP_TARGET_METADATA_KEY]: { appId: PENDING_ID, projectId: 'project-1' },
		});
		appService.findApp.mockResolvedValue(undefined);
		appService.createApp.mockResolvedValue(app(PENDING_ID));

		const result = await approveCreate(tool);

		expect(result).toMatchObject({ app: { id: PENDING_ID } });
		expect(result).not.toHaveProperty('path');
		expect(appService.createApp).toHaveBeenCalledWith({
			name: 'Todos',
			namespace: 'todos',
			id: PENDING_ID,
		});
		expect(readBaseVersion).not.toHaveBeenCalled();
		expect(checkOutDraft).not.toHaveBeenCalled();
		expect(thread.metadata).toEqual({
			[INSTANCE_AI_APP_TARGETS_METADATA_KEY]: [{ appId: PENDING_ID, projectId: 'project-1' }],
		});
		expect(onArtifactChanged).toHaveBeenCalledWith({
			type: 'app',
			id: PENDING_ID,
			name: 'Todos',
			projectId: 'project-1',
		});
	});

	it('keeps the pending id when opening the new app fails', async () => {
		const pendingTarget = { appId: PENDING_ID, projectId: 'project-1' };
		const { tool, thread, onArtifactChanged } = setup({
			[INSTANCE_AI_PENDING_APP_TARGET_METADATA_KEY]: pendingTarget,
		});
		vi.mocked(checkOutDraft).mockRejectedValue(new Error('Sandbox command failed'));

		const result = await executeTool(tool('open'), { appId: PENDING_ID });

		expect(result).toEqual({ error: 'Sandbox command failed' });

		expect(thread.metadata).toEqual({
			[INSTANCE_AI_PENDING_APP_TARGET_METADATA_KEY]: pendingTarget,
		});
		expect(onArtifactChanged).not.toHaveBeenCalled();
	});

	it('checks out an app when it is opened and adds it to the thread', async () => {
		const { tool, appService, thread, onArtifactChanged } = setup({
			[INSTANCE_AI_PENDING_APP_TARGET_METADATA_KEY]: {
				appId: PENDING_ID,
				projectId: 'project-1',
			},
		});
		appService.getApp.mockResolvedValue(app(PENDING_ID));

		const result = await executeTool(tool('open'), { appId: PENDING_ID });

		expect(result).toEqual({ path: `apps/${PENDING_ID}`, baseVersionId: null });
		expect(checkOutDraft).toHaveBeenCalledWith({}, appService, PENDING_ID);
		expect(thread.metadata).toEqual({
			[INSTANCE_AI_APP_TARGETS_METADATA_KEY]: [{ appId: PENDING_ID, projectId: 'project-1' }],
		});
		expect(onArtifactChanged).toHaveBeenCalledWith({
			type: 'app',
			id: PENDING_ID,
			name: 'Todos',
			projectId: 'project-1',
		});
	});

	it('binds a second app without opening it', async () => {
		const { tool, appService, thread } = setup({
			[INSTANCE_AI_APP_TARGETS_METADATA_KEY]: [{ appId: PENDING_ID, projectId: 'project-1' }],
		});
		appService.createApp.mockResolvedValue(app(SERVER_ID));

		await approveCreate(tool, {
			...BLUEPRINT,
			name: 'Admin',
			namespace: 'admin',
		});

		expect(appService.createApp).toHaveBeenCalledWith({
			name: 'Admin',
			namespace: 'admin',
			id: undefined,
		});
		expect(thread.metadata?.[INSTANCE_AI_APP_TARGETS_METADATA_KEY]).toEqual([
			{ appId: PENDING_ID, projectId: 'project-1' },
			{ appId: SERVER_ID, projectId: 'project-1' },
		]);
		expect(checkOutDraft).not.toHaveBeenCalled();
	});

	it('ignores a pending id from another project', async () => {
		const { tool, appService } = setup({
			[INSTANCE_AI_PENDING_APP_TARGET_METADATA_KEY]: { appId: PENDING_ID, projectId: 'project-2' },
		});
		appService.createApp.mockResolvedValue(app(SERVER_ID));

		await approveCreate(tool);

		expect(appService.findApp).not.toHaveBeenCalled();
		expect(appService.createApp).toHaveBeenCalledWith(expect.objectContaining({ id: undefined }));
	});

	it('reuses the app of a pending id that already exists and says so', async () => {
		const { tool, appService } = setup({
			[INSTANCE_AI_PENDING_APP_TARGET_METADATA_KEY]: { appId: PENDING_ID, projectId: 'project-1' },
		});
		appService.findApp.mockResolvedValue(app(PENDING_ID));

		const result = await approveCreate(tool);

		expect(result).toMatchObject({ alreadyCreated: true });
		expect(appService.createApp).not.toHaveBeenCalled();
	});

	it('returns a failed pending id lookup as an error and does not create the app', async () => {
		const { tool, appService } = setup({
			[INSTANCE_AI_PENDING_APP_TARGET_METADATA_KEY]: { appId: PENDING_ID, projectId: 'project-1' },
		});
		appService.findApp.mockRejectedValue(new Error('Database unavailable'));
		const blueprint = { ...BLUEPRINT, additionalInstructions: 'Use compact cards.' };

		const result = await approveCreate(tool, blueprint);

		expect(result).toEqual({ approved: true, blueprint, error: 'Database unavailable' });
		expect(appService.createApp).not.toHaveBeenCalled();
	});

	it('returns a taken namespace to the model instead of showing the blueprint again', async () => {
		const { tool, appService, thread, onArtifactChanged } = setup();
		appService.createApp.mockRejectedValue(new AppNamespaceTakenError('taken-name'));
		const blueprint = { ...BLUEPRINT, namespace: 'taken-name' };
		const suspend = vi.fn();

		const result = await executeTool(tool('create'), createInput(), {
			resumeData: { approved: true, blueprint },
			suspend,
		});

		expect(result).toEqual({
			approved: true,
			blueprint,
			error: 'An app already uses the namespace "taken-name".',
		});
		expect(suspend).not.toHaveBeenCalled();
		expect(thread.metadata).toEqual({});
		expect(onArtifactChanged).not.toHaveBeenCalled();
	});

	it('returns other create failures to the model', async () => {
		const { tool, appService } = setup();
		appService.createApp.mockRejectedValue(new Error('Database unavailable'));
		const suspend = vi.fn();

		const result = await executeTool(tool('create'), createInput(), {
			resumeData: { approved: true, blueprint: BLUEPRINT },
			suspend,
		});

		expect(result).toEqual({ approved: true, blueprint: BLUEPRINT, error: 'Database unavailable' });
		expect(suspend).not.toHaveBeenCalled();
	});

	it('keeps an open app folder, binds it to the thread and preserves uncommitted edits', async () => {
		const { tool, appService, thread, onArtifactChanged } = setup();
		vi.mocked(readBaseVersion).mockResolvedValue('v1');
		appService.getApp.mockResolvedValue(app(SERVER_ID));

		const result = await executeTool(tool('open'), { appId: SERVER_ID });

		expect(result).toEqual({ path: `apps/${SERVER_ID}`, baseVersionId: 'v1', alreadyOpen: true });
		expect(checkOutDraft).not.toHaveBeenCalled();
		expect(installSdk).toHaveBeenCalledWith({}, expect.anything());
		expect(thread.metadata?.[INSTANCE_AI_APP_TARGETS_METADATA_KEY]).toEqual([
			{ appId: SERVER_ID, projectId: 'project-1' },
		]);
		expect(onArtifactChanged).toHaveBeenCalledWith({
			type: 'app',
			id: SERVER_ID,
			name: 'Todos',
			projectId: 'project-1',
		});
	});

	it('installs the app SDK before it checks out a new app', async () => {
		const { tool, appService } = setup();

		await executeTool(tool('open'), { appId: SERVER_ID });

		expect(installSdk).toHaveBeenCalledWith({}, appService);
		expect(vi.mocked(installSdk).mock.invocationCallOrder[0]).toBeLessThan(
			vi.mocked(checkOutDraft).mock.invocationCallOrder[0],
		);
	});

	describe('binding changes', () => {
		const tasks = {
			key: 'tasks',
			kind: 'dataTable' as const,
			dataTableId: 't1',
			permissions: ['read' as const],
		};
		const submit = { key: 'submit', kind: 'workflow' as const, workflowId: 'w1' };
		const saved = { versionId: 'v2', bindings: [], warnings: [], types: '' };

		function withBindings() {
			const ctx = setup();
			ctx.appService.getBindings.mockResolvedValue({
				versionId: 'v1',
				bindings: [
					{ ...tasks, name: 'Tasks', columns: [], row: {} },
					{ ...submit, name: 'Submit', published: true, input: {}, output: {} },
				],
				warnings: [],
				types: '',
			});
			ctx.appService.setBindings.mockResolvedValue(saved);
			ctx.appService.getApp.mockResolvedValue(app(SERVER_ID));
			return ctx;
		}

		const approved = { resumeData: { approved: true } };

		it.each([
			{ name: 'by its name', described: { name: 'Tasks' }, shown: '"Tasks"' },
			{ name: 'by its ID when it has no name', described: null, shown: '"t1"' },
		])(
			'asks the user before it binds a resource, $name, and saves nothing until then',
			async ({ described, shown }) => {
				const { tool, appService } = withBindings();
				appService.describeBinding.mockResolvedValue(described);
				const suspend = vi.fn(async (payload: unknown) => await Promise.resolve(payload));

				await executeTool(tool('bind'), { appId: SERVER_ID, binding: tasks }, { suspend });

				expect(suspend).toHaveBeenCalledWith({
					requestId: expect.any(String),
					message: `Give the app access to data table ${shown} (read)`,
					resourceName: 'Todos',
					severity: 'warning',
				});
				expect(appService.describeBinding).toHaveBeenCalledWith(tasks);
				expect(appService.setBindings).not.toHaveBeenCalled();
			},
		);

		it('reports a resource that the user cannot bind before it asks', async () => {
			const { tool, appService } = withBindings();
			appService.describeBinding.mockRejectedValue(new Error('You cannot use data table "t1".'));
			const suspend = vi.fn();

			const result = await executeTool(
				tool('bind'),
				{ appId: SERVER_ID, binding: tasks },
				{ suspend },
			);

			expect(result).toEqual({ error: 'You cannot use data table "t1".' });
			expect(suspend).not.toHaveBeenCalled();
		});

		it('saves nothing when the user denies the binding', async () => {
			const { tool, appService } = withBindings();

			const result = await executeTool(
				tool('bind'),
				{ appId: SERVER_ID, binding: tasks },
				{ resumeData: { approved: false } },
			);

			expect(result).toEqual({ denied: true, reason: 'User denied the action' });
			expect(appService.setBindings).not.toHaveBeenCalled();
		});

		it('binds the same resource again without asking after an always-allow approval', async () => {
			const { tool, appService } = withBindings();
			const suspend = vi.fn();

			await executeTool(
				tool('bind'),
				{ appId: SERVER_ID, binding: tasks },
				{ resumeData: { approved: true, scope: 'session' } },
			);
			await executeTool(tool('bind'), { appId: SERVER_ID, binding: tasks }, { suspend });

			expect(suspend).not.toHaveBeenCalled();
			expect(appService.setBindings).toHaveBeenCalledTimes(2);
		});

		it.each([
			{ name: 'once', resumeData: { approved: true }, binding: tasks },
			{
				name: 'for other permissions',
				resumeData: { approved: true, scope: 'session' },
				binding: { ...tasks, permissions: ['read' as const, 'delete' as const] },
			},
		])('asks again after an approval $name', async ({ resumeData, binding }) => {
			const { tool } = withBindings();
			const suspend = vi.fn(async (payload: unknown) => await Promise.resolve(payload));

			await executeTool(tool('bind'), { appId: SERVER_ID, binding }, { resumeData });
			await executeTool(tool('bind'), { appId: SERVER_ID, binding: tasks }, { suspend });

			expect(suspend).toHaveBeenCalled();
		});

		it('replaces the binding with the same key and keeps the others', async () => {
			const { tool, appService, onArtifactChanged } = withBindings();
			const writable = { ...tasks, permissions: ['read' as const, 'insert' as const] };

			const result = await executeTool(
				tool('bind'),
				{ appId: SERVER_ID, binding: writable },
				approved,
			);

			expect(result).toEqual({ ...saved, baseVersionId: 'v1' });
			expect(appService.setBindings).toHaveBeenCalledWith(SERVER_ID, 'v1', [submit, writable]);
			expect(onArtifactChanged).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'app', id: SERVER_ID }),
			);
		});

		it('adds the first binding to an app without a version', async () => {
			const { tool, appService } = setup();
			appService.getBindings.mockResolvedValue({
				versionId: null,
				bindings: [],
				warnings: [],
				types: '',
			});
			appService.setBindings.mockResolvedValue(saved);

			const result = await executeTool(
				tool('bind'),
				{ appId: SERVER_ID, binding: tasks },
				approved,
			);

			expect(appService.setBindings).toHaveBeenCalledWith(SERVER_ID, null, [tasks]);
			expect(result).toEqual({ ...saved, baseVersionId: null });
		});

		it('removes a binding by its key', async () => {
			const { tool, appService } = withBindings();

			await executeTool(tool('unbind'), { appId: SERVER_ID, key: 'tasks' });

			expect(appService.setBindings).toHaveBeenCalledWith(SERVER_ID, 'v1', [submit]);
		});

		it('reports an unknown key and saves nothing', async () => {
			const { tool, appService } = withBindings();

			const result = await executeTool(tool('unbind'), { appId: SERVER_ID, key: 'other' });

			expect(result).toEqual({ error: 'The app has no binding with the key "other".' });
			expect(appService.setBindings).not.toHaveBeenCalled();
		});

		it('moves an open folder on the old draft to the new version', async () => {
			const { tool } = withBindings();
			vi.mocked(readBaseVersion).mockResolvedValue('v1');

			await executeTool(tool('unbind'), { appId: SERVER_ID, key: 'tasks' });

			expect(writeBaseVersion).toHaveBeenCalledWith({}, SERVER_ID, 'v2');
		});

		it.each([
			{ name: 'is not open', base: undefined },
			{ name: 'is on another version', base: 'v0' },
		])('leaves the folder alone when it $name', async ({ base }) => {
			const { tool } = withBindings();
			vi.mocked(readBaseVersion).mockResolvedValue(base);

			await executeTool(tool('unbind'), { appId: SERVER_ID, key: 'tasks' });

			expect(writeBaseVersion).not.toHaveBeenCalled();
		});

		it('keeps the saved bindings when the workspace is unavailable', async () => {
			const { tool, logger } = withBindings();
			vi.mocked(readBaseVersion).mockRejectedValue(new Error('Sandbox unavailable'));

			const result = await executeTool(tool('unbind'), { appId: SERVER_ID, key: 'tasks' });

			expect(result).toEqual({ ...saved, baseVersionId: 'v1' });
			expect(logger.warn).toHaveBeenCalled();
		});

		it('rejects an invalid binding key in the input', () => {
			const { tool } = setup();

			expect(
				parseToolInput(tool('bind'), {
					appId: SERVER_ID,
					binding: { ...submit, key: 'Not valid' },
				}).success,
			).toBe(false);
		});

		it.each([
			{ key: 'support', kind: 'agent', agentId: 'a1', permissions: ['chat', 'history'] },
			{ key: 'tasks', kind: 'dataTable', dataTableId: 't1', permissions: ['read', 'insert'] },
		])('accepts the permissions of a $kind binding in the input', (binding) => {
			const { tool } = setup();

			expect(parseToolInput(tool('bind'), { appId: SERVER_ID, binding }).success).toBe(true);
		});
	});

	it('returns the bindings of the draft with their types', async () => {
		const { tool, appService } = setup();
		const bindings = {
			versionId: 'v1',
			bindings: [
				{
					key: 'submit',
					kind: 'workflow' as const,
					workflowId: 'w1',
					name: 'Submit',
					missing: true as const,
				},
			],
			warnings: [],
			types: '// Generated by n8n',
		};
		appService.getBindings.mockResolvedValue(bindings);

		const result = await executeTool(tool('bindings'), { appId: SERVER_ID });

		expect(result).toEqual(bindings);
		expect(appService.getBindings).toHaveBeenCalledWith(SERVER_ID);
	});

	it('refuses to commit an app that is not open', async () => {
		const { tool, appService } = setup();

		const result = await executeTool(tool('commit'), { appId: SERVER_ID, label: 'x' });

		expect(result).toEqual({
			error: 'The app is not open in the workspace. Open it with `open_app` first.',
		});
		expect(appService.commit).not.toHaveBeenCalled();
	});

	it('commits the folder on its base, moves the base to the committed version and shows the app', async () => {
		const { tool, appService, thread, trackTelemetry, onArtifactChanged } = setup();
		vi.mocked(readBaseVersion).mockResolvedValue('v1');
		appService.getApp.mockResolvedValue(app(SERVER_ID));
		appService.commit.mockResolvedValue({
			versionId: 'v2',
			status: 'failed',
			attempts: 1,
			statusUpdatedAt: null,
			diagnostics: { stage: 'build', message: 'Build failed.', log: `${'x'.repeat(5000)}END` },
		});

		const result = await executeTool<{
			app: unknown;
			baseVersionId: string | null;
			buildStatus: string;
			diagnostics: { log: string; message: string };
		}>(tool('commit'), { appId: SERVER_ID, label: 'Add list' });

		expect(appService.commit).toHaveBeenCalledWith(SERVER_ID, 'v1', ARCHIVE, 'Add list');
		expect(writeBaseVersion).toHaveBeenCalledWith({}, SERVER_ID, 'v2');
		expect(result.app).toEqual({ id: SERVER_ID, name: 'Todos', projectId: 'project-1' });
		expect(result.baseVersionId).toBe('v1');
		expect(result.buildStatus).toBe('failed');
		expect(result.diagnostics.log).toHaveLength(4000);
		expect(result.diagnostics.log.endsWith('END')).toBe(true);
		expect(thread.metadata?.[INSTANCE_AI_APP_TARGETS_METADATA_KEY]).toEqual([
			{ appId: SERVER_ID, projectId: 'project-1' },
		]);
		expect(onArtifactChanged).toHaveBeenCalledWith(expect.objectContaining({ id: SERVER_ID }));
		expect(trackTelemetry).toHaveBeenCalledWith('instance_ai_app_change_committed', {
			thread_id: 'thread-1',
			app_id: SERVER_ID,
			version_id: 'v2',
			build_status: 'failed',
			build_stage: 'build',
		});
	});

	it('returns a saved commit when the app cannot be read after it', async () => {
		const { tool, appService, onArtifactChanged, logger } = setup();
		vi.mocked(readBaseVersion).mockResolvedValue('v1');
		appService.commit.mockResolvedValue({
			versionId: 'v2',
			status: 'succeeded',
			attempts: 1,
			statusUpdatedAt: null,
		});
		appService.getApp.mockRejectedValue(new Error('Database unavailable'));

		const result = await executeTool(tool('commit'), { appId: SERVER_ID, label: 'Edit' });

		expect(result).toEqual({
			app: { id: SERVER_ID },
			baseVersionId: 'v1',
			versionId: 'v2',
			buildStatus: 'succeeded',
		});
		expect(writeBaseVersion).toHaveBeenCalledWith({}, SERVER_ID, 'v2');
		expect(onArtifactChanged).not.toHaveBeenCalled();
		expect(logger.warn).toHaveBeenCalledWith('Failed to report the changed app', {
			appId: SERVER_ID,
			error: 'Database unavailable',
		});
	});

	it('returns an open app when the artifact report fails', async () => {
		const { tool, appService, onArtifactChanged, logger } = setup();
		appService.getApp.mockResolvedValue(app(SERVER_ID));
		onArtifactChanged.mockRejectedValue(new Error('Event bus unavailable'));

		const result = await executeTool(tool('open'), { appId: SERVER_ID });

		expect(result).toEqual({ path: `apps/${SERVER_ID}`, baseVersionId: null });
		expect(logger.warn).toHaveBeenCalled();
	});

	it('keeps the base when the commit fails, so the folder is not lost', async () => {
		const { tool, appService } = setup();
		vi.mocked(readBaseVersion).mockResolvedValue('v1');
		appService.commit.mockRejectedValue(new Error('The draft changed. Reload it and try again.'));

		const result = await executeTool(tool('commit'), { appId: SERVER_ID, label: 'x' });

		expect(result).toEqual({ error: 'The draft changed. Reload it and try again.' });
		expect(writeBaseVersion).not.toHaveBeenCalled();
	});

	it('discards local edits by checking out the draft again', async () => {
		const { tool, appService } = setup();
		vi.mocked(checkOutDraft).mockResolvedValue('v2');

		const result = await executeTool(tool('discard'), { appId: SERVER_ID });

		expect(result).toEqual({ path: `apps/${SERVER_ID}`, baseVersionId: 'v2' });
		expect(checkOutDraft).toHaveBeenCalledWith({}, appService, SERVER_ID);
	});

	it('lists the apps of the project with their ids and URLs', async () => {
		const { tool, appService } = setup();
		appService.listApps.mockResolvedValue({
			data: [
				{
					...app(SERVER_ID),
					namespace: 'todos',
					url: 'https://todos.example.com',
					publishedUrl: 'https://todos.example.com',
				},
			],
			count: 1,
		});

		const result = await executeTool(tool('list'), { search: 'Todo' });

		expect(appService.listApps).toHaveBeenCalledWith({ name: 'Todo' });
		expect(result).toEqual({
			apps: [
				{
					id: SERVER_ID,
					name: 'Todos',
					namespace: 'todos',
					url: 'https://todos.example.com',
					publishedUrl: 'https://todos.example.com',
				},
			],
			count: 1,
		});
	});

	it('rejects an app id that is not a UUID', () => {
		const { tool } = setup();

		expect(parseToolInput(tool('open'), { appId: "x'; rm -rf /" }).success).toBe(false);
	});

	it('rejects an invalid namespace in the input', () => {
		const { tool } = setup();

		expect(
			parseToolInput(tool('create'), {
				blueprint: { ...BLUEPRINT, namespace: 'Todo App' },
			}).success,
		).toBe(false);
	});

	it.each(APP_TOOL_ACTIONS)('exposes an object input schema for %s', (action) => {
		const { inputSchema } = setup().tool(action);
		if (!isZodSchema(inputSchema)) throw new Error('expected a Zod input schema');

		expect(zodToJsonSchema(inputSchema)).toMatchObject({ type: 'object' });
	});

	it('names each tool after its action and lets only create_app and bind_app_resource suspend', () => {
		const { tool } = setup();
		const suspending = APP_TOOL_ACTIONS.map(tool)
			.filter(({ suspendSchema }) => suspendSchema !== undefined)
			.map(({ name }) => name);

		expect(APP_TOOL_ACTIONS.map((action) => tool(action).name)).toEqual(APP_TOOL_NAMES);
		expect(suspending).toEqual(['create_app', 'bind_app_resource']);
	});
});

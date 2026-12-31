import { ImportBlockedErrorDto, importResultSchema } from '../import-result.dto';

it('keeps the created project and the reason a workflow could not publish', () => {
	const result = {
		projects: [
			{ sourceProjectId: 'proj-1', localId: 'proj-1', name: 'My project', status: 'created' },
		],
		workflows: [
			{
				sourceWorkflowId: 'wf-1',
				localId: 'wf-1',
				name: 'My workflow',
				projectId: 'proj-1',
				parentFolderId: null,
				activeVersionId: null,
				isArchived: false,
				publishing: { state: 'blocked', blockedReason: 'stub-credential' },
				status: 'updated',
			},
		],
	};
	expect(importResultSchema.pick({ projects: true, workflows: true }).parse(result)).toEqual(
		result,
	);
});

describe('Agent import outcomes', () => {
	it('drops the private content of an Agent and keeps its publishing and channel outcome', () => {
		const agent = {
			sourceAgentId: 'wf-1',
			localId: 'agent-local',
			name: 'Support',
			projectId: 'proj-1',
			activeVersionId: null,
			status: 'created',
			publishing: { state: 'blocked', blockedReason: 'channel-setup-required' },
			channels: [
				{ type: 'slack', status: 'reused' },
				{
					type: 'telegram',
					status: 'setup-required',
					reason: 'new-channel',
					setupUrl: 'https://n8n.example.com/projects/proj-1/agents/agent-local',
				},
			],
		};
		const privateContent = {
			schema: { instructions: 'Private instructions' },
			skills: {},
			tools: {},
			tasks: {},
		};

		expect(
			importResultSchema
				.pick({ agents: true })
				.parse({ agents: [{ ...agent, ...privateContent }] }),
		).toEqual({ agents: [agent] });
	});
});

describe('ImportBlockedErrorDto', () => {
	it('retains completed Preference results on a failure without blocking issues', () => {
		const response = {
			message: 'Package import failed.',
			preferences: [
				{ id: '09c33210-d8be-43a8-859f-1fec0501c035', scope: 'instance', status: 'created' },
			],
			counts: { preferences: { created: 1, updated: 0, removed: 0, skipped: 0 } },
		};
		expect(ImportBlockedErrorDto.parse(response)).toEqual(response);
	});

	it.each([
		{ kind: 'task-id', sourceTaskId: 'task-1', success: true },
		{ kind: 'task-id', sourceTaskId: undefined, success: false },
		{ kind: 'existing', sourceTaskId: undefined, success: true },
		{ kind: 'existing', sourceTaskId: 'task-1', success: false },
		{ kind: 'id', sourceTaskId: undefined, success: true },
		{ kind: 'id', sourceTaskId: 'task-1', success: false },
	])(
		'validates $kind conflicts with sourceTaskId=$sourceTaskId',
		({ kind, sourceTaskId, success }) => {
			const result = ImportBlockedErrorDto.safeParse({
				message: 'The package import is blocked.',
				issues: [
					{
						type: 'agent-conflict',
						kind,
						sourceAgentId: 'agent-1',
						projectId: 'proj-1',
						sourceTaskId,
						targetIds: ['target-1'],
					},
				],
			});

			expect(result.success).toBe(success);
		},
	);
});

describe('Preference import outcomes', () => {
	const result = importResultSchema.pick({ preferences: true });
	const outcome = { id: '09c33210-d8be-43a8-859f-1fec0501c035', status: 'created' };

	it.each([undefined, ''])('rejects a project outcome without a destination: %s', (projectId) => {
		expect(
			result.safeParse({ preferences: [{ ...outcome, scope: 'project', projectId }] }).success,
		).toBe(false);
	});

	it('retains the project destination only for project outcomes', () => {
		expect(
			result.parse({
				preferences: [
					{ ...outcome, scope: 'project', projectId: 'team' },
					{ ...outcome, scope: 'instance', projectId: 'irrelevant' },
					{ ...outcome, scope: 'user', projectId: 'irrelevant', userId: 'local-user' },
				],
			}).preferences,
		).toEqual([
			{ ...outcome, scope: 'project', projectId: 'team' },
			{ ...outcome, scope: 'instance' },
			{ ...outcome, scope: 'user' },
		]);
	});
});

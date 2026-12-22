import { DATA_TABLE_TOOL_ACTIONS } from '../../builder-tool-names';
import {
	AI_GATEWAY_MANAGED_TAG,
	base64EncodedSize,
	exceedsAttachmentSizeLimit,
	formatAttachmentSizeLimit,
	formatTotalAttachmentSizeLimit,
	MAX_ATTACHMENT_DECODED_BYTES,
	MAX_TOTAL_ATTACHMENT_BASE64_BYTES,
	MAX_TOTAL_ATTACHMENT_DECODED_BYTES,
	instanceAiFileAttachmentSchema,
	MAX_ATTACHMENT_BASE64_BYTES,
	applyBranchReadOnlyOverrides,
	appBlueprintSchema,
	buildCredentialDestinationGrantKey,
	buildDataTablesSessionGrantKey,
	buildOwnedDataTableGrantKey,
	buildExecuteNodeSessionGrantKey,
	buildUpdateWorkflowSessionGrantKey,
	buildSetupSkipGrantKey,
	parseSetupSkipGrants,
	buildFetchUrlGrantKey,
	confirmationRequestPayloadSchema,
	DEFAULT_INSTANCE_AI_PERMISSIONS,
	errorPayloadSchema,
	FETCH_URL_ALLOW_ALL_GRANT_KEY,
	InstanceAiAdminSettingsUpdateRequest,
	InstanceAiVerifyModelRequest,
	InstanceAiSendMessageRequest,
	instanceAiEventSchema,
	INSTANCE_AI_EPHEMERAL_EVENT_TYPES,
	isDisplayableConfirmationRequest,
	InstanceAiEnsureThreadRequest,
	findUnbackedSeedWorkflowTools,
	findSeedFolderIssues,
	instanceAiEvalSeedFolderSchema,
	InstanceAiEvalRestoreThreadRequest,
	InstanceAiThreadHistoryQuery,
	InstanceAiThreadMessagesQuery,
	INSTANCE_AI_THREAD_MESSAGES_DEFAULT_LIMIT,
	INSTANCE_AI_THREAD_MESSAGES_MAX_LIMIT,
	INSTANCE_AI_THREAD_MESSAGES_MAX_PAGE,
	instanceAiEvalSeedAgentSchema,
	INSTANCE_AI_EVAL_SEED_KNOWLEDGE_FILE_MAX_BYTES,
	findSeedKnowledgeFileIssues,
	findSeedKnowledgeCollectionIssues,
	INSTANCE_AI_EVAL_SEED_KNOWLEDGE_COLLECTION_MAX_COUNT,
	INSTANCE_AI_EVAL_SEED_KNOWLEDGE_TOTAL_MAX_BYTES,
	instanceAiAttachmentSchema,
	instanceAiHandoffContextSchema,
	instanceAiResourceAttachmentSchema,
	INSTANCE_AI_THREAD_SOURCES,
	isInstanceAiSandboxProvider,
	isKnownInstanceAiErrorCode,
	parseDomainAccessGrants,
	resolveInstanceAiPermissions,
	WEB_SEARCH_GRANT_KEY,
	workflowSetupNodeSchema,
	type InstanceAiConfirmationInputType,
	type InstanceAiConfirmationRequestPayload,
	type InstanceAiPermissions,
	instanceAiEvalAgentRunOptionsSchema,
} from '../instance-ai.schema';

describe('app blueprint schema', () => {
	const blueprint = {
		name: 'Planner',
		namespace: 'planner',
		description: 'Plan weekly tasks.',
		theme: 'both',
	} as const;

	it('ignores the visibility of blueprints from older threads', () => {
		expect(appBlueprintSchema.parse({ ...blueprint, visibility: 'instance' })).toEqual(blueprint);
	});

	it('accepts existing and new planned bindings', () => {
		expect(
			appBlueprintSchema.safeParse({
				...blueprint,
				bindings: [
					{
						kind: 'dataTable',
						name: 'Tasks',
						description: 'Stores weekly tasks.',
						status: 'existing',
						resourceId: 'table-1',
					},
					{
						kind: 'agent',
						name: 'Planning agent',
						description: 'Answers questions about tasks.',
						status: 'new',
					},
				],
			}).success,
		).toBe(true);
	});

	it('requires a resource id only for existing bindings', () => {
		const binding = {
			kind: 'workflow',
			name: 'Weekly summary',
			description: 'Creates the weekly summary.',
		};

		expect(
			appBlueprintSchema.safeParse({
				...blueprint,
				bindings: [{ ...binding, status: 'existing' }],
			}).success,
		).toBe(false);
		expect(
			appBlueprintSchema.safeParse({
				...blueprint,
				bindings: [{ ...binding, status: 'new', resourceId: 'workflow-1' }],
			}).success,
		).toBe(false);
	});
});

describe('Instance AI prompt version requests', () => {
	it('accepts an optional version pin and rejects empty or oversized pins', () => {
		const base = { message: 'Build a workflow', timeZone: 'UTC' };
		expect(InstanceAiSendMessageRequest.safeParse(base).success).toBe(true);
		expect(
			InstanceAiSendMessageRequest.parse({ ...base, promptVersion: ' default@1 ' }).promptVersion,
		).toBe('default@1');
		for (const promptVersion of ['', '   ', 'x'.repeat(129)]) {
			expect(InstanceAiSendMessageRequest.safeParse({ ...base, promptVersion }).success).toBe(
				false,
			);
		}
	});

	it('accepts a thread artifact index, including an empty one, and rejects an oversized list', () => {
		const base = { message: 'Change this', timeZone: 'UTC' };
		expect(
			InstanceAiSendMessageRequest.safeParse({
				...base,
				threadArtifacts: {
					artifacts: [{ type: 'workflow', id: 'wf-1', name: 'WhatsApp FAQ Auto-Responder' }],
					activeId: 'wf-1',
				},
			}).success,
		).toBe(true);
		expect(
			InstanceAiSendMessageRequest.safeParse({
				...base,
				threadArtifacts: { artifacts: [] },
			}).success,
		).toBe(true);
		expect(
			InstanceAiSendMessageRequest.safeParse({
				...base,
				threadArtifacts: {
					artifacts: Array.from({ length: 21 }, (_, index) => ({
						type: 'workflow' as const,
						id: `wf-${index}`,
					})),
				},
			}).success,
		).toBe(false);
	});
});

describe('sandbox provider', () => {
	it('accepts supported providers', () => {
		expect(isInstanceAiSandboxProvider('n8n-sandbox')).toBe(true);
		expect(isInstanceAiSandboxProvider('daytona')).toBe(true);
	});

	it('rejects unsupported or non-string providers', () => {
		expect(isInstanceAiSandboxProvider('local')).toBe(false);
		expect(isInstanceAiSandboxProvider('')).toBe(false);
		expect(isInstanceAiSandboxProvider(undefined)).toBe(false);
	});

	it('rejects unsupported providers on the admin settings update request', () => {
		expect(
			InstanceAiAdminSettingsUpdateRequest.safeParse({ sandboxProvider: 'local' }).success,
		).toBe(false);
		expect(
			InstanceAiAdminSettingsUpdateRequest.safeParse({ sandboxProvider: 'n8n-sandbox' }).success,
		).toBe(true);
	});
});

describe('model API format', () => {
	it.each([
		['auto', true],
		['responses', true],
		['chat', true],
		['chat-completions', false],
	])('reads %s on the settings update and model verify requests', (modelApiFormat, valid) => {
		expect(InstanceAiAdminSettingsUpdateRequest.safeParse({ modelApiFormat }).success).toBe(valid);
		expect(InstanceAiVerifyModelRequest.safeParse({ modelApiFormat }).success).toBe(valid);
	});
});

describe('instanceAiEventSchema', () => {
	it('preserves traceId on run-start events', () => {
		const event = {
			type: 'run-start',
			runId: 'run-1',
			agentId: 'agent-1',
			payload: { messageId: 'msg-1', traceId: 'trace-1' },
		};

		expect(instanceAiEventSchema.parse(event)).toEqual(event);
	});

	it('parses setup-items events (the FE drops any type failing this parse)', () => {
		const event = {
			type: 'setup-items',
			runId: 'run-1',
			agentId: 'agent-1',
			payload: {
				workflowId: 'wf-1',
				items: [
					{
						id: 'wf-1:credential:slackApi',
						kind: 'credential',
						credentialType: 'slackApi',
						nodeBindings: [{ nodeName: 'Send message' }],
					},
				],
			},
		};

		expect(instanceAiEventSchema.parse(event)).toEqual(event);
	});

	it('parses historical eval-setup agent events', () => {
		const event = {
			type: 'agent-spawned',
			runId: 'run-legacy-eval',
			agentId: 'agent-legacy-eval',
			payload: {
				parentId: 'agent-root',
				role: 'evaluation setup',
				tools: ['workflows'],
				taskId: 'task-legacy-eval',
				kind: 'eval-setup',
				title: 'Setting up evaluations',
				targetResource: { type: 'workflow', id: 'workflow-1' },
			},
		};

		expect(instanceAiEventSchema.parse(event)).toEqual(event);
	});

	describe('workflow-draft events', () => {
		const draftEvent = {
			type: 'workflow-draft',
			runId: 'run-1',
			agentId: 'agent-1',
			payload: {
				filePath: 'src/workflows/demo.workflow.ts',
				workflowId: 'wf-1',
				revision: 2,
				workflow: {
					name: 'Demo',
					nodes: [
						{
							id: 'node-1',
							name: 'Start',
							type: 'n8n-nodes-base.manualTrigger',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
						},
					],
					connections: {
						Start: { main: [[{ node: 'Set', type: 'main', index: 0 }]] },
					},
				},
			},
		};

		it('parses a draft of a bound workflow', () => {
			expect(instanceAiEventSchema.parse(draftEvent)).toEqual(draftEvent);
		});

		it('parses a draft without a workflow id', () => {
			const { workflowId: _workflowId, ...payload } = draftEvent.payload;
			const event = { ...draftEvent, payload };

			expect(instanceAiEventSchema.parse(event)).toEqual(event);
		});

		it('keeps the node groups of a draft', () => {
			const nodeGroups = [
				{ id: 'g-1', name: 'Intake', nodeIds: ['node-1'], description: 'Reads leads' },
			];
			const event = {
				...draftEvent,
				payload: {
					...draftEvent.payload,
					workflow: { ...draftEvent.payload.workflow, nodeGroups },
				},
			};

			const parsed = instanceAiEventSchema.parse(event);

			expect(parsed.type === 'workflow-draft' && parsed.payload.workflow.nodeGroups).toEqual(
				nodeGroups,
			);
		});

		it('rejects a draft without a file path', () => {
			const { filePath: _filePath, ...payload } = draftEvent.payload;

			expect(instanceAiEventSchema.safeParse({ ...draftEvent, payload }).success).toBe(false);
		});

		it('is ephemeral, so drafts are never persisted or replayed', () => {
			expect(INSTANCE_AI_EPHEMERAL_EVENT_TYPES.has('workflow-draft')).toBe(true);
		});
	});

	describe('workflow-draft-issues events', () => {
		const issuesEvent = {
			type: 'workflow-draft-issues',
			runId: 'run-1',
			agentId: 'agent-1',
			payload: {
				filePath: 'src/workflows/demo.workflow.ts',
				revision: 2,
				issues: [
					{ code: 'SET_INVALID_ASSIGNMENT', message: 'Bad assignment', nodeName: 'Set' },
					{ code: 'GROUP_DROPPED_OVER_CEILING', message: 'Too many groups' },
				],
			},
		};

		it('parses issues with and without a node name', () => {
			expect(instanceAiEventSchema.parse(issuesEvent)).toEqual(issuesEvent);
		});

		it('rejects issues without a file path', () => {
			const { filePath: _filePath, ...payload } = issuesEvent.payload;

			expect(instanceAiEventSchema.safeParse({ ...issuesEvent, payload }).success).toBe(false);
		});

		it('rejects more than 50 issues', () => {
			const issues = Array.from({ length: 51 }, () => issuesEvent.payload.issues[0]);
			const event = { ...issuesEvent, payload: { ...issuesEvent.payload, issues } };

			expect(instanceAiEventSchema.safeParse(event).success).toBe(false);
		});

		it('is ephemeral, so issues are never persisted or replayed', () => {
			expect(INSTANCE_AI_EPHEMERAL_EVENT_TYPES.has('workflow-draft-issues')).toBe(true);
		});
	});

	it('keeps setup-items durable (not ephemeral) so snapshots survive refresh', () => {
		expect(INSTANCE_AI_EPHEMERAL_EVENT_TYPES.has('setup-items')).toBe(false);
	});

	it('parses a preferences-applied event that names the rows the turn carried', () => {
		const event = {
			type: 'preferences-applied',
			runId: 'run-1',
			agentId: 'agent-1',
			payload: {
				preferences: [
					{ id: 'pref-1', scope: 'user' },
					{ id: 'pref-2', scope: 'project', projectId: 'p-1', projectName: 'Marketing' },
				],
				renderedLength: 240,
				injectedThisTurn: true,
			},
		};

		expect(instanceAiEventSchema.parse(event)).toEqual(event);
	});

	it('parses an older stored event that still names a carrying run', () => {
		// Events written before the field was removed stay in the durable log.
		const payload = {
			preferences: [{ id: 'pref-1', scope: 'instance' }],
			renderedLength: 240,
			injectedThisTurn: false,
		};
		const event = { type: 'preferences-applied', runId: 'run-2', agentId: 'agent-1', payload };

		expect(
			instanceAiEventSchema.parse({ ...event, payload: { ...payload, carriedFromRunId: 'run-1' } }),
		).toEqual(event);
	});

	it('parses a turn that reused an earlier block', () => {
		const event = {
			type: 'preferences-applied',
			runId: 'run-2',
			agentId: 'agent-1',
			payload: {
				preferences: [{ id: 'pref-1', scope: 'instance' }],
				renderedLength: 240,
				injectedThisTurn: false,
			},
		};

		expect(instanceAiEventSchema.parse(event)).toEqual(event);
	});

	it('parses an empty payload, which says the turn applied no preferences', () => {
		const event = {
			type: 'preferences-applied',
			runId: 'run-1',
			agentId: 'agent-1',
			payload: { preferences: [], renderedLength: 0, injectedThisTurn: true },
		};

		expect(instanceAiEventSchema.parse(event)).toEqual(event);
	});

	it('keeps preferences-applied durable, so a reload still reports the turn', () => {
		// A live-only frame would leave the plus menu blank for every turn a client
		// missed, and a week-old thread could never answer the question at all.
		expect(INSTANCE_AI_EPHEMERAL_EVENT_TYPES.has('preferences-applied')).toBe(false);
	});

	it('keeps cloud-browser-window-changed durable, so a reconnect still moves the live view', () => {
		// A live-only frame missed during a reconnect would leave the live view on the old window.
		expect(INSTANCE_AI_EPHEMERAL_EVENT_TYPES.has('cloud-browser-window-changed')).toBe(false);
	});

	it('drops malformed or unknown-kind items individually instead of failing the event', () => {
		const event = {
			type: 'setup-items',
			runId: 'run-1',
			agentId: 'agent-1',
			payload: {
				workflowId: 'wf-1',
				items: [
					// Missing credentialType.
					{ id: 'wf-1:credential:slackApi', kind: 'credential' },
					// A kind this client predates.
					{ id: 'wf-1:question:q-1', kind: 'question', prompt: 'Region?' },
					{
						id: 'wf-1:credential:notionApi',
						kind: 'credential',
						credentialType: 'notionApi',
					},
				],
			},
		};

		const result = instanceAiEventSchema.safeParse(event);
		expect(result.success).toBe(true);
		if (result.success && result.data.type === 'setup-items') {
			expect(result.data.payload.items).toEqual([
				{
					id: 'wf-1:credential:notionApi',
					kind: 'credential',
					credentialType: 'notionApi',
				},
			]);
		}
	});
});

describe('errorPayloadSchema', () => {
	it('accepts a payload without a code', () => {
		expect(errorPayloadSchema.parse({ content: 'boom' })).toEqual({ content: 'boom' });
	});

	it('accepts the quota_exhausted code', () => {
		const payload = { content: 'out of credits', code: 'quota_exhausted' as const };
		expect(errorPayloadSchema.parse(payload)).toEqual(payload);
	});

	it('accepts an unknown code and preserves it (forward-compatible)', () => {
		// A newer service may emit an error code an older client doesn't recognize.
		// The wire schema must not reject it, otherwise the whole error event is
		// dropped by instanceAiEventSchema.safeParse before the reducer's
		// unknown-code fallback can render a generic error.
		const parsed = errorPayloadSchema.safeParse({ content: 'boom', code: 'some_future_code' });
		expect(parsed.success).toBe(true);
		expect(parsed.success && parsed.data.code).toBe('some_future_code');
	});
});

describe('isKnownInstanceAiErrorCode', () => {
	it('is true for a recognized code', () => {
		expect(isKnownInstanceAiErrorCode('quota_exhausted')).toBe(true);
	});

	it('is false for an unknown code or undefined', () => {
		expect(isKnownInstanceAiErrorCode('some_future_code')).toBe(false);
		expect(isKnownInstanceAiErrorCode(undefined)).toBe(false);
	});
});

describe('workflowSetupNodeSchema credentials', () => {
	const baseNode = {
		name: 'Gemini',
		type: 'n8n-nodes-base.lmChatGoogleGemini',
		typeVersion: 1,
		parameters: {},
		position: [0, 0] as [number, number],
		id: 'node-1',
	};

	it('accepts AI Gateway-managed credential entries', () => {
		const result = workflowSetupNodeSchema.safeParse({
			node: {
				...baseNode,
				credentials: { googlePalmApi: { id: null, name: '', __aiGatewayManaged: true } },
			},
			isTrigger: false,
		});

		expect(result.success).toBe(true);
		expect(result.data?.node.credentials?.googlePalmApi).toEqual({
			id: null,
			name: '',
			__aiGatewayManaged: true,
		});
	});

	it('accepts real credential entries', () => {
		const result = workflowSetupNodeSchema.safeParse({
			node: {
				...baseNode,
				credentials: { googlePalmApi: { id: 'cred-123', name: 'My Gemini' } },
			},
			isTrigger: false,
		});

		expect(result.success).toBe(true);
		expect(result.data?.node.credentials?.googlePalmApi?.id).toBe('cred-123');
	});

	it('rejects null id without __aiGatewayManaged: true', () => {
		const result = workflowSetupNodeSchema.safeParse({
			node: {
				...baseNode,
				credentials: { googlePalmApi: { id: null, name: 'My Cred' } },
			},
			isTrigger: false,
		});

		expect(result.success).toBe(false);
	});

	it('exports the shared AI Gateway-managed setup tag', () => {
		expect(AI_GATEWAY_MANAGED_TAG).toBe('__AI_GATEWAY_MANAGED__');
	});
});

describe('applyBranchReadOnlyOverrides', () => {
	it('should block all write permissions while preserving safe ones', () => {
		const result = applyBranchReadOnlyOverrides({ ...DEFAULT_INSTANCE_AI_PERMISSIONS });

		// These should remain unchanged (safe for read-only instances)
		expect(result.fetchUrl).toBe('require_approval');
		expect(result.mcpRead).toBe('always_allow');
		expect(result.mcpWrite).toBe('require_approval');
		expect(result.publishWorkflow).toBe('require_approval');
		expect(result.createCredential).toBe('require_approval');
		expect(result.deleteCredential).toBe('require_approval');
		expect(result.restoreWorkflowVersion).toBe('require_approval');
		expect(result.mutateDataTableRows).toBe('require_approval');
		expect(result.deleteMcpServer).toBe('require_approval');

		// These should all be blocked
		expect(result.createSkill).toBe('blocked');
		expect(result.updateSkill).toBe('blocked');
		expect(result.deleteSkill).toBe('blocked');
		expect(result.createWorkflow).toBe('blocked');
		expect(result.updateWorkflow).toBe('blocked');
		expect(result.runWorkflow).toBe('blocked');
		expect(result.deleteWorkflow).toBe('blocked');
		expect(result.createFolder).toBe('blocked');
		expect(result.deleteFolder).toBe('blocked');
		expect(result.moveWorkflowToFolder).toBe('blocked');
		expect(result.tagWorkflow).toBe('blocked');
		expect(result.createDataTable).toBe('blocked');
		expect(result.deleteDataTable).toBe('blocked');
		expect(result.mutateDataTableSchema).toBe('blocked');
		expect(result.cleanupTestExecutions).toBe('blocked');
		expect(result.executeNode).toBe('blocked');
	});

	it('should preserve safe permissions even when set to always_allow', () => {
		const permissions: InstanceAiPermissions = {
			...DEFAULT_INSTANCE_AI_PERMISSIONS,
			publishWorkflow: 'always_allow',
			createCredential: 'always_allow',
			deleteCredential: 'always_allow',
		};

		const result = applyBranchReadOnlyOverrides(permissions);

		expect(result.publishWorkflow).toBe('always_allow');
		expect(result.createCredential).toBe('always_allow');
		expect(result.deleteCredential).toBe('always_allow');
	});

	it('keeps an admin block on data table row writes', () => {
		const result = applyBranchReadOnlyOverrides({
			...DEFAULT_INSTANCE_AI_PERMISSIONS,
			mutateDataTableRows: 'blocked',
		});
		expect(result.mutateDataTableRows).toBe('blocked');
	});

	it('blocks createPreference on a read-only branch like every other write', () => {
		const result = applyBranchReadOnlyOverrides(DEFAULT_INSTANCE_AI_PERMISSIONS);
		expect(result.createPreference).toBe('blocked');
	});

	it('should not mutate the original permissions object', () => {
		const original = { ...DEFAULT_INSTANCE_AI_PERMISSIONS };
		applyBranchReadOnlyOverrides(original);

		expect(original.createWorkflow).toBe('require_approval');
	});
});

describe('resolveInstanceAiPermissions', () => {
	it('should fill missing keys from the defaults', () => {
		const result = resolveInstanceAiPermissions({ createWorkflow: 'always_allow' });

		expect(result.createWorkflow).toBe('always_allow');
		expect(result.deleteWorkflow).toBe('require_approval');
		expect(result.executeNode).toBe('require_approval');
		expect(result.mcpRead).toBe('always_allow');
		expect(result.mcpWrite).toBe('require_approval');
	});

	it('should carry a blocked runWorkflow over to executeNode', () => {
		const result = resolveInstanceAiPermissions({ runWorkflow: 'blocked' });

		expect(result.executeNode).toBe('blocked');
	});

	it('should not carry an always_allow runWorkflow over to executeNode', () => {
		const result = resolveInstanceAiPermissions({ runWorkflow: 'always_allow' });

		expect(result.executeNode).toBe('require_approval');
	});

	it('should prefer an explicit executeNode over the runWorkflow fallback', () => {
		expect(
			resolveInstanceAiPermissions({ runWorkflow: 'blocked', executeNode: 'always_allow' })
				.executeNode,
		).toBe('always_allow');
		expect(
			resolveInstanceAiPermissions({ runWorkflow: 'always_allow', executeNode: 'blocked' })
				.executeNode,
		).toBe('blocked');
	});

	it('should not mutate the persisted permissions object', () => {
		const persisted: Partial<InstanceAiPermissions> = { runWorkflow: 'blocked' };
		resolveInstanceAiPermissions(persisted);

		expect(persisted.executeNode).toBeUndefined();
	});
});

describe('createPreference permission', () => {
	it('defaults to always_allow, because the tool never pauses for approval', () => {
		expect(DEFAULT_INSTANCE_AI_PERMISSIONS.createPreference).toBe('always_allow');
	});

	it.each(['always_allow', 'blocked'] as const)('accepts %s from the settings API', (mode) => {
		const parsed = InstanceAiAdminSettingsUpdateRequest.safeParse({
			permissions: { createPreference: mode },
		});
		expect(parsed.success).toBe(true);
	});

	it('refuses require_approval from the settings API', () => {
		const parsed = InstanceAiAdminSettingsUpdateRequest.safeParse({
			permissions: { createPreference: 'require_approval' },
		});
		expect(parsed.success).toBe(false);
	});
});

function makeConfirmation(
	overrides: Partial<InstanceAiConfirmationRequestPayload> = {},
): InstanceAiConfirmationRequestPayload {
	return {
		requestId: 'req-1',
		toolCallId: 'tc-1',
		toolName: 'tool',
		args: {},
		severity: 'info',
		message: 'Please approve',
		...overrides,
	};
}

describe('confirmationRequestPayloadSchema', () => {
	it('preserves an explicit credential selection requirement', () => {
		const payload = makeConfirmation({ requireUserSelection: true });

		expect(confirmationRequestPayloadSchema.parse(payload)).toEqual(payload);
	});

	it('preserves a credential destination requiring approval', () => {
		const payload = makeConfirmation({
			credentialDestination: {
				origin: 'https://api.example.com',
				nodeNames: ['Fetch account'],
			},
		});

		expect(confirmationRequestPayloadSchema.parse(payload)).toEqual(payload);
	});

	it('requires a credential destination to be an exact HTTP origin', () => {
		const result = confirmationRequestPayloadSchema.safeParse(
			makeConfirmation({
				credentialDestination: {
					origin: 'https://api.example.com/v1',
					nodeNames: ['Fetch account'],
				},
			}),
		);

		expect(result.success).toBe(false);
	});
});

describe('isDisplayableConfirmationRequest', () => {
	it('treats approval and text messages as displayable', () => {
		expect(isDisplayableConfirmationRequest(makeConfirmation({ inputType: 'approval' }))).toBe(
			true,
		);
		expect(isDisplayableConfirmationRequest(makeConfirmation({ inputType: 'text' }))).toBe(true);
	});

	it('does not treat metadata-only approval prompts as displayable', () => {
		expect(isDisplayableConfirmationRequest(makeConfirmation({ message: '   ' }))).toBe(false);
	});

	it('does not treat intro-only questions prompts as displayable', () => {
		expect(
			isDisplayableConfirmationRequest(
				makeConfirmation({
					inputType: 'questions',
					message: '',
					introMessage: 'A little context before the questions',
				}),
			),
		).toBe(false);
	});

	it('recognizes typed display variants', () => {
		expect(
			isDisplayableConfirmationRequest(
				makeConfirmation({
					inputType: 'questions',
					message: '',
					questions: [{ id: 'q1', question: 'Pick one', type: 'single', options: ['A'] }],
				}),
			),
		).toBe(true);
		expect(
			isDisplayableConfirmationRequest(
				makeConfirmation({
					inputType: 'resource-decision',
					message: '',
					resourceDecision: {
						toolGroup: 'filesystem',
						resource: '/tmp',
						description: 'Access /tmp',
						options: ['allowForSession'],
					},
				}),
			),
		).toBe(true);
		expect(
			isDisplayableConfirmationRequest(
				makeConfirmation({
					message: '',
					setupRequests: [
						{
							node: {
								name: 'Webhook',
								type: 'n8n-nodes-base.webhook',
								typeVersion: 1,
								parameters: {},
								position: [0, 0],
								id: 'node-1',
							},
							isTrigger: true,
						},
					],
				}),
			),
		).toBe(true);
		expect(
			isDisplayableConfirmationRequest(
				makeConfirmation({
					message: '',
					credentialRequests: [
						{ credentialType: 'httpBasicAuth', reason: 'Required', existingCredentials: [] },
					],
				}),
			),
		).toBe(true);
		expect(
			isDisplayableConfirmationRequest(
				makeConfirmation({
					message: '',
					domainAccess: { url: 'https://example.com', host: 'example.com' },
				}),
			),
		).toBe(true);
		expect(
			isDisplayableConfirmationRequest(
				makeConfirmation({
					message: '',
					channelConfig: { integrationType: 'slack', agentId: 'agent-1' },
				}),
			),
		).toBe(true);
		expect(
			isDisplayableConfirmationRequest(
				makeConfirmation({
					message: '',
					testListener: {
						workflowId: 'wf-1',
						triggers: [
							{
								nodeName: 'Webhook',
								url: 'http://localhost:5678/webhook-test/abc',
								method: 'POST',
							},
						],
						deadlineAt: '2026-01-01T00:10:00.000Z',
					},
				}),
			),
		).toBe(true);
		expect(
			isDisplayableConfirmationRequest(
				makeConfirmation({
					message: '',
					inputType: 'app-blueprint',
					appBlueprint: {
						name: 'Planner',
						namespace: 'planner',
						description: 'Plan weekly tasks.',
						theme: 'both',
					},
				}),
			),
		).toBe(true);
	});

	it('does not treat credential flow metadata as displayable on its own', () => {
		expect(
			isDisplayableConfirmationRequest(
				makeConfirmation({
					message: '',
					credentialFlow: { stage: 'finalize' },
				}),
			),
		).toBe(false);
	});

	it('keeps the input type switch exhaustive', () => {
		const handled = {
			approval: true,
			text: true,
			questions: true,
			'resource-decision': true,
			continue: true,
			'app-blueprint': true,
		} satisfies Record<InstanceAiConfirmationInputType, true>;

		expect(Object.keys(handled)).toHaveLength(6);
	});
});

describe('instance-ai launch schema', () => {
	it('requires a known source', () => {
		expect(
			() =>
				new InstanceAiEnsureThreadRequest({
					projectId: 'project-1',
				} as unknown as ConstructorParameters<typeof InstanceAiEnsureThreadRequest>[0]),
		).toThrow();
		expect(
			() =>
				new InstanceAiEnsureThreadRequest({
					projectId: 'project-1',
					source: 'totally-made-up',
				} as unknown as ConstructorParameters<typeof InstanceAiEnsureThreadRequest>[0]),
		).toThrow();
	});

	it.each(INSTANCE_AI_THREAD_SOURCES)('accepts taxonomy source %s', (source) => {
		const parsed = new InstanceAiEnsureThreadRequest({
			projectId: 'project-1',
			source,
		});
		expect(parsed.source).toBe(source);
	});

	it('parses an ensure-thread request with launch fields', () => {
		const parsed = new InstanceAiEnsureThreadRequest({
			projectId: 'project-1',
			origin: 'external',
			source: 'website-template',
			sourceContext: { templateId: '42' },
		});
		expect(parsed.origin).toBe('external');
		expect(parsed.source).toBe('website-template');
		expect(parsed.sourceContext).toEqual({ templateId: '42' });
	});

	it('rejects an oversized sourceContext', () => {
		const big = { blob: 'x'.repeat(3000) };
		expect(
			() =>
				new InstanceAiEnsureThreadRequest({
					projectId: 'project-1',
					source: 'assistant_page',
					sourceContext: big,
				}),
		).toThrow();
	});
});

describe('data-tables session grant keys', () => {
	it('builds action-scoped keys matching the frontend always-allow format', () => {
		expect(buildDataTablesSessionGrantKey('create')).toBe('data-tables:create');
		expect(buildDataTablesSessionGrantKey('insert-rows')).toBe('data-tables:insert-rows');
	});

	it('builds an owned-table key that differs from every action key', () => {
		const actionKeys = DATA_TABLE_TOOL_ACTIONS.map(buildDataTablesSessionGrantKey);
		expect(actionKeys).not.toContain(buildOwnedDataTableGrantKey('x'));
	});

	it('encodes the table id in the owned-table key', () => {
		expect(buildOwnedDataTableGrantKey('a/b:c')).toBe('data-tables:owned:a%2Fb%3Ac');
	});
});

describe('node execution session grant keys', () => {
	it('scopes the key by resource and operation', () => {
		expect(
			buildExecuteNodeSessionGrantKey('n8n-nodes-base.slack', {
				resource: 'message',
				operation: 'post',
			}),
		).toBe('nodes:execute:n8n-nodes-base.slack:message:post');
	});

	it('falls back to the first scoping parameter a node without resource/operation declares', () => {
		expect(
			buildExecuteNodeSessionGrantKey('n8n-nodes-base.httpRequest', {
				method: 'POST',
				url: 'https://example.com/v4/sheets',
			}),
		).toBe('nodes:execute:n8n-nodes-base.httpRequest:https://example.com/v4/sheets');
		// `mode` precedes `url` in the fallback order, so a node declaring both is scoped by mode.
		expect(
			buildExecuteNodeSessionGrantKey('n8n-nodes-base.set', { mode: 'manual', url: 'https://x' }),
		).toBe('nodes:execute:n8n-nodes-base.set:manual');
	});

	it('refuses a key a fallback parameter would push past the column width', () => {
		expect(
			buildExecuteNodeSessionGrantKey('n8n-nodes-base.graphql', { query: 'q'.repeat(600) }),
		).toBeNull();
	});

	it('keeps the key at the node type when nothing scopes the call', () => {
		expect(buildExecuteNodeSessionGrantKey('n8n-nodes-base.filter', { conditions: {} })).toBe(
			'nodes:execute:n8n-nodes-base.filter',
		);
		expect(buildExecuteNodeSessionGrantKey('n8n-nodes-base.filter')).toBe(
			'nodes:execute:n8n-nodes-base.filter',
		);
	});
});

describe('workflow update session grant keys', () => {
	it('builds per-workflow keys matching the frontend always-allow format', () => {
		expect(buildUpdateWorkflowSessionGrantKey('wf-1')).toBe('workflows:update:wf-1');
	});
});

describe('credential destination session grant keys', () => {
	it('encodes the workflow and exact origin', () => {
		expect(buildCredentialDestinationGrantKey('workflow:1', 'https://api.example.com:8443')).toBe(
			'credential-destination:workflow%3A1:https%3A%2F%2Fapi.example.com%3A8443',
		);
	});
});

describe('workflow-setup skip keys', () => {
	it('round-trips credential types and ignores unrelated keys', () => {
		const keys = new Set([
			buildSetupSkipGrantKey('slackApi'),
			buildSetupSkipGrantKey('Wait for Form'),
			'executions:run:wf-1',
		]);

		expect(buildSetupSkipGrantKey('slackApi')).toBe('workflows:setup-skip:slackApi');
		expect(parseSetupSkipGrants(keys)).toEqual(new Set(['slackApi', 'Wait for Form']));
	});

	it('does not collide with the workflow-update namespace', () => {
		expect(parseSetupSkipGrants(new Set([buildUpdateWorkflowSessionGrantKey('wf-1')])).size).toBe(
			0,
		);
	});
});

describe('domain-access grant keys', () => {
	it('builds and parses per-host grant keys round-trip', () => {
		const key = buildFetchUrlGrantKey('example.com');
		expect(key).toBe('fetch-url:example.com');

		const parsed = parseDomainAccessGrants(new Set([key]));
		expect(parsed.approvedDomains.has('example.com')).toBe(true);
		expect(parsed.allDomainsApproved).toBe(false);
		expect(parsed.webSearchApproved).toBe(false);
	});

	it('parses the blanket allow-all and web-search keys', () => {
		const parsed = parseDomainAccessGrants(
			new Set([FETCH_URL_ALLOW_ALL_GRANT_KEY, WEB_SEARCH_GRANT_KEY]),
		);
		expect(parsed.allDomainsApproved).toBe(true);
		expect(parsed.webSearchApproved).toBe(true);
		expect(parsed.approvedDomains.size).toBe(0);
	});

	it('ignores unrelated grant keys (e.g. executions:run)', () => {
		const parsed = parseDomainAccessGrants(
			new Set([buildFetchUrlGrantKey('a.com'), 'executions:run:wf-1']),
		);
		expect(parsed.approvedDomains).toEqual(new Set(['a.com']));
		expect(parsed.allDomainsApproved).toBe(false);
		expect(parsed.webSearchApproved).toBe(false);
	});

	it('does not treat the allow-all key as a host', () => {
		const parsed = parseDomainAccessGrants(new Set([FETCH_URL_ALLOW_ALL_GRANT_KEY]));
		expect(parsed.approvedDomains.size).toBe(0);
		expect(parsed.allDomainsApproved).toBe(true);
	});
});

describe('instanceAiEvalSeedAgentSchema resource references', () => {
	const config = {
		name: 'Support Triage',
		model: 'anthropic/claude-sonnet-5-5',
		instructions: 'Triage inbound tickets.',
	};
	const agent = (over: Record<string, unknown> = {}) => ({
		id: 'AgEnT12345678901',
		config,
		...over,
	});
	const errorOf = (result: { success: boolean; error?: { issues: unknown[] } }) =>
		result.success ? '' : JSON.stringify(result.error?.issues);

	it('accepts an agent whose references are all backed', () => {
		const result = instanceAiEvalSeedAgentSchema.safeParse(
			agent({
				config: { ...config, skills: [{ type: 'skill', id: 'skill_1' }] },
				skills: {
					skill_1: { name: 'Triage rules', description: 'How to sort', instructions: 'Label it.' },
				},
			}),
		);
		expect(result.success).toBe(true);
	});

	it('rejects a skill reference with no body', () => {
		// A restored agent missing the skill reads as a build failure, not a broken fixture.
		const result = instanceAiEvalSeedAgentSchema.safeParse(
			agent({ config: { ...config, skills: [{ type: 'skill', id: 'skill_1' }] } }),
		);
		expect(result.success).toBe(false);
		expect(errorOf(result)).toContain('carries no body');
	});

	const toolBody = (name: string) => ({
		code: `export default new Tool("${name}");`,
		descriptor: {
			name,
			description: 'Look up an order',
			systemInstruction: null,
			inputSchema: null,
			outputSchema: null,
			hasSuspend: false,
			hasResume: false,
			hasToMessage: false,
			requireApproval: false,
			providerOptions: null,
		},
	});

	it('accepts a custom tool reference backed by its body', () => {
		const result = instanceAiEvalSeedAgentSchema.safeParse(
			agent({
				config: { ...config, tools: [{ type: 'custom', id: 'my_tool' }] },
				tools: { my_tool: toolBody('my_tool') },
			}),
		);
		expect(result.success).toBe(true);
	});

	it('keeps the untrusted-output marker of a custom tool body', () => {
		const body = toolBody('my_tool');
		const result = instanceAiEvalSeedAgentSchema.safeParse(
			agent({
				config: { ...config, tools: [{ type: 'custom', id: 'my_tool' }] },
				tools: {
					my_tool: { ...body, descriptor: { ...body.descriptor, outputTrust: 'untrusted' } },
				},
			}),
		);
		expect(result.success && result.data.tools?.my_tool.descriptor.outputTrust).toBe('untrusted');
	});

	it('rejects a custom tool reference with no body', () => {
		const result = instanceAiEvalSeedAgentSchema.safeParse(
			agent({ config: { ...config, tools: [{ type: 'custom', id: 'my_tool' }] } }),
		);
		expect(result.success).toBe(false);
		expect(errorOf(result)).toContain('references custom tool');
	});

	it('rejects a custom tool body stored under a different name', () => {
		const result = instanceAiEvalSeedAgentSchema.safeParse(
			agent({
				config: { ...config, tools: [{ type: 'custom', id: 'my_tool' }] },
				tools: { my_tool: toolBody('other_tool') },
			}),
		);
		expect(result.success).toBe(false);
		expect(errorOf(result)).toContain('stored under its own name');
	});

	it('rejects declared tasks, which a seed cannot carry bodies for', () => {
		const result = instanceAiEvalSeedAgentSchema.safeParse(
			agent({ config: { ...config, tasks: [{ type: 'task', id: 'nightly' }] } }),
		);
		expect(result.success).toBe(false);
		expect(errorOf(result)).toContain('tasks');
	});

	it('still accepts node and workflow tools', () => {
		const result = instanceAiEvalSeedAgentSchema.safeParse(
			agent({ config: { ...config, tools: [{ type: 'workflow', workflow: 'Daily digest' }] } }),
		);
		expect(result.success).toBe(true);
	});

	it('rejects duplicate seed agent ids', () => {
		// The harness remaps ids through a Set, so both entries take ONE fresh id and
		// the second `create` on the pinned id aborts the restore.
		const result = InstanceAiEvalRestoreThreadRequest.safeParse({
			threadId: '11111111-1111-4111-8111-111111111111',
			messages: [],
			agents: [agent(), agent()],
		});
		expect(result.success).toBe(false);
		expect(errorOf(result)).toContain('Duplicate seed agent id');
	});

	it('accepts a sub-agent relationship backed by another seeded agent', () => {
		const result = InstanceAiEvalRestoreThreadRequest.safeParse({
			threadId: '11111111-1111-4111-8111-111111111111',
			messages: [],
			agents: [
				agent({ config: { ...config, subAgents: { agents: [{ agentId: 'AgEnT99999999999' }] } } }),
				agent({ id: 'AgEnT99999999999', config: { ...config, name: 'Helper' } }),
			],
		});

		expect(result.success).toBe(true);
	});

	it.each([
		{
			name: 'self reference',
			referencedAgentId: 'AgEnT12345678901',
			expectedError: 'cannot use itself as a sub-agent',
		},
		{
			name: 'unbacked reference',
			referencedAgentId: 'AgEnT99999999999',
			expectedError: 'is not included in the seed',
		},
	])('rejects a $name', ({ referencedAgentId, expectedError }) => {
		const result = InstanceAiEvalRestoreThreadRequest.safeParse({
			threadId: '11111111-1111-4111-8111-111111111111',
			messages: [],
			agents: [
				agent({
					config: { ...config, subAgents: { agents: [{ agentId: referencedAgentId }] } },
				}),
			],
		});

		expect(result.success).toBe(false);
		expect(errorOf(result)).toContain(expectedError);
	});

	it('rejects an inherited property name as a backed skill body', () => {
		const result = instanceAiEvalSeedAgentSchema.safeParse(
			agent({ config: { ...config, skills: [{ type: 'skill', id: 'constructor' }] }, skills: {} }),
		);
		expect(result.success).toBe(false);
		expect(errorOf(result)).toContain('carries no body');
	});

	it('flags a workflow tool no seeded workflow name backs', () => {
		// Cross-field, so it lives beside the schema rather than in it.
		const unbacked = findUnbackedSeedWorkflowTools({
			workflows: [{ name: 'Batch loop' }],
			agents: [
				{
					id: 'AgEnT12345678901',
					config: { tools: [{ type: 'workflow', workflow: 'wf12345678' }] },
				},
			],
		});
		expect(unbacked).toEqual([{ agentId: 'AgEnT12345678901', target: 'wf12345678' }]);

		const backed = findUnbackedSeedWorkflowTools({
			workflows: [{ name: 'Batch loop' }],
			agents: [
				{
					id: 'AgEnT12345678901',
					config: { tools: [{ type: 'workflow', workflow: 'Batch loop' }] },
				},
			],
		});
		expect(backed).toEqual([]);
	});
});

describe('instanceAiEvalSeedAgentSchema knowledge files', () => {
	const agent = (knowledgeFiles: unknown) => ({
		id: 'AgEnT12345678901',
		config: {
			name: 'Front Desk',
			model: 'anthropic/claude-sonnet-5-5',
			instructions: 'Answer from the manuals.',
		},
		knowledgeFiles,
	});
	const file = (name: string, content = 'Check-in starts at 3 pm.') => ({ name, content });
	const parse = (knowledgeFiles: unknown) =>
		instanceAiEvalSeedAgentSchema.safeParse(agent(knowledgeFiles));
	const errorOf = (result: { success: boolean; error?: { issues: unknown[] } }) =>
		result.success ? '' : JSON.stringify(result.error?.issues);

	it('accepts markdown, text and csv files', () => {
		const result = parse([file('checkin.md'), file('rates.csv'), file('notes.txt')]);
		expect(result.success).toBe(true);
	});

	it('rejects an extension the seed cannot carry as text', () => {
		const result = parse([file('manual.pdf')]);
		expect(result.success).toBe(false);
		expect(errorOf(result)).toContain('.md, .txt or .csv');
	});

	it('rejects two files with the same name', () => {
		// The knowledge base refuses a duplicate name, so the restore would fail late.
		const result = parse([file('checkin.md'), file('checkin.md', 'other')]);
		expect(result.success).toBe(false);
		expect(errorOf(result)).toContain('Duplicate knowledge file name');
	});

	it('rejects more than ten files', () => {
		const files = Array.from({ length: 11 }, (_, index) => file(`manual-${index}.md`));
		expect(parse(files).success).toBe(false);
	});

	it('rejects a file above the size limit, counted in bytes', () => {
		// Two bytes per character, so the character count alone would pass.
		const content = 'é'.repeat(INSTANCE_AI_EVAL_SEED_KNOWLEDGE_FILE_MAX_BYTES / 2 + 1);
		const result = parse([file('big.md', content)]);
		expect(result.success).toBe(false);
		expect(errorOf(result)).toContain('larger than');
	});

	it('rejects an empty file', () => {
		expect(parse([file('empty.md', '')]).success).toBe(false);
	});

	it('rejects a name with a path in it', () => {
		expect(parse([file('manuals/checkin.md')]).success).toBe(false);
	});

	it('rejects a name that is only an extension, which the knowledge base reads as no extension', () => {
		expect(parse([file('.md')]).success).toBe(false);
	});

	it('accepts a base name that ends in a dot, which the knowledge base still reads as an extension', () => {
		expect(parse([file('hotel..md')]).success).toBe(true);
	});

	it('rejects a name with a delete character', () => {
		expect(parse([file('check\u007fin.md')]).success).toBe(false);
	});
});

describe('findSeedKnowledgeFileIssues', () => {
	const config = { name: 'Desk', model: 'anthropic/claude-sonnet-5-5', instructions: 'x' };
	const fullFile = (name: string) => ({
		name,
		content: 'x'.repeat(INSTANCE_AI_EVAL_SEED_KNOWLEDGE_FILE_MAX_BYTES),
	});

	it('accepts files up to the total limit across agents', () => {
		const rest =
			INSTANCE_AI_EVAL_SEED_KNOWLEDGE_TOTAL_MAX_BYTES -
			2 * INSTANCE_AI_EVAL_SEED_KNOWLEDGE_FILE_MAX_BYTES;
		const agents = [
			{ id: 'agentOne0001', config, knowledgeFiles: [fullFile('a.md')] },
			{
				id: 'agentTwo0001',
				config,
				knowledgeFiles: [fullFile('b.md'), { name: 'c.md', content: 'x'.repeat(rest) }],
			},
		];
		expect(findSeedKnowledgeFileIssues(agents)).toEqual([]);
	});

	it('flags files whose total across agents is above the limit', () => {
		// Each file fits, but the restore request and the case carry them all.
		const agents = [
			{ id: 'agentOne0001', config, knowledgeFiles: [fullFile('a.md'), fullFile('b.md')] },
			{ id: 'agentTwo0001', config, knowledgeFiles: [fullFile('c.md')] },
		];
		expect(findSeedKnowledgeFileIssues(agents)).toEqual([
			expect.stringContaining('knowledge files total'),
		]);
	});

	it('is enforced by the restore request', () => {
		const result = InstanceAiEvalRestoreThreadRequest.safeParse({
			threadId: '6f1f2f8e-3a0b-4c8e-9f0a-1b2c3d4e5f60',
			messages: [],
			agents: [
				{ id: 'agentOne0001', config, knowledgeFiles: [fullFile('a.md'), fullFile('b.md')] },
				{ id: 'agentTwo0001', config, knowledgeFiles: [fullFile('c.md'), fullFile('d.md')] },
			],
		});
		expect(result.success).toBe(false);
	});
});

describe('findSeedKnowledgeCollectionIssues', () => {
	const rooms = {
		name: 'Rooms',
		description: 'Room types and prices',
		files: [{ name: 'rooms.md', content: 'Double room: 120 EUR.' }],
		agentIds: ['agentOne0001'],
	};
	const agents = [{ id: 'agentOne0001' }];

	it('accepts collections with unique names linked to seed agents', () => {
		expect(
			findSeedKnowledgeCollectionIssues({
				agents,
				knowledgeCollections: [rooms, { ...rooms, name: 'Restaurant', agentIds: [] }],
			}),
		).toEqual([]);
	});

	it('flags a duplicate name, an unknown agent and an agent linked twice', () => {
		const issues = findSeedKnowledgeCollectionIssues({
			agents,
			knowledgeCollections: [
				rooms,
				{ ...rooms, agentIds: ['agentOne0001', 'agentOne0001', 'missingAgent'] },
			],
		});

		expect(issues).toEqual([
			expect.stringContaining('Duplicate seed knowledge collection name "Rooms"'),
			expect.stringContaining('names agent "agentOne0001" more than once'),
			expect.stringContaining('names agent "missingAgent", which is not included'),
		]);
	});

	it('counts agent files and collection files in the total size', () => {
		const fullFile = (name: string) => ({
			name,
			content: 'x'.repeat(INSTANCE_AI_EVAL_SEED_KNOWLEDGE_FILE_MAX_BYTES),
		});
		// The agent files fit alone. The collection file takes the total above the limit.
		const issues = findSeedKnowledgeCollectionIssues({
			agents: [{ id: 'agentOne0001', knowledgeFiles: [fullFile('a.md'), fullFile('b.md')] }],
			knowledgeCollections: [{ ...rooms, files: [fullFile('c.md')] }],
		});

		expect(issues).toEqual([expect.stringContaining('across agents and collections')]);
	});

	it('limits the number of collections in the restore request', () => {
		const tooMany = Array.from(
			{ length: INSTANCE_AI_EVAL_SEED_KNOWLEDGE_COLLECTION_MAX_COUNT + 1 },
			(_, index) => ({ ...rooms, name: `Collection ${index}` }),
		);
		const result = InstanceAiEvalRestoreThreadRequest.safeParse({
			threadId: '6f1f2f8e-3a0b-4c8e-9f0a-1b2c3d4e5f60',
			messages: [],
			knowledgeCollections: tooMany,
		});

		expect(result.success).toBe(false);
	});
});

describe('instanceAiFileAttachmentSchema size bound', () => {
	function attachmentWithEncodedSize(bytes: number) {
		return {
			type: 'file' as const,
			data: 'A'.repeat(bytes),
			mimeType: 'image/png',
			fileName: 'pasted.png',
		};
	}

	it('accepts a payload exactly at the base64 limit', () => {
		const result = instanceAiFileAttachmentSchema.safeParse(
			attachmentWithEncodedSize(MAX_ATTACHMENT_BASE64_BYTES),
		);
		expect(result.success).toBe(true);
	});

	it('rejects a payload one byte over the base64 limit', () => {
		const result = instanceAiFileAttachmentSchema.safeParse(
			attachmentWithEncodedSize(MAX_ATTACHMENT_BASE64_BYTES + 1),
		);
		expect(result.success).toBe(false);
	});

	it('bounds the base64-encoded size, not the decoded size', () => {
		// The provider limit applies to the encoded payload. A bound expressed in
		// decoded bytes would be ~4/3 larger and admit payloads it rejects.
		const decodedUnitBound = Math.ceil((MAX_ATTACHMENT_BASE64_BYTES * 4) / 3);
		const result = instanceAiFileAttachmentSchema.safeParse(
			attachmentWithEncodedSize(decodedUnitBound),
		);
		expect(result.success).toBe(false);
	});

	it('states the limit as the raw file size the user sees, not the encoded one', () => {
		const result = instanceAiFileAttachmentSchema.safeParse(
			attachmentWithEncodedSize(MAX_ATTACHMENT_BASE64_BYTES + 1),
		);
		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues[0].message).toContain(formatAttachmentSizeLimit());
		}
	});
});

describe('base64EncodedSize', () => {
	it.each([
		[0, 0],
		[1, 4],
		[2, 4],
		[3, 4],
		[4, 8],
	])('encodes %i raw bytes as %i base64 bytes', (raw, encoded) => {
		expect(base64EncodedSize(raw)).toBe(encoded);
	});

	it('inflates by roughly 4/3', () => {
		expect(base64EncodedSize(3 * 1024 * 1024)).toBe(4 * 1024 * 1024);
	});
});

describe('exceedsAttachmentSizeLimit', () => {
	// A file is measured by its *encoded* size, so the largest file that fits is
	// three quarters of the limit — not the limit itself.
	const largestAllowedRawBytes = (MAX_ATTACHMENT_BASE64_BYTES / 4) * 3;

	it('accepts a file whose encoded form lands exactly on the limit', () => {
		expect(exceedsAttachmentSizeLimit(largestAllowedRawBytes)).toBe(false);
	});

	it('rejects a file whose encoded form crosses the limit', () => {
		expect(exceedsAttachmentSizeLimit(largestAllowedRawBytes + 1)).toBe(true);
	});

	it('rejects a raw size that only fits when the 4/3 inflation is ignored', () => {
		// This is the case a naive `file.size > limit` check lets through.
		expect(largestAllowedRawBytes + 1).toBeLessThan(MAX_ATTACHMENT_BASE64_BYTES);
		expect(exceedsAttachmentSizeLimit(MAX_ATTACHMENT_BASE64_BYTES)).toBe(true);
	});
});

describe('MAX_ATTACHMENT_DECODED_BYTES', () => {
	it('is the largest raw file whose encoded form still fits', () => {
		expect(exceedsAttachmentSizeLimit(MAX_ATTACHMENT_DECODED_BYTES)).toBe(false);
		expect(exceedsAttachmentSizeLimit(MAX_ATTACHMENT_DECODED_BYTES + 1)).toBe(true);
	});

	it('is smaller than the encoded limit, because base64 inflates', () => {
		expect(MAX_ATTACHMENT_DECODED_BYTES).toBeLessThan(MAX_ATTACHMENT_BASE64_BYTES);
	});
});

describe('formatAttachmentSizeLimit', () => {
	// Users compare against the file on their disk, which is the decoded size. Quoting
	// the encoded limit would tell someone with an 8 MB file that it "exceeds 10 MB".
	it('describes the limit as the raw file size a user would see', () => {
		expect(formatAttachmentSizeLimit()).toBe('7.5 MB');
	});
});

describe('instanceAiFileAttachmentSchema rejection message', () => {
	it('quotes the raw-file limit, not the encoded one', () => {
		const result = instanceAiFileAttachmentSchema.safeParse({
			type: 'file',
			data: 'A'.repeat(MAX_ATTACHMENT_BASE64_BYTES + 1),
			mimeType: 'image/png',
			fileName: 'pasted.png',
		});

		expect(result.success).toBe(false);
		if (!result.success) {
			const { message } = result.error.issues[0];
			expect(message).toContain('7.5 MB');
			expect(message).not.toContain('10 MB');
		}
	});

	it('tells the user what to do about it', () => {
		const result = instanceAiFileAttachmentSchema.safeParse({
			type: 'file',
			data: 'A'.repeat(MAX_ATTACHMENT_BASE64_BYTES + 1),
			mimeType: 'image/png',
			fileName: 'pasted.png',
		});

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues[0].message.toLowerCase()).toContain('smaller');
		}
	});
});

describe('total attachment budget', () => {
	it('exposes the combined ceiling as a raw file size', () => {
		expect(MAX_TOTAL_ATTACHMENT_DECODED_BYTES).toBe((MAX_TOTAL_ATTACHMENT_BASE64_BYTES / 4) * 3);
	});

	it('describes the combined limit for user-facing copy', () => {
		expect(formatTotalAttachmentSizeLimit()).toBe('12.0 MB');
	});

	it('leaves room for more than one max-size file', () => {
		expect(MAX_TOTAL_ATTACHMENT_DECODED_BYTES).toBeGreaterThan(MAX_ATTACHMENT_DECODED_BYTES);
	});
});

describe('instanceAiAttachmentSchema — nodes attachment', () => {
	const nodesAttachment = (overrides: Record<string, unknown> = {}) => ({
		type: 'nodes',
		workflowId: 'wf-1',
		sets: [{ nodes: [{ id: 'n1', name: 'HTTP Request' }] }],
		...overrides,
	});

	it('accepts a single set with one loose node and no optional fields', () => {
		const result = instanceAiAttachmentSchema.safeParse(nodesAttachment());
		expect(result.success).toBe(true);
	});

	it('accepts optional parent workflow display metadata', () => {
		const result = instanceAiAttachmentSchema.safeParse(
			nodesAttachment({ workflowName: 'Orders' }),
		);
		expect(result.success).toBe(true);
	});

	it('rejects parent workflow display metadata over 255 characters', () => {
		const result = instanceAiAttachmentSchema.safeParse(
			nodesAttachment({ workflowName: 'a'.repeat(256) }),
		);
		expect(result.success).toBe(false);
	});

	it('accepts a chain set with inputNode, outputNode, and canvasGroupId', () => {
		const result = instanceAiAttachmentSchema.safeParse(
			nodesAttachment({
				sets: [
					{
						nodes: [
							{ id: 'n1', name: 'HTTP Request' },
							{ id: 'n2', name: 'Set' },
							{ id: 'n3', name: 'IF' },
						],
						inputNode: { id: 'n0', name: 'Webhook' },
						outputNode: { id: 'n4', name: 'Slack' },
						canvasGroupId: 'g1',
						canvasGroupName: 'My Group 1',
					},
				],
			}),
		);
		expect(result.success).toBe(true);
	});

	it('accepts two sets at once', () => {
		const result = instanceAiAttachmentSchema.safeParse(
			nodesAttachment({
				sets: [
					{ nodes: [{ id: 'n1' }] },
					{ nodes: [{ id: 'n2' }, { id: 'n3' }], inputNode: { id: 'n1' } },
				],
			}),
		);
		expect(result.success).toBe(true);
	});

	it('rejects a missing workflowId', () => {
		const result = instanceAiAttachmentSchema.safeParse(nodesAttachment({ workflowId: undefined }));
		expect(result.success).toBe(false);
	});

	it('rejects an empty sets array', () => {
		const result = instanceAiAttachmentSchema.safeParse(nodesAttachment({ sets: [] }));
		expect(result.success).toBe(false);
	});

	it('rejects a set with an empty nodes array', () => {
		const result = instanceAiAttachmentSchema.safeParse(nodesAttachment({ sets: [{ nodes: [] }] }));
		expect(result.success).toBe(false);
	});

	it('rejects more than 50 sets', () => {
		const sets = Array.from({ length: 51 }, (_, i) => ({ nodes: [{ id: `n${i}` }] }));
		const result = instanceAiAttachmentSchema.safeParse(nodesAttachment({ sets }));
		expect(result.success).toBe(false);
	});

	it('rejects more than 50 nodes in a single set', () => {
		const nodes = Array.from({ length: 51 }, (_, i) => ({ id: `n${i}` }));
		const result = instanceAiAttachmentSchema.safeParse(nodesAttachment({ sets: [{ nodes }] }));
		expect(result.success).toBe(false);
	});

	it('accepts node refs without a name', () => {
		const result = instanceAiAttachmentSchema.safeParse(
			nodesAttachment({
				sets: [
					{
						nodes: [{ id: 'n1' }],
						inputNode: { id: 'n0' },
						outputNode: { id: 'n2' },
					},
				],
			}),
		);
		expect(result.success).toBe(true);
	});

	it('still accepts file, workflow, and agent attachments unchanged', () => {
		expect(
			instanceAiAttachmentSchema.safeParse({
				type: 'file',
				data: 'YQ==',
				mimeType: 'text/plain',
				fileName: 'a.txt',
			}).success,
		).toBe(true);
		expect(instanceAiAttachmentSchema.safeParse({ type: 'workflow', id: 'wf-1' }).success).toBe(
			true,
		);
		expect(
			instanceAiAttachmentSchema.safeParse({ type: 'agent', id: 'agent-1', projectId: 'proj-1' })
				.success,
		).toBe(true);
	});

	it('is also accepted by instanceAiResourceAttachmentSchema', () => {
		const result = instanceAiResourceAttachmentSchema.safeParse(nodesAttachment());
		expect(result.success).toBe(true);
	});
});

describe('instanceAiAttachmentSchema — Gateway credits action attachment', () => {
	const action = {
		type: 'gateway-action',
		slug: 'n8n-connect-search-the-web',
		nodeTypeName: '@n8n/mcp-registry.n8nConnectSearchTheWeb',
		title: 'Search the web',
	};

	it('accepts an action the user chose from the offer', () => {
		expect(instanceAiResourceAttachmentSchema.safeParse(action).success).toBe(true);
		expect(instanceAiAttachmentSchema.safeParse(action).success).toBe(true);
	});

	it.each(['slug', 'nodeTypeName', 'title'])('rejects an action without %s', (field) => {
		const { [field as keyof typeof action]: _omitted, ...rest } = action;
		expect(instanceAiResourceAttachmentSchema.safeParse(rest).success).toBe(false);
	});
});

describe('InstanceAiThreadMessagesQuery', () => {
	it('defaults to the first page at the default limit', () => {
		expect(InstanceAiThreadMessagesQuery.parse({})).toEqual({
			limit: INSTANCE_AI_THREAD_MESSAGES_DEFAULT_LIMIT,
			page: 0,
		});
	});

	it('coerces the string query params a URL carries', () => {
		expect(InstanceAiThreadMessagesQuery.parse({ limit: '25', page: '2', raw: 'true' })).toEqual({
			limit: 25,
			page: 2,
			raw: 'true',
		});
	});

	it('accepts the ceilings', () => {
		const result = InstanceAiThreadMessagesQuery.safeParse({
			limit: INSTANCE_AI_THREAD_MESSAGES_MAX_LIMIT,
			page: INSTANCE_AI_THREAD_MESSAGES_MAX_PAGE,
		});
		expect(result.success).toBe(true);
	});

	it.each([
		{ limit: INSTANCE_AI_THREAD_MESSAGES_MAX_LIMIT + 1 },
		{ limit: 0 },
		{ limit: -1 },
		{ limit: 1.5 },
		{ page: INSTANCE_AI_THREAD_MESSAGES_MAX_PAGE + 1 },
		{ page: -1 },
		{ cursor: '' },
		{ cursor: 'a'.repeat(513) },
	])('rejects out-of-range paging (%o)', (query) => {
		expect(InstanceAiThreadMessagesQuery.safeParse(query).success).toBe(false);
	});
});

describe('instanceAiHandoffContextSchema', () => {
	it('accepts the setup panel execute context', () => {
		const result = instanceAiHandoffContextSchema.safeParse({
			source: 'setup-panel-execute',
			workflowId: 'wf-1',
		});
		expect(result.success).toBe(true);
	});

	it('rejects a setup panel execute context without a workflowId', () => {
		expect(
			instanceAiHandoffContextSchema.safeParse({ source: 'setup-panel-execute' }).success,
		).toBe(false);
		expect(
			instanceAiHandoffContextSchema.safeParse({ source: 'setup-panel-execute', workflowId: '' })
				.success,
		).toBe(false);
	});

	it('rejects an unknown source', () => {
		expect(
			instanceAiHandoffContextSchema.safeParse({ source: 'setup-panel', workflowId: 'wf-1' })
				.success,
		).toBe(false);
	});
});

describe('instanceAiEvalSeedFolderSchema', () => {
	const errorOf = (result: { success: boolean; error?: { issues: unknown[] } }) =>
		result.success ? '' : JSON.stringify(result.error?.issues);
	const folder = (overrides: Record<string, unknown> = {}) => ({
		id: 'odwFolder0001',
		name: 'ODW',
		...overrides,
	});

	it('accepts a root folder and a nested folder', () => {
		expect(instanceAiEvalSeedFolderSchema.safeParse(folder()).success).toBe(true);
		expect(
			instanceAiEvalSeedFolderSchema.safeParse(
				folder({ id: 'odwArchive001', parentFolderId: 'odwFolder0001' }),
			).success,
		).toBe(true);
	});

	it('rejects an id under 8 characters, like a seed data table id', () => {
		expect(instanceAiEvalSeedFolderSchema.safeParse(folder({ id: 'odw1' })).success).toBe(false);
	});

	it('rejects a name that is not already trimmed', () => {
		// The live turn names the folder the way a user would, so the created name
		// must match the authored one verbatim. A silent trim would hide the mismatch.
		expect(instanceAiEvalSeedFolderSchema.safeParse(folder({ name: ' ODW' })).success).toBe(false);
		expect(instanceAiEvalSeedFolderSchema.safeParse(folder({ name: 'ODW ' })).success).toBe(false);
	});

	it('rejects a name with a slash, the folderPath separator', () => {
		const result = instanceAiEvalSeedFolderSchema.safeParse(folder({ name: 'ODW/Archive' }));
		expect(result.success).toBe(false);
		expect(errorOf(result)).toContain('/');
	});

	it("applies n8n's own folder name rules", () => {
		expect(instanceAiEvalSeedFolderSchema.safeParse(folder({ name: '' })).success).toBe(false);
		expect(instanceAiEvalSeedFolderSchema.safeParse(folder({ name: '...' })).success).toBe(false);
		expect(instanceAiEvalSeedFolderSchema.safeParse(folder({ name: '.hidden' })).success).toBe(
			false,
		);
		expect(
			instanceAiEvalSeedFolderSchema.safeParse(folder({ name: 'O'.repeat(129) })).success,
		).toBe(false);
	});
});

describe('findSeedFolderIssues', () => {
	it('returns nothing for a valid tree with workflows placed in declared folders', () => {
		expect(
			findSeedFolderIssues({
				folders: [
					{ id: 'odwFolder0001' },
					{ id: 'odwArchive001', parentFolderId: 'odwFolder0001' },
				],
				workflows: [{ id: 'odwSignal1Wf', parentFolderId: 'odwArchive001' }, { id: 'rootWf00001' }],
			}),
		).toEqual([]);
	});

	it('flags a duplicate folder id', () => {
		const issues = findSeedFolderIssues({
			folders: [{ id: 'odwFolder0001' }, { id: 'odwFolder0001' }],
		});
		expect(issues).toEqual([expect.stringContaining('Duplicate seed folder id "odwFolder0001"')]);
	});

	it('flags a folder whose parent is not declared', () => {
		const issues = findSeedFolderIssues({
			folders: [{ id: 'odwArchive001', parentFolderId: 'missingFolder1' }],
		});
		expect(issues).toEqual([expect.stringContaining('"missingFolder1"')]);
	});

	it('flags a folder that is its own parent as a cycle', () => {
		const issues = findSeedFolderIssues({
			folders: [{ id: 'odwFolder0001', parentFolderId: 'odwFolder0001' }],
		});
		expect(issues).toEqual(['Seed folder "odwFolder0001" is in a parent cycle']);
	});

	it('flags every member of a parent cycle, and every folder that descends from it', () => {
		const issues = findSeedFolderIssues({
			folders: [
				{ id: 'folderAaaaaa', parentFolderId: 'folderBbbbbb' },
				{ id: 'folderBbbbbb', parentFolderId: 'folderAaaaaa' },
				{ id: 'folderCccccc', parentFolderId: 'folderAaaaaa' },
			],
		});
		expect(issues).toEqual([
			'Seed folder "folderAaaaaa" is in a parent cycle',
			'Seed folder "folderBbbbbb" is in a parent cycle',
			'Seed folder "folderCccccc" descends from a parent cycle',
		]);
	});

	it('flags a workflow placed in a folder the seed does not declare', () => {
		const issues = findSeedFolderIssues({
			folders: [{ id: 'odwFolder0001' }],
			workflows: [{ id: 'odwSignal1Wf', parentFolderId: 'nopeFolder001' }],
		});
		expect(issues).toEqual([
			expect.stringContaining('Seed workflow "odwSignal1Wf" is placed in folder "nopeFolder001"'),
		]);
	});
});

describe('InstanceAiEvalRestoreThreadRequest workflow node groups', () => {
	const request = (nodeGroups: unknown) => ({
		threadId: '11111111-1111-4111-8111-111111111111',
		messages: [],
		workflows: [{ id: 'wf-1', name: 'Grouped', nodes: [], connections: {}, nodeGroups }],
	});

	it('accepts seed workflow node groups', () => {
		const result = InstanceAiEvalRestoreThreadRequest.safeParse(
			request([{ id: 'group-1', name: 'Notify', nodeIds: ['node-1'] }]),
		);
		expect(result.success).toBe(true);
	});

	it('rejects a malformed node group', () => {
		expect(
			InstanceAiEvalRestoreThreadRequest.safeParse(request([{ id: 'group-1', nodeIds: 'node-1' }]))
				.success,
		).toBe(false);
		expect(
			InstanceAiEvalRestoreThreadRequest.safeParse(
				request([{ id: 'group-1', name: '', nodeIds: ['node-1'] }]),
			).success,
		).toBe(false);
	});
});

describe('InstanceAiEvalRestoreThreadRequest folders', () => {
	const threadId = '11111111-1111-4111-8111-111111111111';

	it('accepts folders and a workflow with a parentFolderId', () => {
		const result = InstanceAiEvalRestoreThreadRequest.safeParse({
			threadId,
			messages: [],
			folders: [{ id: 'odwFolder0001', name: 'ODW' }],
			workflows: [
				{
					id: 'odwSignal1Wf',
					name: 'Odds Watch - 1',
					nodes: [],
					connections: {},
					parentFolderId: 'odwFolder0001',
				},
			],
		});
		expect(result.success).toBe(true);
	});

	it('rejects a duplicate id and a parent cycle in the request itself', () => {
		// A caller that validates with the schema alone must not accept a graph the
		// restore cannot create.
		const duplicate = InstanceAiEvalRestoreThreadRequest.safeParse({
			threadId,
			messages: [],
			folders: [
				{ id: 'odwFolder0001', name: 'ODW' },
				{ id: 'odwFolder0001', name: 'ODW 2' },
			],
		});
		expect(duplicate.success).toBe(false);

		const cycle = InstanceAiEvalRestoreThreadRequest.safeParse({
			threadId,
			messages: [],
			folders: [
				{ id: 'folderAaaaaa', name: 'A', parentFolderId: 'folderBbbbbb' },
				{ id: 'folderBbbbbb', name: 'B', parentFolderId: 'folderAaaaaa' },
			],
		});
		expect(cycle.success).toBe(false);
	});

	it('caps folders at 20', () => {
		const result = InstanceAiEvalRestoreThreadRequest.safeParse({
			threadId,
			messages: [],
			folders: Array.from({ length: 21 }, (_, i) => ({
				id: `folder${String(i).padStart(8, '0')}`,
				name: `Folder ${String(i)}`,
			})),
		});
		expect(result.success).toBe(false);
	});
});

describe('InstanceAiThreadHistoryQuery', () => {
	it('defaults the page size and trims the search text', () => {
		expect(InstanceAiThreadHistoryQuery.parse({ search: ' Invoice ' })).toEqual({
			limit: 30,
			search: 'Invoice',
		});
	});

	it.each([
		{ limit: 0 },
		{ limit: 101 },
		{ search: 'x'.repeat(501) },
		{ search: 'invoice\u0000draft' },
		{ cursor: '' },
	])('rejects %o', (query) => {
		expect(InstanceAiThreadHistoryQuery.safeParse(query).success).toBe(false);
	});
});

describe('instanceAiEvalAgentRunOptionsSchema pinned clock', () => {
	it('accepts a pinned time with an offset and an IANA timezone', () => {
		const options = { now: '2027-09-13T09:00:00+02:00', timezone: 'Europe/Berlin' };
		expect(instanceAiEvalAgentRunOptionsSchema.parse(options)).toEqual(options);
	});

	it('accepts a pinned time in UTC without a timezone', () => {
		expect(
			instanceAiEvalAgentRunOptionsSchema.safeParse({ now: '2027-09-13T07:00:00Z' }).success,
		).toBe(true);
	});

	it.each([
		{ now: '2027-09-13' },
		{ now: 'next Monday' },
		{ now: '2027-09-13T09:00:00Z', timezone: 'Mars/Olympus' },
		{ now: '2027-09-13T09:00:00Z', timezone: '+05:00' },
	])('rejects %o', (options) => {
		expect(instanceAiEvalAgentRunOptionsSchema.safeParse(options).success).toBe(false);
	});
});

describe('model connection target', () => {
	const connection = { type: 'openAiApi', data: { apiKey: 'k' } };

	it.each([
		// Older clients send no target
		{},
		{ id: null },
		{ id: 'credential-id' },
		{ id: null, name: 'EU production', use: false },
		{ id: 'credential-id', use: true },
	])('accepts the target %o on a save and on a check', (target) => {
		const modelConnection = { ...connection, ...target };

		expect(
			InstanceAiAdminSettingsUpdateRequest.safeParse({ modelConnection }).data?.modelConnection,
		).toEqual(modelConnection);
		expect(
			InstanceAiVerifyModelRequest.safeParse({ connection: modelConnection }).data?.connection,
		).toEqual(modelConnection);
	});

	it('trims the name of a connection', () => {
		const modelConnection = { ...connection, name: '  EU production  ' };

		expect(
			InstanceAiAdminSettingsUpdateRequest.safeParse({ modelConnection }).data?.modelConnection
				?.name,
		).toBe('EU production');
	});

	it.each([
		['a name of two characters after the trim', { name: ' EU ' }],
		['a name of 129 characters', { name: 'a'.repeat(129) }],
		['an empty target', { id: '' }],
	])('rejects %s', (_case, target) => {
		expect(
			InstanceAiAdminSettingsUpdateRequest.safeParse({
				modelConnection: { ...connection, ...target },
			}).success,
		).toBe(false);
	});

	it('keeps the target fields off the sandbox and search connections', () => {
		const result = InstanceAiAdminSettingsUpdateRequest.safeParse({
			searchConnection: { type: 'braveSearchApi', data: { apiKey: 'k' }, id: 'credential-id' },
		});

		expect(result.data?.searchConnection).toEqual({
			type: 'braveSearchApi',
			data: { apiKey: 'k' },
		});
	});
});

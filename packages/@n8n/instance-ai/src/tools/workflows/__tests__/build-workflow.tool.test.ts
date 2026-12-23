import { isZodSchema } from '@n8n/agents';
import {
	instanceAiSetupCredentialAppliedKey,
	instanceAiSetupCredentialSelectionKey,
	type InstanceAiSetupCredentialSelection,
} from '@n8n/api-types';
import { node, trigger, workflow, type WorkflowJSON } from '@n8n/workflow-sdk';

import { executeTool } from '../../../__tests__/tool-test-utils';
import { FolderResolutionError } from '../../../errors/folder-resolution.error';
import { OutsideThreadProjectError } from '../../../errors/outside-thread-project.error';
import { WorkflowNotFoundError } from '../../../errors/workflow-not-found.error';
import { WorkflowSaveConflictError } from '../../../errors/workflow-save-conflict.error';
import type { ThreadRecord } from '../../../storage/thread-patch';
import { emitTraceOnlyChildRun } from '../../../tracing/langsmith-tracing';
import type { InstanceAiContext, WorkflowDetail } from '../../../types';
import type { WorkflowBuildOutcome } from '../../../workflow-loop/workflow-loop-state';
import {
	autoImportMissingSdkSymbols,
	buildWorkflowInputSchema,
	createBuildWorkflowTool,
} from '../build-workflow.tool';
import { collectHostSdkValidatorWarnings } from '../host-sdk-validation';
import { NODE_VERSION_CHANGES_NOTE } from '../node-version-changes';
import { prepareWorkflowSetup } from '../prepare-workflow-setup';
import {
	buildCredentialMap,
	buildCredentialResolutionNote,
	resolveCredentials,
} from '../resolve-credentials';
import type { SetupRequest } from '../setup-workflow.schema';
import type { WorkflowDraft } from '../workflow-draft-publisher';
import { analyzeWorkflow, getValidCredentialTypes } from '../setup-workflow.service';
import {
	getWorkflowSourceFileBinding,
	hashWorkflowSource,
	saveWorkflowSourceFileBinding,
} from '../workflow-file-bindings';
import { ensureWebhookIds } from '../workflow-json-utils';
import { compileWorkflowSource } from '../workflow-source-compiler';
import { appendWorkflowSourceDiagnostics } from '../workflow-source-diagnostics';
import { partitionWarnings, type ValidationWarning } from '../workflow-validation-warnings';
import { modelsDevCatalogFixture } from './fixtures/models-dev-catalog';
import { KAFKA_TYPE, kafkaNodeTypes } from './fixtures/node-version-types';

// Passthrough spy: real behavior (handle-fallback path in unit env), observable calls.
vi.mock('../../../tracing/langsmith-tracing', async () => {
	const actual = await vi.importActual<Record<string, unknown>>(
		'../../../tracing/langsmith-tracing',
	);
	return {
		...actual,
		emitTraceOnlyChildRun: vi.fn(actual.emitTraceOnlyChildRun as typeof emitTraceOnlyChildRun),
	};
});

// Metric spans would change the trace child-run counts that these tests assert.
vi.mock('../../../tracing/builder-metric-event', () => ({
	emitBuilderMetric: vi.fn(async () => await Promise.resolve()),
}));

vi.mock('../workflow-validation-warnings', async () => {
	const actual = await vi.importActual<typeof import('../workflow-validation-warnings')>(
		'../workflow-validation-warnings',
	);
	return {
		...actual,
		partitionWarnings: vi.fn((warnings: unknown[]) => ({ blocking: [], informational: warnings })),
	};
});

const generatedWorkflow = {
	name: 'Generated workflow',
	nodes: [
		{
			id: 'webhook-1',
			name: 'Webhook',
			type: 'n8n-nodes-base.webhook',
			typeVersion: 2,
			position: [0, 0] as [number, number],
			parameters: {},
		},
	],
	connections: {},
};

vi.mock('../workflow-source-diagnostics', () => ({
	appendWorkflowSourceDiagnostics: vi.fn(
		async (_context, _filePath, errors: string[]) => await Promise.resolve(errors),
	),
}));

vi.mock('../workflow-source-compiler', () => ({
	compileWorkflowSource: vi.fn(),
}));

vi.mock('../resolve-credentials', () => ({
	buildCredentialMap: vi.fn(async () => await Promise.resolve(new Map())),
	buildCredentialResolutionNote: vi.fn(() => undefined),
	isN8nCreditsWalletDepleted: vi.fn(async () => await Promise.resolve(false)),
	resolveCredentials: vi.fn(
		async () =>
			await Promise.resolve({
				mockedNodeNames: [],
				mockedCredentialTypes: [],
				mockedCredentialsByNode: {},
				heldForNewCredentialTypes: [],
				resolvedCredentialsByNode: {},
			}),
	),
}));

vi.mock('../setup-workflow.service', () => ({
	analyzeWorkflow: vi.fn(async () => await Promise.resolve([])),
	getValidCredentialTypes: vi.fn(async () => new Set<string>()),
	stripStaleCredentialsFromWorkflow: vi.fn(async () => await Promise.resolve()),
}));

vi.mock('../workflow-json-utils', async () => {
	const actual = await vi.importActual('../workflow-json-utils');
	return {
		...actual,
		ensureWebhookIds: vi.fn(async () => await Promise.resolve()),
	};
});

// Parse the catalog with the real parser, but only from the fetch that the test
// context supplies. The shared cache and the live models.dev stay out of the tests.
vi.mock('@n8n/agents/catalog', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/agents/catalog')>();
	return {
		...actual,
		getCachedCatalog: vi.fn(async (options?: { fetch?: typeof fetch }) =>
			options?.fetch ? await actual.fetchProviderCatalog({ fetch: options.fetch }) : undefined,
		),
	};
});

// LLM-backed services must never hit the network from unit tests.
vi.mock('../classify-node-destructiveness.service', () => ({
	classifyNodesForSimulation: vi.fn(async () => await Promise.resolve([])),
}));
vi.mock('../generate-simulation-fixtures.service', async (importOriginal) => ({
	...(await importOriginal<object>()),
	generateSimulationFixtures: vi.fn(async () => await Promise.resolve({})),
}));

type BuildToolOutput = {
	success: boolean;
	filePath: string;
	grouping?: {
		topLevelItemCount: number;
		ceiling: number;
		groupCount: number;
		droppedGroupCount: number;
		decision: string;
		reason?: string;
	};
	sourceHash?: string;
	workflowId?: string;
	workflowName?: string;
	workItemId?: string;
	verificationReadiness?: {
		status: string;
		reason?: string;
		guidance?: string;
	};
	executionIntent?: string;
	setupRequirement?: {
		status: string;
		reason?: string;
		guidance?: string;
	};
	postBuildFlow?: {
		required: boolean;
		skillId: string;
		reason: string;
		guidance: string;
		instructions: string;
	};
	warnings?: string[];
	errors?: string[];
	remediation?: {
		category: string;
		shouldEdit: boolean;
		reason?: string;
		guidance?: string;
	};
};

function makeContext(input: {
	source?: string;
	filePath?: string;
	overrides?: Partial<InstanceAiContext>;
}) {
	const source = input.source ?? 'workflow source';
	const filePath = input.filePath ?? 'src/workflows/main.workflow.ts';
	const files = new Map<string, string>([[filePath, source]]);
	const trackTelemetry = vi.fn<(eventName: string, properties: Record<string, unknown>) => void>();

	const context = {
		userId: 'user-1',
		runId: 'run-1',
		workflowService: {
			createFromWorkflowJSON: vi.fn(
				async () =>
					await Promise.resolve({
						id: 'wf-1',
						versionId: 'v-1',
						activeVersionId: null,
						checksum: 'checksum-create',
					}),
			),
			updateFromWorkflowJSON: vi.fn(
				async (workflowId: string) =>
					await Promise.resolve({
						id: workflowId,
						versionId: 'v-next',
						activeVersionId: null,
						checksum: 'checksum-update',
					}),
			),
			get: vi.fn(
				async (workflowId: string) =>
					await Promise.resolve({
						id: workflowId,
						versionId: 'v-current',
						checksum: 'checksum-current',
					}),
			),
			getAsWorkflowJSON: vi.fn(async () => await Promise.resolve({ name: 'Target workflow' })),
			clearAiTemporary: vi.fn(async () => await Promise.resolve()),
		},
		credentialService: {},
		nodeService: {},
		dataTableService: {},
		executionService: {},
		workspace: {
			filesystem: {
				readFile: vi.fn(async (path: string) => {
					const content = files.get(path);
					if (content === undefined) throw new Error(`ENOENT ${path}`);
					return await Promise.resolve(content);
				}),
				writeFile: vi.fn(async (path: string, content: string | Buffer) => {
					files.set(path, Buffer.isBuffer(content) ? content.toString('utf-8') : content);
					await Promise.resolve();
				}),
			},
		},
		trackTelemetry,
		permissions: { createWorkflow: 'always_allow', updateWorkflow: 'always_allow' },
		logger: { warn: vi.fn(), debug: vi.fn() },
		...input.overrides,
	} as unknown as InstanceAiContext;

	return { context, files, filePath, trackTelemetry };
}

function workflowSourceBuildFailure(error: string) {
	return {
		success: false as const,
		reason: 'workflow_source_build_failed' as const,
		editable: true,
		errors: [error],
		summary: 'Workflow source failed during sandbox execution.',
	};
}

describe('createBuildWorkflowTool', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(appendWorkflowSourceDiagnostics).mockImplementation(
			async (_context, _filePath, errors) => await Promise.resolve(errors),
		);
		vi.mocked(compileWorkflowSource).mockResolvedValue({
			success: true,
			workflow: structuredClone(generatedWorkflow),
			warnings: [],
			compiler: 'sandbox-tsx',
		});
		vi.mocked(partitionWarnings).mockImplementation((warnings: ValidationWarning[]) => ({
			blocking: [],
			informational: warnings,
		}));
		vi.mocked(analyzeWorkflow).mockResolvedValue([]);
	});

	// The field that caused the misreport: `projectId` was advertised here as "Project
	// ID to create the workflow in", while the adapter resolved the bound project and
	// ignored it. So the agent picked a project, the workflow went somewhere else, and
	// the build reported the project it had asked for. Writes are bound-project only —
	// there must be no knob suggesting otherwise.
	it("offers no projectId — a build writes to the conversation's own project", () => {
		expect(buildWorkflowInputSchema.shape).not.toHaveProperty('projectId');

		// The schema is `.strict()`, so a stale caller that still sends one fails LOUDLY
		// rather than having it quietly dropped — which is the right end of the trade:
		// the old silent drop is exactly what let a build report a project it never
		// wrote to.
		expect(() =>
			buildWorkflowInputSchema.parse({ filePath: 'wf.workflow.ts', projectId: 'other-project-id' }),
		).toThrow(/projectId/);
	});

	it('needs the workspace, since it reads and compiles the source file there', () => {
		const { context } = makeContext({ source: 'workflow source' });

		expect(createBuildWorkflowTool(context).requiresWorkspace).toBe(true);
	});

	it('requires workflow-builder and data-table-manager skill loads in its description', () => {
		const { context } = makeContext({ source: 'workflow source' });
		const tool = createBuildWorkflowTool(context);

		expect(tool.description).toContain('workflow-builder');
		expect(tool.description).toContain('data-table-manager');
		expect(tool.description).toContain('load_skill');
		expect(tool.description).toContain(
			'Use TypeScript SDK .workflow.ts source for new and existing workflows.',
		);
		expect(tool.description).not.toContain('WorkflowJSON .json source for existing workflow edits');
		expect(buildWorkflowInputSchema.shape.filePath.description).toContain(
			'Workspace-relative path to the TypeScript SDK workflow source file',
		);
		expect(buildWorkflowInputSchema.shape.filePath.description).not.toContain('WorkflowJSON');
	});

	describe('target engine', () => {
		type EngineOutput = BuildToolOutput & {
			targetEngine?: { engine: 'v1' | 'v2'; source: string };
		};
		const v2Default = { engineV2Available: true, newWorkflowEngine: 'v2' } as const;
		const v1Default = { engineV2Available: true, newWorkflowEngine: 'v1' } as const;

		const compileWithSettings = (settings?: WorkflowJSON['settings']) =>
			vi.mocked(compileWorkflowSource).mockResolvedValue({
				success: true,
				workflow: { ...structuredClone(generatedWorkflow), ...(settings ? { settings } : {}) },
				warnings: [],
				compiler: 'sandbox-tsx',
			});

		const compiledEngine = () => vi.mocked(compileWorkflowSource).mock.calls[0]?.[4]?.engine;

		it('validates a new workflow against the v2 instance default', async () => {
			const { context, filePath } = makeContext({ overrides: { engineSetup: v2Default } });

			const result = await executeTool<EngineOutput>(createBuildWorkflowTool(context), {
				filePath,
			});

			expect(result.success).toBe(true);
			expect(compiledEngine()).toBe('v2');
			expect(result.targetEngine).toEqual({ engine: 'v2', source: 'instance-default' });
		});

		it('validates a new workflow against the v1 instance default', async () => {
			const { context, filePath } = makeContext({ overrides: { engineSetup: v1Default } });

			const result = await executeTool<EngineOutput>(createBuildWorkflowTool(context), {
				filePath,
			});

			expect(compiledEngine()).toBe('v1');
			expect(result.targetEngine).toEqual({ engine: 'v1', source: 'instance-default' });
		});

		it('keeps the engine of a saved v1 workflow on an instance with v2 as default', async () => {
			const { context, filePath } = makeContext({ overrides: { engineSetup: v2Default } });
			vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue({
				name: 'Target workflow',
				nodes: [],
				connections: {},
				settings: { engineType: 'v1' },
			});

			const result = await executeTool<EngineOutput>(createBuildWorkflowTool(context), {
				filePath,
				workflowId: 'wf-1',
			});

			expect(result.success).toBe(true);
			expect(compiledEngine()).toBe('v1');
			expect(result.targetEngine).toEqual({ engine: 'v1', source: 'saved-workflow' });
		});

		it('keeps the engine of a saved v2 workflow', async () => {
			const { context, filePath } = makeContext({ overrides: { engineSetup: v1Default } });
			vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue({
				name: 'Target workflow',
				nodes: [],
				connections: {},
				settings: { engineType: 'v2' },
			});

			const result = await executeTool<EngineOutput>(createBuildWorkflowTool(context), {
				filePath,
				workflowId: 'wf-1',
			});

			expect(compiledEngine()).toBe('v2');
			expect(result.targetEngine).toEqual({ engine: 'v2', source: 'saved-workflow' });
		});

		it('checks an edit for v2 when the saved workflow cannot be read', async () => {
			const { context, filePath } = makeContext({ overrides: { engineSetup: v1Default } });
			vi.mocked(context.workflowService.getAsWorkflowJSON).mockRejectedValue(
				new Error('read failed'),
			);

			const result = await executeTool<EngineOutput>(createBuildWorkflowTool(context), {
				filePath,
				workflowId: 'wf-1',
			});

			expect(compiledEngine()).toBe('v2');
			expect(result.targetEngine).toEqual({
				engine: 'v2',
				source: 'saved-workflow-unreadable',
			});
		});

		it('names the engine when a new workflow has no name', async () => {
			const { context, filePath } = makeContext({ overrides: { engineSetup: v2Default } });
			vi.mocked(compileWorkflowSource).mockResolvedValue({
				success: true,
				workflow: { ...structuredClone(generatedWorkflow), name: '' },
				warnings: [],
				compiler: 'sandbox-tsx',
			});

			const result = await executeTool<EngineOutput>(createBuildWorkflowTool(context), {
				filePath,
			});

			expect(result.success).toBe(false);
			expect(result.remediation?.reason).toBe('workflow_name_missing');
			expect(result.targetEngine).toEqual({ engine: 'v2', source: 'instance-default' });
		});

		it('names the engine that the code sets', async () => {
			const { context, filePath } = makeContext({ overrides: { engineSetup: v1Default } });
			compileWithSettings({ engineType: 'v2' });

			const result = await executeTool<EngineOutput>(createBuildWorkflowTool(context), {
				filePath,
			});

			expect(result.targetEngine).toEqual({ engine: 'v2', source: 'workflow-settings' });
		});

		it('names the engine when an engine v2 issue fails the build', async () => {
			const { context, filePath } = makeContext({ overrides: { engineSetup: v2Default } });
			const engineIssue: ValidationWarning = {
				code: 'ENGINE_V2_RETRY_ON_FAIL',
				nodeName: 'Webhook',
				message: 'engine v2 does not support Retry On Fail yet. Remove `retryOnFail`.',
			};
			vi.mocked(compileWorkflowSource).mockResolvedValue({
				success: true,
				workflow: structuredClone(generatedWorkflow),
				warnings: [engineIssue],
				compiler: 'sandbox-tsx',
			});
			vi.mocked(partitionWarnings).mockImplementationOnce((warnings: ValidationWarning[]) => ({
				blocking: warnings,
				informational: [],
			}));

			const result = await executeTool<EngineOutput>(createBuildWorkflowTool(context), {
				filePath,
			});

			expect(result.success).toBe(false);
			expect(result.errors?.join('\n')).toContain('[ENGINE_V2_RETRY_ON_FAIL] (Webhook)');
			expect(result.targetEngine).toEqual({ engine: 'v2', source: 'instance-default' });
			expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
		});

		it('does not name the engine without the engine-v2 module', async () => {
			const { context, filePath } = makeContext({});

			const result = await executeTool<EngineOutput>(createBuildWorkflowTool(context), {
				filePath,
			});

			expect(result.success).toBe(true);
			expect(compiledEngine()).toBe('v1');
			expect(result).not.toHaveProperty('targetEngine');
		});

		describe('without the engine-v2 module', () => {
			const noV2 = { engineV2Available: false, newWorkflowEngine: 'v1' } as const;

			it('checks an edit of a saved v2 workflow for v2', async () => {
				// The dispatcher sends a v2 workflow to engine v2 even without the module.
				const { context, filePath } = makeContext({ overrides: { engineSetup: noV2 } });
				vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue({
					name: 'Target workflow',
					nodes: [],
					connections: {},
					settings: { engineType: 'v2' },
				});

				const result = await executeTool<EngineOutput>(createBuildWorkflowTool(context), {
					filePath,
					workflowId: 'wf-1',
				});

				expect(compiledEngine()).toBe('v2');
				expect(result.targetEngine).toEqual({ engine: 'v2', source: 'saved-workflow' });
			});

			it('names the engine when the code sets v2', async () => {
				const { context, filePath } = makeContext({ overrides: { engineSetup: noV2 } });
				compileWithSettings({ engineType: 'v2' });

				const result = await executeTool<EngineOutput>(createBuildWorkflowTool(context), {
					filePath,
				});

				expect(result.targetEngine).toEqual({ engine: 'v2', source: 'workflow-settings' });
			});

			it('checks an edit for v1 when the saved workflow cannot be read', async () => {
				const { context, filePath } = makeContext({ overrides: { engineSetup: noV2 } });
				vi.mocked(context.workflowService.getAsWorkflowJSON).mockRejectedValue(
					new Error('read failed'),
				);

				const result = await executeTool<EngineOutput>(createBuildWorkflowTool(context), {
					filePath,
					workflowId: 'wf-1',
				});

				expect(compiledEngine()).toBe('v1');
				expect(result).not.toHaveProperty('targetEngine');
			});

			it('checks a new workflow for v1 and does not name the engine', async () => {
				const { context, filePath } = makeContext({ overrides: { engineSetup: noV2 } });

				const result = await executeTool<EngineOutput>(createBuildWorkflowTool(context), {
					filePath,
				});

				expect(result.success).toBe(true);
				expect(compiledEngine()).toBe('v1');
				expect(result).not.toHaveProperty('targetEngine');
			});
		});
	});

	describe('publish state', () => {
		it('warns that a save to a published workflow is not live', async () => {
			// No verification runs here. Without this, a trigger-only workflow or a
			// repair that skips workflow_builder_verify_built_workflow has no deterministic signal
			// that the fix is sitting in a draft.
			const { context, filePath } = makeContext({});
			vi.mocked(context.workflowService.updateFromWorkflowJSON).mockResolvedValue({
				id: 'wf-1',
				versionId: 'v-next',
				activeVersionId: 'v-published',
				checksum: 'checksum-update',
			} as never);

			const result = await executeTool<
				BuildToolOutput & {
					publishState?: { live: string; activeVersionId: string; savedVersionId: string };
					publishStateNote?: string;
				}
			>(createBuildWorkflowTool(context), { filePath, workflowId: 'wf-1' });

			expect(result.publishState).toEqual({
				live: 'stale',
				activeVersionId: 'v-published',
				savedVersionId: 'v-next',
			});
			expect(result.publishStateNote).toContain('this save is a draft');
			expect(result.publishStateNote).toContain('Do NOT describe the workflow as fixed');
			// A save happens before verification and setup, so this is the wrong
			// moment to ask about publishing.
			expect(result.publishStateNote).not.toMatch(/ask the user/i);
		});

		it('reports the saved revision and draft state for an unpublished workflow', async () => {
			const { context, filePath } = makeContext({});
			vi.mocked(context.workflowService.createFromWorkflowJSON).mockResolvedValue({
				id: 'wf-1',
				versionId: 'v-new-draft',
				activeVersionId: null,
				checksum: 'checksum-new-draft',
			} as never);

			const tool = createBuildWorkflowTool(context);
			const result = await executeTool<BuildToolOutput & { publishState?: unknown }>(tool, {
				filePath,
				name: 'Fresh workflow',
			});

			expect(result.success).toBe(true);
			expect(result.publishState).toEqual({
				live: 'unpublished',
				activeVersionId: null,
				savedVersionId: 'v-new-draft',
			});
			if (!isZodSchema(tool.outputSchema)) throw new Error('Expected an output schema');
			expect(tool.outputSchema.parse(result)).toMatchObject({ publishState: result.publishState });
		});

		it('does not warn when the published version is the version just saved', async () => {
			const { context, filePath } = makeContext({});
			vi.mocked(context.workflowService.updateFromWorkflowJSON).mockResolvedValue({
				id: 'wf-1',
				versionId: 'v-next',
				activeVersionId: 'v-next',
				checksum: 'checksum-update',
			} as never);

			const result = await executeTool<
				BuildToolOutput & { publishState?: { live: string }; publishStateNote?: string }
			>(createBuildWorkflowTool(context), { filePath, workflowId: 'wf-1' });

			expect(result.publishState?.live).toBe('current');
			expect(result.publishStateNote).toBeUndefined();
		});
	});

	describe('node version changes', () => {
		const kafkaWorkflow = (typeVersion: number, compression: boolean | string): WorkflowJSON => ({
			name: 'Kafka workflow',
			nodes: [
				{
					id: 'kafka-1',
					name: 'Kafka',
					type: KAFKA_TYPE,
					typeVersion,
					position: [0, 0],
					parameters: { topic: 'orders', options: { compression, acks: true } },
				},
			],
			connections: {},
		});

		/** A stored Kafka node at version 1, and a build of the node at the given version. */
		const buildKafka = (
			built: WorkflowJSON,
			nodeVersionChangesEnabled = true,
			nodeVersionChangesShownInChat = true,
		) => {
			const { context, filePath } = makeContext({
				overrides: {
					nodeTypesProvider: kafkaNodeTypes,
					nodeVersionChangesEnabled,
					nodeVersionChangesShownInChat,
				},
			});
			vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue(
				kafkaWorkflow(1, true),
			);
			vi.mocked(compileWorkflowSource).mockResolvedValue({
				success: true,
				workflow: built,
				warnings: [],
				compiler: 'sandbox-tsx',
			});
			const tool = createBuildWorkflowTool(context);
			return {
				context,
				tool,
				run: async () => await executeTool<BuildToolOutput>(tool, { filePath, workflowId: 'wf-1' }),
			};
		};

		it('returns the change list when a node changed version', async () => {
			const { tool, run } = buildKafka(kafkaWorkflow(2, 'gzip'));
			// Credential resolution can write parameters again. The list holds what the model wrote.
			vi.mocked(resolveCredentials).mockImplementationOnce(async (json) => {
				json.nodes[0].parameters = { options: { compression: 'snappy' } };
				return await Promise.resolve({
					mockedNodeNames: [],
					mockedCredentialTypes: [],
					mockedCredentialsByNode: {},
					heldForNewCredentialTypes: [],
					resolvedCredentialsByNode: {},
				});
			});

			const result = await run();

			expect(resolveCredentials).toHaveBeenCalledTimes(1);
			if (!isZodSchema(tool.outputSchema)) throw new Error('Expected an output schema');
			expect(tool.outputSchema.parse(result)).toHaveProperty('nodeVersionChanges', [
				{
					nodeName: 'Kafka',
					fromVersion: 1,
					toVersion: 2,
					outcomes: [
						{
							kind: 'mapped',
							parameter: 'options.compression',
							label: 'Options > Compression',
							oldValue: true,
							newValue: 'gzip',
						},
					],
				},
			]);
			expect(tool.outputSchema.parse(result)).toHaveProperty(
				'nodeVersionChangesNote',
				NODE_VERSION_CHANGES_NOTE,
			);
			// The note names keys and a kind of the list, so it must follow their names.
			for (const name of ['nodeVersionChanges', 'setAside', 'label', 'outcomesOmitted']) {
				expect(NODE_VERSION_CHANGES_NOTE).toContain(`\`${name}\``);
			}
		});

		it('returns the list without the reply note when the chat does not show the list', async () => {
			const result = await buildKafka(kafkaWorkflow(2, 'gzip'), true, false).run();

			expect(result).toHaveProperty('nodeVersionChanges', [
				expect.objectContaining({ nodeName: 'Kafka', toVersion: 2 }),
			]);
			expect(result).not.toHaveProperty('nodeVersionChangesNote');
		});

		it('returns no change list when the gate of the list is closed', async () => {
			const result = await buildKafka(kafkaWorkflow(2, 'gzip'), false).run();

			expect(result.success).toBe(true);
			expect(result).not.toHaveProperty('nodeVersionChanges');
			expect(result).not.toHaveProperty('nodeVersionChangesNote');
		});

		it('returns no change list when no node changed version', async () => {
			const result = await buildKafka(kafkaWorkflow(1, true)).run();

			expect(result.success).toBe(true);
			expect(result).not.toHaveProperty('nodeVersionChanges');
			expect(result).not.toHaveProperty('nodeVersionChangesNote');
		});

		it('returns no change list when the save fails', async () => {
			const { context, run } = buildKafka(kafkaWorkflow(2, 'gzip'));
			vi.mocked(context.workflowService.updateFromWorkflowJSON).mockRejectedValue(
				new Error('save failed'),
			);

			const result = await run();

			expect(result.success).toBe(false);
			expect(result).not.toHaveProperty('nodeVersionChanges');
			expect(result).not.toHaveProperty('nodeVersionChangesNote');
		});
	});

	describe('folder placement', () => {
		type SafeParseResult = { success: true; data: unknown } | { success: false; error: unknown };
		const getInputSchema = (tool: unknown) =>
			(tool as { inputSchema: { safeParse: (input: unknown) => SafeParseResult } }).inputSchema;

		it('does not advertise folderPath while folder exploration is off', () => {
			const { context, filePath } = makeContext({});
			const schema = getInputSchema(createBuildWorkflowTool(context));

			const parsed = schema.safeParse({ filePath, folderPath: 'Clients/Acme' });

			// Either rejected or stripped — with the flag off the agent must not be able to pass it.
			expect(parsed.success && 'folderPath' in (parsed.data as object)).toBe(false);
		});

		it('advertises the folder output only while folder exploration is on', () => {
			const outputShape = (tool: unknown) =>
				(tool as { outputSchema: { shape: Record<string, unknown> } }).outputSchema.shape;

			expect(outputShape(createBuildWorkflowTool(makeContext({}).context))).not.toHaveProperty(
				'folder',
			);
			expect(
				outputShape(
					createBuildWorkflowTool(
						makeContext({ overrides: { folderExplorationEnabled: true } }).context,
					),
				),
			).toHaveProperty('folder');
		});

		it('advertises folderPath while folder exploration is on', () => {
			const { context, filePath } = makeContext({
				overrides: { folderExplorationEnabled: true },
			});
			const schema = getInputSchema(createBuildWorkflowTool(context));

			const parsed = schema.safeParse({ filePath, folderPath: 'Clients/Acme' });

			expect(parsed.success).toBe(true);
			expect(parsed.success && (parsed.data as { folderPath?: string }).folderPath).toBe(
				'Clients/Acme',
			);
		});

		it('creates a new workflow inside the named folder and reports where it landed', async () => {
			const { context, filePath } = makeContext({ overrides: { folderExplorationEnabled: true } });
			const folder = { id: 'acme', name: 'Acme', path: 'Clients/Acme' };
			vi.mocked(context.workflowService.createFromWorkflowJSON).mockResolvedValue({
				id: 'wf-1',
				versionId: 'v-1',
				checksum: 'checksum-create',
				folder,
			} as never);

			const result = await executeTool<BuildToolOutput & { folder?: unknown }>(
				createBuildWorkflowTool(context),
				{ filePath, name: 'Placed workflow', folderPath: 'Clients/Acme' },
			);

			expect(context.workflowService.createFromWorkflowJSON).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'Placed workflow' }),
				{ markAsAiTemporary: true, folderPath: 'Clients/Acme' },
			);
			expect(result).toMatchObject({ success: true, workflowId: 'wf-1', folder });
		});

		it('reports a saved workflow as changed', async () => {
			const onArtifactChanged = vi.fn().mockResolvedValue(undefined);
			const { context, filePath } = makeContext({ overrides: { onArtifactChanged } });
			vi.mocked(context.workflowService.createFromWorkflowJSON).mockResolvedValue({
				id: 'wf-1',
				versionId: 'v-1',
				checksum: 'checksum',
			} as never);

			await executeTool(createBuildWorkflowTool(context), { filePath, name: 'Reported workflow' });

			expect(onArtifactChanged).toHaveBeenCalledWith({
				type: 'workflow',
				id: 'wf-1',
				name: 'Reported workflow',
				change: 'created',
			});
		});

		it('reports nothing when the save fails', async () => {
			const onArtifactChanged = vi.fn().mockResolvedValue(undefined);
			const { context, filePath } = makeContext({ overrides: { onArtifactChanged } });
			vi.mocked(context.workflowService.createFromWorkflowJSON).mockRejectedValue(
				new Error('Save failed'),
			);

			await executeTool(createBuildWorkflowTool(context), {
				filePath,
				name: 'Reported workflow',
			}).catch(() => {});

			expect(onArtifactChanged).not.toHaveBeenCalled();
		});

		it('fails the build before saving when the folder does not resolve', async () => {
			const { context, filePath } = makeContext({ overrides: { folderExplorationEnabled: true } });
			vi.mocked(context.workflowService.createFromWorkflowJSON).mockRejectedValue(
				new FolderResolutionError({
					requested: 'Globex',
					reason: 'not-found',
					candidates: ['Clients', 'Clients/Acme'],
				}),
			);

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				name: 'Placed workflow',
				folderPath: 'Globex',
			});

			expect(result.success).toBe(false);
			expect(result.workflowId).toBeUndefined();
			const errors = result.errors?.join(' ') ?? '';
			expect(errors).toContain('Globex');
			expect(errors).toContain('Clients/Acme');
			expect(errors).toMatch(/not (been )?(created|saved)/i);
		});

		it('rejects folderPath when updating an existing workflow', async () => {
			const { context, filePath } = makeContext({ overrides: { folderExplorationEnabled: true } });

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				workflowId: 'wf-existing',
				folderPath: 'Clients/Acme',
			});

			expect(result.success).toBe(false);
			expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
			expect(result.errors?.join(' ')).toContain('move_workflow_to_folder');
		});

		it.each(['', ' ', '/'])(
			'creates at the project root when folderPath is %j',
			async (folderPath) => {
				const { context, filePath } = makeContext({
					overrides: { folderExplorationEnabled: true },
				});

				const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
					filePath,
					name: 'Root workflow',
					folderPath,
				});

				expect(result.success).toBe(true);
				expect(context.workflowService.createFromWorkflowJSON).toHaveBeenCalledWith(
					expect.objectContaining({ name: 'Root workflow' }),
					{ markAsAiTemporary: true },
				);
			},
		);

		it('updates an existing workflow when folderPath is blank', async () => {
			const { context, filePath } = makeContext({ overrides: { folderExplorationEnabled: true } });

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				workflowId: 'wf-1',
				folderPath: '',
			});

			expect(result.success).toBe(true);
			expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenCalled();
		});
	});

	describe('blank optional fields', () => {
		it.each(['', '  \n'])(
			'builds the existing file content when sourceCode is %j',
			async (sourceCode) => {
				const source = 'workflow source from workspace';
				const { context, files, filePath } = makeContext({ source });

				const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
					filePath,
					sourceCode,
					workflowId: 'wf-1',
				});

				expect(result).toMatchObject({ success: true, sourceHash: hashWorkflowSource(source) });
				expect(files.get(filePath)).toBe(source);
				expect(context.workspace?.filesystem?.writeFile).not.toHaveBeenCalled();
				expect(compileWorkflowSource).toHaveBeenCalledWith(context, filePath, source, undefined, {
					engine: 'v1',
				});
			},
		);

		it('writes non-blank sourceCode to the file before building', async () => {
			const { context, files, filePath } = makeContext({ source: 'old source' });

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				sourceCode: 'new source',
				workflowId: 'wf-1',
			});

			expect(result).toMatchObject({
				success: true,
				sourceHash: hashWorkflowSource('new source'),
			});
			expect(files.get(filePath)).toBe('new source');
		});

		it('uses the file path as the work item when workItemId is blank', async () => {
			const { context, filePath } = makeContext({});

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				workItemId: '',
				name: 'Blank work item',
			});

			expect(result).toMatchObject({ success: true, workItemId: filePath });
		});
	});

	it('builds a new workflow from a workspace source file', async () => {
		const source = 'workflow source from workspace';
		const { context, filePath } = makeContext({ source });

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			name: 'Daily Weather to Slack',
		});

		expect(result).toMatchObject({
			success: true,
			filePath,
			sourceHash: hashWorkflowSource(source),
			workflowId: 'wf-1',
			workflowName: 'Daily Weather to Slack',
			workItemId: filePath,
			postBuildFlow: {
				required: true,
				skillId: 'post-build-flow',
				reason: 'direct-build-succeeded',
			},
		});
		expect(result.postBuildFlow?.guidance).toContain(
			'Load the post-build-flow skill with load_skill now and follow it',
		);
		expect(result.postBuildFlow?.instructions).toBe(
			'Load the post-build-flow skill with load_skill.',
		);
		expect(result.postBuildFlow?.guidance).toContain(
			'then mocked/no-mock live-test when latest verification used mocks or simulations',
		);
		expect(result.postBuildFlow?.guidance).toContain(
			'never offer publishing as an alternative to the live test',
		);
		expect(result.postBuildFlow?.guidance).toContain(
			'A user-run execution counts only after `list_executions`',
		);
		expect(result.postBuildFlow?.guidance).toContain(
			'Do not replace the error-workflow opt-in with a generic add-anything',
		);
		expect(compileWorkflowSource).toHaveBeenCalledWith(context, filePath, source, undefined, {
			engine: 'v1',
		});
		expect(context.workflowService.createFromWorkflowJSON).toHaveBeenCalledWith(
			expect.objectContaining({ name: 'Daily Weather to Slack' }),
			{ markAsAiTemporary: true },
		);
		expect(context.workflowService.clearAiTemporary).toHaveBeenCalledWith('wf-1');
		await expect(getWorkflowSourceFileBinding(context, filePath)).resolves.toMatchObject({
			filePath,
			workflowId: 'wf-1',
			workflowVersionId: 'v-1',
			sourceHash: hashWorkflowSource(source),
		});
	});

	it.each([
		['reusable', 'post-build-flow'],
		['one-off', 'one-off-operations'],
	] as const)(
		'tells the agent to load the %s follow-up skill',
		async (executionIntent, skillId) => {
			const { context, filePath } = makeContext({ source: 'workflow source' });
			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				name: 'Request tracker',
				executionIntent,
			});
			expect(result.success).toBe(true);
			expect(result.postBuildFlow?.instructions).toBe(`Load the ${skillId} skill with load_skill.`);
			expect(result.postBuildFlow?.guidance).toContain(
				`Load the ${skillId} skill with load_skill now and follow it`,
			);
		},
	);

	it('hands one-off builds to the one-off-operations skill', async () => {
		const source = 'workflow source from workspace';
		const { context, filePath } = makeContext({ source });

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			name: 'One-off attendee export',
			executionIntent: 'one-off',
		});

		expect(result).toMatchObject({
			success: true,
			// One-off intent rides on executionIntent, NOT on a new readiness
			// status — the readiness union is persisted and old readers hard-fail
			// on unknown variants (rollback safety).
			verificationReadiness: { status: 'ready' },
			executionIntent: 'one-off',
			postBuildFlow: {
				required: true,
				skillId: 'one-off-operations',
				reason: 'direct-one-off-build-succeeded',
				instructions: 'Load the one-off-operations skill with load_skill.',
			},
		});
		expect(result.postBuildFlow?.guidance).toContain('Simulated verification is NOT required');
		expect(result.postBuildFlow?.guidance).toContain(
			'Load the one-off-operations skill with load_skill now and follow it',
		);
	});

	it('drops invalid node groups before saving and reports the drop', async () => {
		const source = 'workflow source from workspace';
		const { context, filePath, trackTelemetry } = makeContext({ source });
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: {
				name: 'Grouped workflow',
				nodes: [
					{
						id: 'node-1',
						name: 'Set',
						type: 'n8n-nodes-base.set',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
				nodeGroups: [
					{
						id: 'group-1',
						name: 'Broken group',
						nodeIds: ['missing-node', 'another-missing-node'],
					},
				],
			},
			warnings: [],
			compiler: 'sandbox-tsx',
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});

		expect(result.success).toBe(true);
		expect(result.warnings).toHaveLength(1);
		expect(result.warnings?.join('\n')).toContain('[NODE_GROUP_DROPPED]');
		expect(result.warnings?.join('\n')).toContain('Broken group');
		expect(result.warnings?.join('\n')).toContain('missing-node');
		expect(result.warnings?.join('\n')).toContain('another-missing-node');

		const savedWorkflow = vi.mocked(context.workflowService.createFromWorkflowJSON).mock
			.calls[0]?.[0];
		expect(savedWorkflow?.nodeGroups).toEqual([]);
		expect(trackTelemetry).toHaveBeenCalledWith(
			'instance_ai_workflow_source_build',
			expect.objectContaining({
				dropped_group_count: 1,
				warning_count: 1,
			}),
		);
	});

	it('places added nodes without the invalid node groups it drops', async () => {
		const start = {
			id: 'start',
			name: 'Start',
			type: 'n8n-nodes-base.manualTrigger',
			typeVersion: 1,
			position: [0, 0] as [number, number],
			parameters: {},
		};
		const notify = {
			id: 'notify',
			name: 'Notify',
			type: 'n8n-nodes-base.noOp',
			typeVersion: 1,
			position: [400, -160] as [number, number],
			parameters: {},
		};
		const existingWorkflow = { name: 'Grouped workflow', nodes: [start, notify], connections: {} };
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: {
				name: 'Grouped workflow',
				nodes: [
					start,
					notify,
					{
						id: 'set',
						name: 'Set',
						type: 'n8n-nodes-base.set',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: { Start: { main: [[{ node: 'Set', type: 'main', index: 0 }]] } },
				// The chip of this group would land on Notify and push Set down.
				nodeGroups: [{ id: 'group-1', name: 'Broken group', nodeIds: ['set', 'missing-node'] }],
			},
			warnings: [],
			compiler: 'sandbox-tsx',
		});
		const { context, filePath } = makeContext({
			source: 'workflow source',
			overrides: {
				workflowService: {
					updateFromWorkflowJSON: vi.fn(
						async (workflowId: string) =>
							await Promise.resolve({ id: workflowId, versionId: 'v-next' }),
					),
					get: vi.fn(
						async (workflowId: string) =>
							await Promise.resolve({
								id: workflowId,
								versionId: 'v-current',
								checksum: 'checksum-current',
							}),
					),
					getAsWorkflowJSON: vi.fn(async () => await Promise.resolve(existingWorkflow)),
					clearAiTemporary: vi.fn(async () => await Promise.resolve()),
				} as unknown as InstanceAiContext['workflowService'],
			},
		});

		await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-existing',
		});

		const savedWorkflow = vi.mocked(context.workflowService.updateFromWorkflowJSON).mock
			.calls[0]?.[1];
		expect(savedWorkflow?.nodeGroups).toEqual([]);
		expect(savedWorkflow?.nodes.find((node) => node.name === 'Set')?.position).toEqual([224, 0]);
	});

	describe('grouping decision check', () => {
		const wideWorkflow = (nodeGroups?: Array<{ id: string; name: string; nodeIds: string[] }>) => ({
			name: 'Wide workflow',
			nodes: Array.from({ length: 8 }, (_, i) => ({
				id: `node-${i}`,
				name: `Step ${i}`,
				type: 'n8n-nodes-base.set',
				typeVersion: 1,
				position: [0, 0] as [number, number],
				parameters: {},
			})),
			connections: {},
			...(nodeGroups ? { nodeGroups } : {}),
		});
		const compileTo = (workflow: ReturnType<typeof wideWorkflow>) =>
			vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
				success: true,
				workflow,
				warnings: [],
				compiler: 'sandbox-tsx',
			});

		it('refuses a new canvas over the ceiling that declares no group', async () => {
			const { context, filePath, trackTelemetry } = makeContext({ source: 'src' });
			compileTo(wideWorkflow());

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
			});

			expect(result.success).toBe(false);
			expect(result.errors?.join('\n')).toContain('[GROUPING_DECISION_MISSING]');
			expect(result.errors?.join('\n')).toContain('Step 0, Step 1');
			expect(result.remediation?.reason).toBe('workflow_grouping_decision_missing');
			expect(appendWorkflowSourceDiagnostics).not.toHaveBeenCalled();
			expect(result.grouping).toMatchObject({ groupCount: 0, decision: 'missing' });
			expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
			expect(trackTelemetry).toHaveBeenCalledWith(
				'instance_ai_workflow_source_build',
				expect.objectContaining({
					result: 'failure',
					stage: 'grouping',
					top_level_item_count: 8,
					group_count: 0,
				}),
			);
		});

		it('saves the same canvas when the agent opts out with a reason, and records it', async () => {
			const { context, filePath } = makeContext({ source: 'src' });
			compileTo(wideWorkflow());

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				groupingDecision: 'not_warranted',
				groupingReason: 'every step fans out to its own branch',
			});

			expect(result.success).toBe(true);
			expect(result.grouping).toMatchObject({
				topLevelItemCount: 8,
				groupCount: 0,
				decision: 'not_warranted',
				reason: 'every step fans out to its own branch',
			});
			expect(result.warnings?.join('\n')).toContain(
				'(accepted: every step fans out to its own branch)',
			);
		});

		it('rejects the opt-out without a reason before compiling', async () => {
			const { context, filePath } = makeContext({ source: 'src' });

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				groupingDecision: 'not_warranted',
			});

			expect(result.success).toBe(false);
			expect(result.remediation?.reason).toBe('grouping_reason_missing');
			expect(compileWorkflowSource).not.toHaveBeenCalled();
		});

		it('saves a canvas over the ceiling when a valid group survived', async () => {
			const { context, filePath } = makeContext({ source: 'src' });
			compileTo(
				wideWorkflow([{ id: 'g1', name: 'Stage', nodeIds: ['node-0', 'node-1', 'node-2'] }]),
			);

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
			});

			expect(result.success).toBe(true);
			expect(result.grouping).toMatchObject({
				topLevelItemCount: 6,
				groupCount: 1,
				decision: 'grouped',
			});
			expect(result.warnings).toBeUndefined();
		});

		it('refuses when every declared group was dropped, even with the opt-out', async () => {
			const { context, filePath } = makeContext({ source: 'src' });
			compileTo(wideWorkflow([{ id: 'g1', name: 'Stage', nodeIds: ['missing-a', 'missing-b'] }]));

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				groupingDecision: 'not_warranted',
				groupingReason: 'does not matter here',
			});

			expect(result.success).toBe(false);
			expect(result.errors?.join('\n')).toContain('[GROUP_DROPPED_OVER_CEILING]');
			expect(result.errors?.join('\n')).toContain('Stage');
			// The error carries the drop reason; the matching warning is not repeated.
			expect(result.warnings?.join('\n') ?? '').not.toContain('[NODE_GROUP_DROPPED]');
			expect(result.remediation?.reason).toBe('workflow_group_dropped_over_ceiling');
			expect(appendWorkflowSourceDiagnostics).not.toHaveBeenCalled();
			expect(result.grouping).toMatchObject({ groupCount: 0, decision: 'grouped' });
			expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
		});

		it('refuses when one declared group was dropped and the canvas is still over the ceiling', async () => {
			const { context, filePath } = makeContext({ source: 'src' });
			const wide = wideWorkflow([
				{ id: 'g1', name: 'Kept', nodeIds: ['node-0', 'node-1'] },
				{ id: 'g2', name: 'Broken', nodeIds: ['missing-a', 'missing-b'] },
			]);
			// 10 nodes: 2 in the kept group + 8 loose = 9 boxes, still over the ceiling.
			wide.nodes.push(
				...[8, 9].map((i) => ({
					id: `node-${i}`,
					name: `Step ${i}`,
					type: 'n8n-nodes-base.set',
					typeVersion: 1,
					position: [0, 0] as [number, number],
					parameters: {},
				})),
			);
			compileTo(wide);

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
			});

			expect(result.success).toBe(false);
			expect(result.errors?.join('\n')).toContain('[GROUP_DROPPED_OVER_CEILING]');
			expect(result.errors?.join('\n')).toContain('Broken');
			expect(result.remediation?.reason).toBe('workflow_group_dropped_over_ceiling');
			expect(result.grouping).toMatchObject({
				topLevelItemCount: 9,
				groupCount: 1,
				droppedGroupCount: 1,
				decision: 'grouped',
			});
			expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
		});

		it('leaves a canvas at the ceiling alone', async () => {
			const { context, filePath } = makeContext({ source: 'src' });
			const atCeiling = wideWorkflow();
			atCeiling.nodes = atCeiling.nodes.slice(0, 7);
			compileTo(atCeiling);

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
			});

			expect(result.success).toBe(true);
			expect(result.grouping).toMatchObject({ topLevelItemCount: 7, decision: 'under_ceiling' });
			expect(result.warnings).toBeUndefined();
		});

		describe('on an existing workflow', () => {
			const snapshotWith = (count: number) => ({
				name: 'Target workflow',
				nodes: Array.from({ length: count }, (_, i) => ({
					id: `old-${i}`,
					name: `Old ${i}`,
					type: 'n8n-nodes-base.set',
					typeVersion: 1,
					position: [0, 0] as [number, number],
					parameters: {},
				})),
				connections: {},
			});

			it("saves the user's workflow that was already over the ceiling, with a warning only", async () => {
				const { context, filePath } = makeContext({ source: 'src' });
				vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValueOnce(
					snapshotWith(9) as never,
				);
				compileTo(wideWorkflow());

				const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
					filePath,
					workflowId: 'wf-user',
				});

				expect(result.success).toBe(true);
				expect(result.warnings?.join('\n')).toContain('[TOP_LEVEL_ITEMS_OVER_CEILING]');
				expect(result.warnings?.join('\n')).not.toContain('GROUPING_DECISION_MISSING');
				expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenCalledTimes(1);
			});

			it("refuses a dropped group even on the user's workflow that was already over the ceiling", async () => {
				const { context, filePath } = makeContext({ source: 'src' });
				vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValueOnce(
					snapshotWith(9) as never,
				);
				compileTo(
					wideWorkflow([{ id: 'g1', name: 'Broken', nodeIds: ['missing-a', 'missing-b'] }]),
				);

				const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
					filePath,
					workflowId: 'wf-user',
				});

				expect(result.success).toBe(false);
				expect(result.errors?.join('\n')).toContain('[GROUP_DROPPED_OVER_CEILING]');
				expect(result.errors?.join('\n')).toContain('Broken');
				expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
			});

			it('refuses when the edit pushes a workflow that was under the ceiling over it with no groups', async () => {
				const { context, filePath } = makeContext({ source: 'src' });
				vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValueOnce(
					snapshotWith(6) as never,
				);
				compileTo(wideWorkflow());

				const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
					filePath,
					workflowId: 'wf-user',
				});

				expect(result.success).toBe(false);
				expect(result.errors?.join('\n')).toContain('[GROUPING_DECISION_MISSING]');
				expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
			});

			it('refuses on a workflow this run created, even when it was already over the ceiling', async () => {
				const { context, filePath } = makeContext({
					source: 'src',
					overrides: { aiCreatedWorkflowIds: new Set(['wf-created']) },
				});
				vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValueOnce(
					snapshotWith(9) as never,
				);
				compileTo(wideWorkflow());

				const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
					filePath,
					workflowId: 'wf-created',
				});

				expect(result.success).toBe(false);
				expect(result.errors?.join('\n')).toContain('[GROUPING_DECISION_MISSING]');
				expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
			});
		});
	});

	it('falls back to the post-build-flow handoff for a triggerless one-off build', async () => {
		const source = 'workflow source from workspace';
		const { context, filePath } = makeContext({ source });
		vi.mocked(compileWorkflowSource).mockResolvedValue({
			success: true,
			workflow: {
				...structuredClone(generatedWorkflow),
				nodes: [
					{
						id: 'set-1',
						name: 'Set',
						type: 'n8n-nodes-base.set',
						typeVersion: 3,
						position: [0, 0] as [number, number],
						parameters: {},
					},
				],
			},
			warnings: [],
			compiler: 'sandbox-tsx',
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			name: 'One-off without a trigger',
			executionIntent: 'one-off',
		});

		// The one-off instructions' completion criterion is a live run, which a
		// triggerless workflow cannot start — hand off to the standard flow.
		expect(result.verificationReadiness).toMatchObject({ status: 'not_verifiable' });
		expect(result.postBuildFlow).toMatchObject({
			skillId: 'post-build-flow',
			reason: 'direct-build-succeeded',
		});
	});

	it('keeps one-off intent sticky when a repair rebuild omits executionIntent', async () => {
		const source = 'workflow source from workspace';
		const priorOutcome = { executionIntent: 'one-off' };
		const workflowTaskService = {
			getBuildOutcome: vi.fn(async () => await Promise.resolve(priorOutcome)),
			reportBuildOutcome: vi.fn(async () => await Promise.resolve()),
		} as unknown as NonNullable<InstanceAiContext['workflowBuildContext']>['workflowTaskService'];
		const { context, filePath } = makeContext({
			source,
			overrides: {
				workflowBuildContext: {
					threadId: 'thread-1',
					runId: 'run-1',
					taskId: 'task-1',
					workflowTaskService,
				} as InstanceAiContext['workflowBuildContext'],
			},
		});

		// Repair rebuild: no executionIntent on the input.
		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			name: 'One-off attendee export',
		});

		// The stored intent survives the rebuild — the outcome must not silently
		// flip back to the verify-first flow mid-repair.
		expect(result.executionIntent).toBe('one-off');
		expect(result.postBuildFlow).toMatchObject({
			skillId: 'one-off-operations',
			reason: 'direct-one-off-build-succeeded',
		});
	});

	it('keeps reusable builds on the post-build-flow handoff', async () => {
		const source = 'workflow source from workspace';
		const { context, filePath } = makeContext({ source });

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			name: 'Daily Weather to Slack',
			executionIntent: 'reusable',
		});

		expect(result).toMatchObject({
			success: true,
			verificationReadiness: { status: 'ready' },
			postBuildFlow: {
				required: true,
				skillId: 'post-build-flow',
				reason: 'direct-build-succeeded',
			},
		});
	});

	it('emits a compiled-workflow trace child run carrying the compiled JSON when tracing is present', async () => {
		const source = 'workflow source from workspace';
		const actorRun = { id: 'actor-run-1' };
		const startChildRun = vi.fn<
			(parent: unknown, init: Record<string, unknown>) => Promise<{ id: string }>
		>(async () => await Promise.resolve({ id: 'compiled-run-1' }));
		const finishRun = vi.fn<(run: { id: string }, opts: Record<string, unknown>) => Promise<void>>(
			async () => await Promise.resolve(),
		);
		const tracing = {
			actorRun,
			startChildRun,
			finishRun,
		} as unknown as InstanceAiContext['tracing'];
		const { context, filePath } = makeContext({ source, overrides: { tracing } });

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			name: 'Daily Weather to Slack',
		});

		expect(result.success).toBe(true);
		// Attaches to the active actor run as a trace-only child named 'compiled-workflow'.
		expect(startChildRun).toHaveBeenCalledTimes(1);
		const [parentRun, init] = startChildRun.mock.calls[0];
		expect(parentRun).toBe(actorRun);
		expect(init).toMatchObject({
			name: 'compiled-workflow',
			// Bookkeeping span, not an agent tool call.
			runType: 'chain',
			metadata: { workflow_id: 'wf-1', source_hash: hashWorkflowSource(source) },
		});
		// The compiled workflow JSON lands in the child run's outputs...
		expect(finishRun).toHaveBeenCalledTimes(1);
		const [finishedRun, finishOpts] = finishRun.mock.calls[0];
		expect(finishedRun).toMatchObject({ id: 'compiled-run-1' });
		expect(finishOpts).toMatchObject({
			// Raw: skips structural sanitization; export scrubbing still applies.
			rawOutputs: true,
			outputs: {
				workflowId: 'wf-1',
				sourceHash: hashWorkflowSource(source),
				workflow: { nodes: [{ type: 'n8n-nodes-base.webhook' }] },
			},
		});
		// ...and never leaks into the agent-facing tool output.
		expect(result).not.toHaveProperty('workflow');
	});

	it('emits only a truncated marker when the compiled JSON exceeds the size gate', async () => {
		const source = 'workflow source from workspace';
		const huge = structuredClone(generatedWorkflow);
		(huge.nodes[0] as { parameters: Record<string, unknown> }).parameters = {
			blob: 'x'.repeat(1_100_000),
		};
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: huge,
			warnings: [],
			compiler: 'sandbox-tsx',
		});
		const startChildRun = vi.fn<
			(parent: unknown, init: Record<string, unknown>) => Promise<{ id: string }>
		>(async () => await Promise.resolve({ id: 'compiled-run-1' }));
		const finishRun = vi.fn<(run: { id: string }, opts: Record<string, unknown>) => Promise<void>>(
			async () => await Promise.resolve(),
		);
		const tracing = {
			actorRun: { id: 'actor-run-1' },
			startChildRun,
			finishRun,
		} as unknown as InstanceAiContext['tracing'];
		const { context, filePath } = makeContext({ source, overrides: { tracing } });

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			name: 'Daily Weather to Slack',
		});

		expect(result.success).toBe(true);
		expect(finishRun).toHaveBeenCalledTimes(1);
		const [, finishOpts] = finishRun.mock.calls[0];
		// Marker only, and small ⇒ not raw; the consumer falls back to source replay.
		expect(finishOpts).toMatchObject({
			outputs: { workflowId: 'wf-1', sourceHash: hashWorkflowSource(source), truncated: true },
		});
		expect((finishOpts as { outputs: Record<string, unknown> }).outputs).not.toHaveProperty(
			'workflow',
		);
		expect((finishOpts as { rawOutputs?: boolean }).rawOutputs).toBeUndefined();
	});

	it('reports the emission as skipped when tracing is absent', async () => {
		const { context, filePath } = makeContext({ source: 'workflow source from workspace' });

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			name: 'Daily Weather to Slack',
		});

		expect(result.success).toBe(true);
		// No ambient trace in unit env and no handle ⇒ the emission is a no-op
		// and says so — it must not claim success into a void.
		expect(emitTraceOnlyChildRun).toHaveBeenCalledTimes(1);
		expect(vi.mocked(emitTraceOnlyChildRun).mock.calls[0][0]).toBeUndefined();
		await expect(vi.mocked(emitTraceOnlyChildRun).mock.results[0].value).resolves.toBe('skipped');
	});

	it('reports the emission as skipped when the handle is stale (runtime shut down)', async () => {
		const startChildRun = vi.fn();
		const tracing = {
			actorRun: { id: 'actor-run-1' },
			isLive: () => false,
			startChildRun,
			finishRun: vi.fn(),
		} as unknown as InstanceAiContext['tracing'];
		const { context, filePath } = makeContext({
			source: 'workflow source from workspace',
			overrides: { tracing },
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			name: 'Daily Weather to Slack',
		});

		expect(result.success).toBe(true);
		// A dead runtime's runs are spanless and export nothing — no attempt, no
		// 'handle' claim.
		expect(startChildRun).not.toHaveBeenCalled();
		await expect(vi.mocked(emitTraceOnlyChildRun).mock.results[0].value).resolves.toBe('skipped');
	});

	it('keeps pending workflow setup ready for verification', async () => {
		vi.mocked(analyzeWorkflow).mockResolvedValueOnce([
			{
				node: {
					id: 'slack-1',
					name: 'Send No-Rain Message',
					type: 'n8n-nodes-base.slack',
					typeVersion: 2.3,
					parameters: {
						channelId: { __rl: true, mode: 'id', value: '' },
					},
					position: [0, 0],
				},
				parameterIssues: {
					channelId: ['Not a valid Slack Channel ID or name'],
				},
				isTrigger: false,
				needsAction: true,
			} as SetupRequest,
		]);
		const { context, filePath } = makeContext({ source: 'workflow source from workspace' });

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			name: 'Daily Weather to Slack',
		});

		expect(result).toMatchObject({
			success: true,
			workflowId: 'wf-1',
			verificationReadiness: {
				status: 'ready',
			},
			setupRequirement: {
				status: 'required',
				reason: 'workflow-needs-setup',
			},
		});
	});

	describe('setup panel announcements', () => {
		const openSlackRequest = {
			node: {
				id: 'slack-1',
				name: 'Post alert',
				type: 'n8n-nodes-base.slack',
				typeVersion: 2.3,
				parameters: {},
				position: [0, 0],
			},
			credentialType: 'slackApi',
			isTrigger: false,
			needsAction: true,
			credentialNeedsAction: true,
		} as SetupRequest;
		const boundGmailRequest = {
			node: {
				id: 'gmail-1',
				name: 'Send digest',
				type: 'n8n-nodes-base.gmail',
				typeVersion: 2.1,
				parameters: {},
				position: [0, 0],
				credentials: { gmailOAuth2: { id: 'cred-1', name: 'Work Gmail' } },
			},
			credentialType: 'gmailOAuth2',
			isTrigger: false,
			needsAction: false,
			credentialNeedsAction: false,
		} as SetupRequest;

		it('announces the checklist on save, including bound slots, while routing only on open ones', async () => {
			vi.mocked(analyzeWorkflow).mockResolvedValueOnce([openSlackRequest, boundGmailRequest]);
			const emitter = {
				emit: vi.fn(() => true),
				announce: vi.fn().mockResolvedValue(undefined),
				merge: vi.fn(() => true),
				lastWorkflowId: vi.fn(),
				workflowIds: vi.fn(() => []),
			};
			const { context, filePath } = makeContext({
				source: 'workflow source from workspace',
				overrides: { setupItemsEmitter: emitter },
			});

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				name: 'Daily Weather to Slack',
			});

			expect(vi.mocked(analyzeWorkflow)).toHaveBeenCalledWith(
				context,
				'wf-1',
				undefined,
				expect.objectContaining({ includeSettled: true }),
			);
			expect(emitter.emit).toHaveBeenCalledWith('wf-1', [
				{
					id: 'wf-1:credential:slackApi',
					kind: 'credential',
					credentialType: 'slackApi',
					nodeBindings: [{ nodeName: 'Post alert' }],
				},
				{
					id: 'wf-1:credential:gmailOAuth2',
					kind: 'credential',
					credentialType: 'gmailOAuth2',
					nodeBindings: [{ nodeName: 'Send digest' }],
				},
			]);
			expect(result).toMatchObject({
				success: true,
				setupRequirement: { status: 'required', reason: 'workflow-needs-setup' },
			});
		});

		it('reports no setup requirement from a snapshot made only of bound slots', async () => {
			vi.mocked(analyzeWorkflow).mockResolvedValueOnce([boundGmailRequest]);
			const emitter = {
				emit: vi.fn(() => true),
				announce: vi.fn().mockResolvedValue(undefined),
				merge: vi.fn(() => true),
				lastWorkflowId: vi.fn(),
				workflowIds: vi.fn(() => []),
			};
			const { context, filePath } = makeContext({
				source: 'workflow source from workspace',
				overrides: { setupItemsEmitter: emitter },
			});

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				name: 'Daily Weather to Slack',
			});

			expect(emitter.emit).toHaveBeenCalledWith('wf-1', [
				expect.objectContaining({ id: 'wf-1:credential:gmailOAuth2' }),
			]);
			expect(result).toMatchObject({
				success: true,
				setupRequirement: { status: 'not_required' },
			});
		});

		it('neither requests settled slots nor emits when the setup panel is off', async () => {
			vi.mocked(analyzeWorkflow).mockResolvedValueOnce([openSlackRequest]);
			const { context, filePath } = makeContext({ source: 'workflow source from workspace' });

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				name: 'Daily Weather to Slack',
			});

			expect(vi.mocked(analyzeWorkflow)).toHaveBeenCalledWith(
				context,
				'wf-1',
				undefined,
				expect.not.objectContaining({ includeSettled: true }),
			);
			expect(result).toMatchObject({
				success: true,
				setupRequirement: { status: 'required' },
			});
		});

		it('keeps the build successful when the announcement throws', async () => {
			vi.mocked(analyzeWorkflow).mockResolvedValueOnce([openSlackRequest]);
			const emitter = {
				emit: vi.fn(() => {
					throw new Error('bus down');
				}),
				announce: vi.fn().mockResolvedValue(undefined),
				merge: vi.fn(() => true),
				lastWorkflowId: vi.fn(),
				workflowIds: vi.fn(() => []),
			};
			const { context, filePath } = makeContext({
				source: 'workflow source from workspace',
				overrides: { setupItemsEmitter: emitter },
			});

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				name: 'Daily Weather to Slack',
			});

			expect(result.success).toBe(true);
			expect(context.logger.warn).toHaveBeenCalledWith(
				'Failed to emit setup-items snapshot for built workflow',
				expect.objectContaining({ workflowId: 'wf-1', error: 'bus down' }),
			);
		});
	});

	it('does not fail the build on blocking findings for nodes unchanged from the saved workflow', async () => {
		// Severity-aware partition (the default test mock ignores severity).
		vi.mocked(partitionWarnings).mockImplementation((warnings: ValidationWarning[]) => ({
			blocking: warnings.filter((w) => w.severity !== 'informational'),
			informational: warnings.filter((w) => w.severity === 'informational'),
		}));
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: structuredClone(generatedWorkflow),
			warnings: [
				{
					code: 'INVALID_PARAMETER',
					message: 'Node "Webhook": Missing discriminator "parameters.resource".',
					nodeName: 'Webhook',
				},
			],
			compiler: 'sandbox-tsx',
		});
		const { context, filePath } = makeContext({ source: 'workflow source' });
		// Saved workflow contains the identical node — this build did not touch it.
		vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue({
			...structuredClone(generatedWorkflow),
			name: 'Target workflow',
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-bound',
		});

		expect(result).toMatchObject({ success: true, workflowId: 'wf-bound' });
		expect(result.warnings?.some((w) => w.includes('pre-existing node'))).toBe(true);
		expect(appendWorkflowSourceDiagnostics).not.toHaveBeenCalled();
	});

	it('still fails the build on blocking findings for nodes the build changed', async () => {
		vi.mocked(partitionWarnings).mockImplementation((warnings: ValidationWarning[]) => ({
			blocking: warnings.filter((w) => w.severity !== 'informational'),
			informational: warnings.filter((w) => w.severity === 'informational'),
		}));
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: structuredClone(generatedWorkflow),
			warnings: [
				{
					code: 'INVALID_PARAMETER',
					message: 'Node "Webhook": Missing discriminator "parameters.resource".',
					nodeName: 'Webhook',
				},
			],
			compiler: 'sandbox-tsx',
		});
		const { context, filePath } = makeContext({ source: 'workflow source' });
		// Saved workflow has different parameters on the node — the build changed it.
		const saved = structuredClone(generatedWorkflow);
		saved.nodes[0].parameters = { path: 'old-path' };
		vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue({
			...saved,
			name: 'Target workflow',
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-bound',
		});

		expect(result.success).toBe(false);
		expect(result.errors?.some((e) => e.includes('Missing discriminator'))).toBe(true);
	});

	describe('chat-model checks against the models.dev catalog', () => {
		const storedCredential = { openAiApi: { id: 'cred-1', name: 'My OpenAI' } };

		function chatModelNode(
			model: string,
			options: Record<string, unknown> = {},
		): WorkflowJSON['nodes'][number] {
			return {
				id: 'model-1',
				name: 'OpenAI Chat Model',
				type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
				typeVersion: 1.3,
				position: [0, 0],
				parameters: { model: { __rl: true, mode: 'list', value: model }, options },
				credentials: structuredClone(storedCredential),
			};
		}

		function chatModelWorkflow(node: WorkflowJSON['nodes'][number]): WorkflowJSON {
			return { name: 'Chat workflow', nodes: [node], connections: {} };
		}

		async function build(input: {
			built: WorkflowJSON;
			saved?: WorkflowJSON;
			unavailableModel?: string;
		}) {
			const actualWarnings = await vi.importActual<
				typeof import('../workflow-validation-warnings')
			>('../workflow-validation-warnings');
			vi.mocked(partitionWarnings).mockImplementation(actualWarnings.partitionWarnings);
			vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
				success: true,
				workflow: input.built,
				warnings: [],
				compiler: 'sandbox-tsx',
			});
			const findUnavailableLocatorValues = vi.fn(
				async () =>
					await Promise.resolve(
						input.unavailableModel
							? [{ name: 'model', displayName: 'Model', currentValue: input.unavailableModel }]
							: [],
					),
			);
			const { context, filePath } = makeContext({
				overrides: {
					nodeService: {
						findUnavailableLocatorValues,
					} as unknown as InstanceAiContext['nodeService'],
					catalogFetch: vi.fn(
						async () => await Promise.resolve(Response.json(modelsDevCatalogFixture)),
					),
				},
			});
			if (input.saved) {
				vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue(input.saved);
			}
			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				...(input.saved ? { workflowId: 'wf-bound' } : {}),
			});
			return { context, result };
		}

		it('saves a new chat model that the catalog marks deprecated and names newer models', async () => {
			const { context, result } = await build({
				built: chatModelWorkflow(chatModelNode('gpt-4o-mini')),
			});

			expect(result.success).toBe(true);
			expect(context.workflowService.createFromWorkflowJSON).toHaveBeenCalled();
			const warning = (result.warnings ?? []).find((w) => w.includes('gpt-4o-mini'));
			expect(warning).toContain('[chat_model_validation]');
			expect(warning).toContain('deprecated');
			expect(warning).toContain('"gpt-5.4-mini"');
			// Only the same model family, not the newest model of the provider.
			expect(warning).not.toContain('"gpt-5.5"');
			expect(warning).not.toContain('will fail at run time');
		});

		it('does not check the catalog when the node sets a custom base URL', async () => {
			const { result } = await build({
				built: chatModelWorkflow(
					chatModelNode('gpt-4o-mini', { baseURL: 'https://openrouter.ai/api/v1' }),
				),
			});

			expect(result.success).toBe(true);
			expect((result.warnings ?? []).join('\n')).not.toContain('chat_model_validation');
		});

		it('refuses a temperature on a deprecated chat model that does not accept one', async () => {
			const { context, result } = await build({
				built: chatModelWorkflow(chatModelNode('gpt-5-mini', { temperature: 0.7 })),
			});

			expect(result).toMatchObject({
				success: false,
				remediation: { reason: 'chat_model_validation_failed' },
			});
			expect(result.errors?.some((e) => e.includes('does not accept temperature'))).toBe(true);
			expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
		});

		it('refuses a new chat model that the connected credential cannot reach', async () => {
			const { context, result } = await build({
				built: chatModelWorkflow(chatModelNode('gpt-5.4-mini')),
				unavailableModel: 'gpt-5.4-mini',
			});

			expect(result).toMatchObject({
				success: false,
				remediation: { reason: 'chat_model_validation_failed' },
			});
			expect(result.errors?.some((e) => e.includes('"gpt-5.4-mini" isn\'t available'))).toBe(true);
			expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
		});

		it('saves an edit that changes only the temperature of an existing chat model', async () => {
			const { context, result } = await build({
				saved: chatModelWorkflow(chatModelNode('gpt-4o-mini')),
				built: chatModelWorkflow(chatModelNode('gpt-4o-mini', { temperature: 0.9 })),
				unavailableModel: 'gpt-4o-mini',
			});

			expect(result).toMatchObject({ success: true, workflowId: 'wf-bound' });
			expect(result.warnings?.some((w) => w.includes('pre-existing node'))).toBe(true);
			expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenCalled();
		});

		it('refuses an edit that switches an existing chat model to a model the credential cannot reach', async () => {
			const { context, result } = await build({
				saved: chatModelWorkflow(chatModelNode('gpt-5.4')),
				built: chatModelWorkflow(chatModelNode('gpt-5.4-mini')),
				unavailableModel: 'gpt-5.4-mini',
			});

			expect(result).toMatchObject({
				success: false,
				remediation: { reason: 'chat_model_validation_failed' },
			});
			expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
		});

		const gatewayCredential = {
			openAiApi: { id: null, name: 'Gateway credits', __aiGatewayManaged: true },
		};

		it('names the Gateway credential id for listing models when Gateway credits cannot reach the model', async () => {
			const node = chatModelNode('vllm/llm-001');
			node.credentials = structuredClone(gatewayCredential);

			const { result } = await build({
				built: chatModelWorkflow(node),
				unavailableModel: 'vllm/llm-001',
			});

			expect(result.success).toBe(false);
			const error = result.errors?.find((e) => e.includes('vllm/llm-001')) ?? '';
			expect(error).toContain('__AI_GATEWAY_MANAGED__');
			expect(error).toContain('openAiApi');
		});

		it('saves an edit that only rewrites the stored model id as a resource locator', async () => {
			const savedNode = chatModelNode('gpt-4o-mini');
			savedNode.parameters = { ...savedNode.parameters, model: 'gpt-4o-mini' };

			const { result } = await build({
				saved: chatModelWorkflow(savedNode),
				built: chatModelWorkflow(chatModelNode('gpt-4o-mini', { temperature: 0.4 })),
				unavailableModel: 'gpt-4o-mini',
			});

			expect(result).toMatchObject({ success: true, workflowId: 'wf-bound' });
		});

		it('names no replacement when no active model shares the family of a deprecated model', async () => {
			const { result } = await build({ built: chatModelWorkflow(chatModelNode('gpt-5-nano')) });

			expect(result.success).toBe(true);
			const warning = (result.warnings ?? []).find((w) => w.includes('gpt-5-nano')) ?? '';
			expect(warning).toContain('deprecated');
			expect(warning.match(/"[^"]+"/g)).toEqual(['"gpt-5-nano"']);
		});
	});

	describe('saved HTTP Request node with generic header auth', () => {
		function headerAuthWorkflow(credentialId: string, jsCode = 'return [];'): WorkflowJSON {
			return {
				name: 'Target workflow',
				nodes: [
					{
						id: 'http-1',
						name: 'Fetch results',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 4.2,
						position: [0, 0],
						parameters: {
							url: 'https://urlscan.io/api/v1/search/',
							authentication: 'genericCredentialType',
							genericAuthType: 'httpHeaderAuth',
							options: {},
						},
						credentials: { httpHeaderAuth: { id: credentialId, name: 'urlscan header' } },
					},
					{
						id: 'code-1',
						name: 'Compose',
						type: 'n8n-nodes-base.code',
						typeVersion: 2,
						position: [200, 0],
						parameters: { jsCode },
					},
				],
				connections: { 'Fetch results': { main: [[{ node: 'Compose', type: 'main', index: 0 }]] } },
			};
		}

		async function buildAgainstSaved(built: WorkflowJSON) {
			const actualWarnings = await vi.importActual<
				typeof import('../workflow-validation-warnings')
			>('../workflow-validation-warnings');
			vi.mocked(partitionWarnings).mockImplementation(actualWarnings.partitionWarnings);
			vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
				success: true,
				workflow: built,
				warnings: [
					{
						code: 'PREFER_PREDEFINED_CREDENTIAL',
						nodeName: 'Fetch results',
						message:
							'This request targets a service with a dedicated n8n credential ("urlScanIoApi").',
					},
				],
				compiler: 'sandbox-tsx',
			});
			const { context, filePath } = makeContext({});
			vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue(
				headerAuthWorkflow('stored-header-1'),
			);
			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				workflowId: 'wf-bound',
			});
			return { context, result };
		}

		it('saves an edit to another node and keeps the stored credential', async () => {
			const { context, result } = await buildAgainstSaved(
				headerAuthWorkflow('stored-header-1', 'return [{ json: { updated: true } }];'),
			);

			expect(result).toMatchObject({ success: true, workflowId: 'wf-bound' });
			expect(result.warnings?.some((w) => w.includes('pre-existing node'))).toBe(true);
			expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenCalledWith(
				'wf-bound',
				expect.objectContaining({
					nodes: expect.arrayContaining([
						expect.objectContaining({
							name: 'Fetch results',
							credentials: { httpHeaderAuth: { id: 'stored-header-1', name: 'urlscan header' } },
						}),
					]),
				}),
				expect.anything(),
			);
		});

		it('refuses the save when the build changes the generic credential', async () => {
			const { context, result } = await buildAgainstSaved(headerAuthWorkflow('stored-header-2'));

			expect(result).toMatchObject({
				success: false,
				remediation: { reason: 'workflow_source_validation_failed' },
			});
			expect(result.errors?.some((e) => e.includes('urlScanIoApi'))).toBe(true);
			expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
		});
	});

	describe('credential findings on nodes the build did not change', () => {
		const storeTokenNode: WorkflowJSON['nodes'][number] = {
			id: 'set-1',
			name: 'Store token',
			type: 'n8n-nodes-base.set',
			typeVersion: 3.4,
			position: [0, 0],
			parameters: {
				assignments: {
					assignments: [{ id: 'a1', name: 'access_token', value: 'abc123', type: 'string' }],
				},
			},
		};
		const plainAuthNode: WorkflowJSON['nodes'][number] = {
			id: 'http-1',
			name: 'Call API',
			type: 'n8n-nodes-base.httpRequest',
			typeVersion: 4.2,
			position: [200, 0],
			parameters: {
				url: 'https://api.example.com/items',
				authentication: 'genericCredentialType',
				genericAuthType: 'httpHeaderAuth',
			},
		};

		function savedWorkflow(jsCode = 'return [];'): WorkflowJSON {
			return {
				name: 'Target workflow',
				nodes: [
					structuredClone(storeTokenNode),
					structuredClone(plainAuthNode),
					{
						id: 'code-1',
						name: 'Compose',
						type: 'n8n-nodes-base.code',
						typeVersion: 2,
						position: [400, 0],
						parameters: { jsCode },
					},
				],
				connections: {},
			};
		}

		const findings: ValidationWarning[] = [
			{
				code: 'SET_CREDENTIAL_FIELD',
				nodeName: 'Store token',
				severity: 'warning',
				message:
					'Store token has a field named "access_token" which appears to be storing credentials.',
			},
			{
				code: 'PLAIN_GENERIC_AUTH',
				nodeName: 'Call API',
				severity: 'warning',
				parameterPath: 'genericAuthType',
				message: "'Call API' creates a new httpHeaderAuth credential.",
			},
		];

		async function buildAgainstSaved(built: WorkflowJSON) {
			const actualWarnings = await vi.importActual<
				typeof import('../workflow-validation-warnings')
			>('../workflow-validation-warnings');
			vi.mocked(partitionWarnings).mockImplementation(actualWarnings.partitionWarnings);
			vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
				success: true,
				workflow: built,
				warnings: structuredClone(findings),
				compiler: 'sandbox-tsx',
			});
			const { context, filePath } = makeContext({});
			vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue(savedWorkflow());
			return await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				workflowId: 'wf-bound',
			});
		}

		it('saves an edit to another node', async () => {
			const result = await buildAgainstSaved(savedWorkflow('return [{ json: { ok: true } }];'));

			expect(result).toMatchObject({ success: true, workflowId: 'wf-bound' });
			expect(result.warnings?.filter((w) => w.includes('pre-existing node'))).toHaveLength(2);
		});

		it('refuses the save when the build changes the flagged nodes', async () => {
			const built = savedWorkflow();
			built.nodes[0].parameters = {
				assignments: {
					assignments: [{ id: 'a1', name: 'access_token', value: 'new-secret', type: 'string' }],
				},
			};
			built.nodes[1].parameters = {
				...built.nodes[1].parameters,
				url: 'https://api.example.com/v2',
			};

			const result = await buildAgainstSaved(built);

			expect(result).toMatchObject({
				success: false,
				remediation: { reason: 'workflow_source_validation_failed' },
			});
			expect(result.errors?.some((e) => e.includes('[SET_CREDENTIAL_FIELD]'))).toBe(true);
			expect(result.errors?.some((e) => e.includes('[PLAIN_GENERIC_AUTH]'))).toBe(true);
		});
	});

	describe('agent prompt findings on nodes the build did not change', () => {
		function agentWorkflow(input: { modelDisabled: boolean; agentName?: string }): WorkflowJSON {
			const agentName = input.agentName ?? 'AI Agent';
			return {
				name: 'Target workflow',
				nodes: [
					{
						id: `agent-${agentName}`,
						name: agentName,
						type: '@n8n/n8n-nodes-langchain.agent',
						typeVersion: 2.2,
						position: [0, 0],
						parameters: { promptType: 'define', text: 'Summarize the news' },
					},
					{
						id: 'model-1',
						name: 'OpenAI Chat Model',
						type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
						typeVersion: 1.3,
						position: [0, 200],
						parameters: {},
						...(input.modelDisabled ? { disabled: true } : {}),
					},
				],
				connections: {
					'OpenAI Chat Model': {
						ai_languageModel: [[{ node: agentName, type: 'ai_languageModel', index: 0 }]],
					},
				},
			};
		}

		function agentFindings(agentName: string): ValidationWarning[] {
			return [
				{
					code: 'AGENT_NO_SYSTEM_MESSAGE',
					nodeName: agentName,
					severity: 'warning',
					message: `'${agentName}' has no system message.`,
				},
				{
					code: 'AGENT_STATIC_PROMPT',
					nodeName: agentName,
					severity: 'warning',
					message: `Is input data required for '${agentName}'?`,
				},
			];
		}

		async function buildAgainstSaved(built: WorkflowJSON, agentName = 'AI Agent') {
			const actualWarnings = await vi.importActual<
				typeof import('../workflow-validation-warnings')
			>('../workflow-validation-warnings');
			vi.mocked(partitionWarnings).mockImplementation(actualWarnings.partitionWarnings);
			vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
				success: true,
				workflow: built,
				warnings: agentFindings(agentName),
				compiler: 'sandbox-tsx',
			});
			const { context, filePath } = makeContext({});
			vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue(
				agentWorkflow({ modelDisabled: true }),
			);
			return await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				workflowId: 'wf-bound',
			});
		}

		it('saves an edit to a sub-node while the untouched agent has no system message', async () => {
			const result = await buildAgainstSaved(agentWorkflow({ modelDisabled: false }));

			expect(result).toMatchObject({ success: true, workflowId: 'wf-bound' });
			expect(result.warnings?.filter((w) => w.includes('pre-existing node'))).toHaveLength(2);
		});

		it('refuses the save for a new agent without a system message', async () => {
			const result = await buildAgainstSaved(
				agentWorkflow({ modelDisabled: false, agentName: 'Research Agent' }),
				'Research Agent',
			);

			expect(result).toMatchObject({
				success: false,
				remediation: { reason: 'workflow_source_validation_failed' },
			});
			expect(result.errors?.some((e) => e.includes('[AGENT_NO_SYSTEM_MESSAGE]'))).toBe(true);
		});
	});

	describe('workflow drafts', () => {
		function withDraftPublisher(source = 'workflow source') {
			const publish = vi.fn(async (_draft: WorkflowDraft) => await Promise.resolve());
			const publishIssues = vi.fn();
			const made = makeContext({
				source,
				overrides: { workflowDraftPublisher: { publish, publishIssues } },
			});
			return { ...made, publish, publishIssues };
		}

		it('publishes the compiled workflow as a draft even when validation blocks the save', async () => {
			vi.mocked(partitionWarnings).mockImplementation((warnings: ValidationWarning[]) => ({
				blocking: warnings,
				informational: [],
			}));
			vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
				success: true,
				workflow: structuredClone(generatedWorkflow),
				warnings: [{ code: 'SET_INVALID_ASSIGNMENT', message: 'Missing id', nodeName: 'Webhook' }],
				compiler: 'sandbox-tsx',
			});
			const { context, filePath, publish } = withDraftPublisher();

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
			});

			expect(result.success).toBe(false);
			expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
			expect(publish).toHaveBeenCalledWith({
				filePath,
				workflowId: undefined,
				workflow: generatedWorkflow,
			});
		});

		it('publishes the issues that blocked the save for the draft', async () => {
			vi.mocked(partitionWarnings).mockImplementation((warnings: ValidationWarning[]) => ({
				blocking: warnings,
				informational: [],
			}));
			vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
				success: true,
				workflow: structuredClone(generatedWorkflow),
				warnings: [
					{ code: 'SET_INVALID_ASSIGNMENT', message: 'Missing id', nodeName: 'Webhook' },
					{ code: 'GROUP_DROPPED_OVER_CEILING', message: 'Too many groups' },
				],
				compiler: 'sandbox-tsx',
			});
			const { context, filePath, publishIssues } = withDraftPublisher();

			await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), { filePath });

			expect(publishIssues).toHaveBeenCalledWith({
				filePath,
				issues: [
					{ code: 'SET_INVALID_ASSIGNMENT', message: 'Missing id', nodeName: 'Webhook' },
					{ code: 'GROUP_DROPPED_OVER_CEILING', message: 'Too many groups' },
				],
			});
		});

		it('publishes no issues when the build saves', async () => {
			const { context, filePath, publishIssues } = withDraftPublisher();

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
			});

			expect(result.success).toBe(true);
			expect(publishIssues).not.toHaveBeenCalled();
		});

		it('names the bound workflow on the draft of an edit', async () => {
			const { context, filePath, publish } = withDraftPublisher();

			await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				workflowId: 'wf-bound',
			});

			expect(publish).toHaveBeenCalledWith(
				expect.objectContaining({ filePath, workflowId: 'wf-bound' }),
			);
		});

		it('shows the workflow name that the build passes on the draft', async () => {
			const { context, filePath, publish } = withDraftPublisher();
			const draftNames: string[] = [];
			publish.mockImplementation(async (draft: WorkflowDraft) => {
				draftNames.push(draft.workflow.name);
				await Promise.resolve();
			});

			await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
				name: 'Daily digest',
			});

			expect(draftNames).toEqual(['Daily digest']);
		});

		it('publishes no draft when the source does not compile', async () => {
			vi.mocked(compileWorkflowSource).mockResolvedValueOnce(
				workflowSourceBuildFailure('SyntaxError: Unexpected token'),
			);
			const { context, filePath, publish } = withDraftPublisher();

			await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), { filePath });

			expect(publish).not.toHaveBeenCalled();
		});
	});

	it('does not require setup for pending nodes the build did not change', async () => {
		vi.mocked(analyzeWorkflow).mockResolvedValueOnce([
			{
				node: {
					id: 'webhook-1',
					name: 'Webhook',
					type: 'n8n-nodes-base.webhook',
					typeVersion: 2,
					parameters: {},
					position: [0, 0],
				},
				parameterIssues: { path: ['Missing webhook path'] },
				isTrigger: true,
				needsAction: true,
			} as SetupRequest,
		]);
		const { context, filePath } = makeContext({ source: 'workflow source' });
		// Saved workflow is identical to the compiled one — nothing changed.
		vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue({
			...structuredClone(generatedWorkflow),
			name: 'Target workflow',
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-bound',
		});

		expect(result).toMatchObject({
			success: true,
			setupRequirement: { status: 'not_required' },
		});
	});

	describe('setup scope across rebuilds', () => {
		const pendingWebhook = {
			node: {
				id: 'webhook-1',
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				typeVersion: 2,
				parameters: {},
				position: [0, 0],
			},
			parameterIssues: { path: ['Missing webhook path'] },
			isTrigger: true,
			needsAction: true,
		} as SetupRequest;

		// The first build creates the workflow, so every node is in scope. The rebuild
		// leaves the pending node untouched.
		async function rebuildUnchanged({
			workItemId,
			nextWorkItemId = workItemId,
			nextRunId,
			failInBetween = false,
		}: {
			workItemId?: string;
			nextWorkItemId?: string;
			nextRunId?: string;
			failInBetween?: boolean;
		} = {}) {
			vi.mocked(analyzeWorkflow).mockResolvedValue([pendingWebhook]);
			const { context, filePath } = makeContext({ source: 'workflow source' });
			const tool = createBuildWorkflowTool(context);
			await executeTool<BuildToolOutput>(tool, { filePath, workItemId, name: 'Webhook flow' });
			vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue({
				...structuredClone(generatedWorkflow),
				name: 'Webhook flow',
			});
			if (failInBetween) {
				vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
					success: false,
					reason: 'workflow_json_invalid',
					editable: true,
					errors: ['Workflow JSON must include name, nodes, and connections.'],
					summary: 'Workflow JSON source is missing required workflow fields.',
				});
				expect(await executeTool<BuildToolOutput>(tool, { filePath })).toMatchObject({
					success: false,
				});
			}
			if (nextRunId) context.runId = nextRunId;
			return await executeTool<BuildToolOutput>(tool, { filePath, workItemId: nextWorkItemId });
		}

		it.each([false, true])(
			'keeps pending setup for a node an earlier build in the same run created (failed rebuild in between: %s)',
			async (failInBetween) => {
				expect(await rebuildUnchanged({ failInBetween })).toMatchObject({
					success: true,
					setupRequirement: { status: 'required' },
				});
			},
		);

		it.each([
			['a later run of the same work item', 'required', { workItemId: 'wi-1', nextRunId: 'run-2' }],
			[
				'another work item in the same run',
				'required',
				{ workItemId: 'wi-1', nextWorkItemId: 'wi-2' },
			],
			[
				'another work item in a later run',
				'not_required',
				{ workItemId: 'wi-1', nextWorkItemId: 'wi-2', nextRunId: 'run-2' },
			],
			// Without a work item id, the file path stands in for it on every build.
			['a later run without a work item id', 'not_required', { nextRunId: 'run-2' }],
		])('rebuild in %s: setup %s', async (_label, status, options) => {
			expect(await rebuildUnchanged(options)).toMatchObject({
				success: true,
				setupRequirement: { status },
			});
		});
	});

	it('updates the workflow bound to the source file and remembers the binding', async () => {
		const { context, filePath, trackTelemetry } = makeContext({ source: 'workflow source' });
		const tool = createBuildWorkflowTool(context);

		const first = await executeTool<BuildToolOutput>(tool, {
			filePath,
			workflowId: 'wf-bound',
		});
		const second = await executeTool<BuildToolOutput>(tool, { filePath });

		expect(first).toMatchObject({ success: true, workflowId: 'wf-bound' });
		expect(second).toMatchObject({ success: true, workflowId: 'wf-bound' });
		expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenCalledTimes(2);
		expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenNthCalledWith(
			1,
			'wf-bound',
			expect.any(Object),
			{ expectedChecksum: 'checksum-current' },
		);
		expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenNthCalledWith(
			2,
			'wf-bound',
			expect.any(Object),
			{ expectedChecksum: 'checksum-update' },
		);
		expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
		await expect(getWorkflowSourceFileBinding(context, filePath)).resolves.toMatchObject({
			workflowChecksum: 'checksum-update',
		});
		expect(trackTelemetry).toHaveBeenCalledWith(
			'instance_ai_workflow_source_build',
			expect.objectContaining({
				result: 'success',
				stage: 'save',
				file_path: filePath,
				identity_bound: true,
				target_workflow_id: 'wf-bound',
				workflow_id: 'wf-bound',
				save_operation: 'update',
			}),
		);
	});

	it('blocks the build before any work when parameter values are hidden', async () => {
		const { context, filePath } = makeContext({
			overrides: { allowSendingParameterValues: false },
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});

		expect(result).toMatchObject({
			success: false,
			remediation: {
				category: 'blocked',
				shouldEdit: false,
				reason: 'parameter_values_hidden',
			},
		});
		expect(context.workspace?.filesystem?.readFile).not.toHaveBeenCalled();
		expect(compileWorkflowSource).not.toHaveBeenCalled();
		expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
		expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
	});

	it('requires a source refresh when the bound source was read with parameter values hidden', async () => {
		const { context, filePath, trackTelemetry } = makeContext({});
		await saveWorkflowSourceFileBinding(context, {
			filePath,
			workflowId: 'wf-bound',
			parameterValuesIncluded: false,
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});

		expect(result).toMatchObject({
			success: false,
			workflowId: 'wf-bound',
			remediation: {
				category: 'code_fixable',
				shouldEdit: false,
				reason: 'workflow_source_refresh_required',
			},
		});
		expect(compileWorkflowSource).not.toHaveBeenCalled();
		expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
		expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
		expect(trackTelemetry).toHaveBeenCalledWith(
			'instance_ai_workflow_source_build',
			expect.objectContaining({
				result: 'blocked',
				stage: 'source_read',
				target_workflow_id: 'wf-bound',
				remediation_reason: 'workflow_source_refresh_required',
			}),
		);
	});

	it.each([
		['parameter values allowed', true, true],
		['parameter values allowed, no binding flag', true, undefined],
		['no run setting, no binding flag', undefined, undefined],
	] as const)(
		'updates the bound workflow when %s',
		async (_label, allowSendingParameterValues, parameterValuesIncluded) => {
			const { context, filePath } = makeContext({
				overrides: { allowSendingParameterValues },
			});
			await saveWorkflowSourceFileBinding(context, {
				filePath,
				workflowId: 'wf-bound',
				workflowChecksum: 'checksum-current',
				parameterValuesIncluded,
			});

			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
				filePath,
			});

			expect(result).toMatchObject({ success: true, workflowId: 'wf-bound' });
			expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenCalledTimes(1);
		},
	);

	it('continues a stopped early setup draft with the same file and selected account', async () => {
		const filePath = 'src/workflows/main.workflow.ts';
		const setupItemId = 'wf-early:credential:slackApi';
		const selection: InstanceAiSetupCredentialSelection = {
			selectionId: 'selected-1',
			credentialType: 'slackApi',
			credentialId: 'selected-account',
		};
		const appliedKey = instanceAiSetupCredentialAppliedKey(setupItemId, selection.selectionId);
		let thread: ThreadRecord = {
			id: 'thread-1',
			resourceId: 'user-1',
			createdAt: new Date(),
			updatedAt: new Date(),
			metadata: {
				[instanceAiSetupCredentialSelectionKey(setupItemId)]: selection,
			},
		};
		const { context } = makeContext({
			filePath,
			overrides: {
				threadId: thread.id,
				runId: 'early-run',
				threadMemory: {
					getThread: vi.fn(async () => thread),
					saveThread: vi.fn(async (updated: ThreadRecord) => (thread = updated)),
				},
				setupItemsEmitter: {
					emit: vi.fn(() => true),
					announce: vi.fn().mockResolvedValue(undefined),
					merge: vi.fn(() => true),
					lastWorkflowId: vi.fn(),
					workflowIds: vi.fn(() => []),
				},
			},
		});
		let isTemporary = true;
		let isArchived = false;
		vi.mocked(context.workflowService.clearAiTemporary).mockImplementation(async () => {
			isTemporary = false;
		});
		context.workflowService.archiveIfAiTemporary = vi.fn(async () => {
			isArchived = isTemporary;
			return isArchived;
		});
		vi.mocked(context.workflowService.createFromWorkflowJSON).mockResolvedValue(
			await context.workflowService.get('wf-early'),
		);
		const requirements = [{ credentialType: 'slackApi', preferNew: true }];
		await prepareWorkflowSetup(context, {
			filePath,
			workflowName: 'Slack updates',
			credentials: requirements,
		});
		await context.workflowService.archiveIfAiTemporary('wf-early');
		const resumedContext = {
			...context,
			runId: 'continued-run',
			aiCreatedWorkflowIds: new Set<string>(),
		};
		await prepareWorkflowSetup(resumedContext, { filePath, credentials: requirements });

		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			compiler: 'sandbox-tsx',
			warnings: [],
			workflow: {
				name: 'Slack updates',
				connections: {},
				nodes: [
					{
						id: 'slack-1',
						name: 'Slack',
						type: 'n8n-nodes-base.slack',
						typeVersion: 2,
						position: [0, 0],
						credentials: { slackApi: { id: 'source-account', name: 'Source account' } },
					},
				],
			},
		});
		vi.mocked(buildCredentialMap).mockResolvedValueOnce(
			new Map([
				[
					'slackApi',
					[
						{ id: 'source-account', name: 'Source account', type: 'slackApi' },
						{ id: 'selected-account', name: 'Selected account', type: 'slackApi' },
					],
				],
			]),
		);
		vi.mocked(getValidCredentialTypes).mockResolvedValue(new Set(['slackApi']));
		const actualResolver =
			await vi.importActual<typeof import('../resolve-credentials')>('../resolve-credentials');
		vi.mocked(resolveCredentials).mockImplementationOnce(actualResolver.resolveCredentials);
		vi.mocked(context.workflowService.updateFromWorkflowJSON).mockImplementationOnce(
			async (workflowId) => {
				if (isArchived) throw new Error('Cannot update an archived workflow.');
				expect(thread.metadata?.[appliedKey]).toBeUndefined();
				return {
					id: workflowId,
					name: 'Slack updates',
					versionId: 'v-saved',
					activeVersionId: null,
					isArchived: false,
					createdAt: '2026-01-01T00:00:00.000Z',
					updatedAt: '2026-01-01T00:00:00.000Z',
					nodes: [],
					connections: {},
					checksum: 'checksum-saved',
				};
			},
		);

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(resumedContext), {
			filePath,
			preferNewCredentials: ['slackApi'],
		});

		expect(result).toMatchObject({ success: true, workflowId: 'wf-early' });
		expect(context.workflowService.createFromWorkflowJSON).toHaveBeenCalledTimes(1);
		expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenCalledWith(
			'wf-early',
			expect.objectContaining({
				nodes: [
					expect.objectContaining({
						credentials: { slackApi: { id: 'selected-account', name: 'Selected account' } },
					}),
				],
			}),
			{ expectedChecksum: 'checksum-current' },
		);
		expect(thread.metadata?.[appliedKey]).toBe(true);
		await expect(getWorkflowSourceFileBinding(resumedContext, filePath)).resolves.toMatchObject({
			workflowId: 'wf-early',
			workflowChecksum: 'checksum-saved',
			setupPending: undefined,
			setupPreferences: {
				runId: 'continued-run',
				satisfiedCredentialTypes: ['slackApi'],
				preferNewCredentialTypes: [],
			},
		});
	});

	it('updates a workflow created earlier in the run without requesting approval', async () => {
		const grantSessionToolApproval = vi.fn().mockResolvedValue(undefined);
		const { context, filePath } = makeContext({
			source: 'workflow source',
			overrides: {
				grantSessionToolApproval,
				permissions: {
					createWorkflow: 'always_allow',
					updateWorkflow: 'require_approval',
				} as InstanceAiContext['permissions'],
			},
		});
		const tool = createBuildWorkflowTool(context);
		const suspend = vi.fn();

		const created = await executeTool<BuildToolOutput>(tool, { filePath });
		// INS-1044: follow-up builds reuse the workflow created by the first build.
		const updated = await executeTool<BuildToolOutput>(tool, { filePath }, { suspend });

		expect(created).toMatchObject({ success: true, workflowId: 'wf-1' });
		expect(updated).toMatchObject({ success: true, workflowId: 'wf-1' });
		expect(context.aiCreatedWorkflowIds).toEqual(new Set(['wf-1']));
		expect(grantSessionToolApproval).toHaveBeenCalledWith('workflows:update:wf-1');
		expect(suspend).not.toHaveBeenCalled();
		expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenCalledTimes(1);
	});

	it('updates a workflow with a session ownership grant without requesting approval', async () => {
		const { context, filePath } = makeContext({
			source: 'workflow source',
			overrides: {
				sessionApprovedToolKeys: new Set(['workflows:update:wf-session']),
				permissions: {
					createWorkflow: 'always_allow',
					updateWorkflow: 'require_approval',
				} as InstanceAiContext['permissions'],
			},
		});
		const suspend = vi.fn();

		const result = await executeTool<BuildToolOutput>(
			createBuildWorkflowTool(context),
			{ filePath, workflowId: 'wf-session' },
			{ suspend },
		);

		expect(result).toMatchObject({ success: true, workflowId: 'wf-session' });
		expect(suspend).not.toHaveBeenCalled();
		expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenCalledTimes(1);
	});

	it('requests approval before updating a pre-existing workflow', async () => {
		const { context, filePath } = makeContext({
			source: 'workflow source',
			overrides: {
				permissions: {
					createWorkflow: 'always_allow',
					updateWorkflow: 'require_approval',
				} as InstanceAiContext['permissions'],
			},
		});
		const suspend = vi.fn();

		await executeTool(
			createBuildWorkflowTool(context),
			{ filePath, workflowId: 'wf-existing' },
			{ suspend },
		);

		expect(suspend).toHaveBeenCalledWith(
			expect.objectContaining({
				message: 'Save the changes to this workflow',
				resourceName: 'Target workflow',
				severity: 'warning',
				workflowId: 'wf-existing',
			}),
		);
		expect(compileWorkflowSource).not.toHaveBeenCalled();
		expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
	});

	it.each([true, false])(
		'resumes a saved build without a summary when approved=%s',
		async (approved) => {
			const { context, filePath } = makeContext({
				overrides: {
					permissions: { updateWorkflow: 'require_approval' } as InstanceAiContext['permissions'],
				},
			});
			const input = buildWorkflowInputSchema.parse({ filePath, workflowId: 'wf-existing' });
			const suspend = vi.fn();
			const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), input, {
				resumeData: { approved },
				suspend,
			});

			expect(input).not.toHaveProperty('approvalSummary');
			expect(suspend).not.toHaveBeenCalled();
			if (approved) {
				expect(result).toMatchObject({ success: true, workflowId: 'wf-existing' });
				expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenCalledTimes(1);
			} else {
				expect(result).toMatchObject({ success: false, denied: true });
				expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
			}
		},
	);

	it('shows the concrete summary before saving a workflow', async () => {
		const { context, filePath } = makeContext({
			overrides: {
				permissions: { updateWorkflow: 'require_approval' } as InstanceAiContext['permissions'],
			},
		});
		const input = buildWorkflowInputSchema.parse({
			filePath,
			workflowId: 'wf-existing',
			approvalSummary: 'Add a Slack notification after the check',
		});
		const suspend = vi.fn();
		await executeTool(createBuildWorkflowTool(context), input, { suspend });

		expect(suspend).toHaveBeenCalledWith(
			expect.objectContaining({
				message: 'Add a Slack notification after the check',
				resourceName: 'Target workflow',
				workflowId: 'wf-existing',
				severity: 'warning',
			}),
		);
		expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
	});

	it('persists a session update grant when edit approval resumes with scope=session', async () => {
		const grantSessionToolApproval = vi.fn().mockResolvedValue(undefined);
		const { context, filePath } = makeContext({
			source: 'workflow source',
			overrides: {
				grantSessionToolApproval,
				permissions: {
					createWorkflow: 'always_allow',
					updateWorkflow: 'require_approval',
				} as InstanceAiContext['permissions'],
			},
		});

		const result = await executeTool<BuildToolOutput>(
			createBuildWorkflowTool(context),
			{ filePath, workflowId: 'wf-existing' },
			{ resumeData: { approved: true, scope: 'session' } },
		);

		expect(result).toMatchObject({ success: true, workflowId: 'wf-existing' });
		expect(grantSessionToolApproval).toHaveBeenCalledWith('workflows:update:wf-existing');
		expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenCalledTimes(1);
	});

	it('does not persist a grant for a one-time edit approval', async () => {
		const grantSessionToolApproval = vi.fn().mockResolvedValue(undefined);
		const { context, filePath } = makeContext({
			source: 'workflow source',
			overrides: {
				grantSessionToolApproval,
				permissions: {
					createWorkflow: 'always_allow',
					updateWorkflow: 'require_approval',
				} as InstanceAiContext['permissions'],
			},
		});

		await executeTool<BuildToolOutput>(
			createBuildWorkflowTool(context),
			{ filePath, workflowId: 'wf-existing' },
			{ resumeData: { approved: true } },
		);

		expect(grantSessionToolApproval).not.toHaveBeenCalled();
		expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenCalledTimes(1);
	});

	it('blocks updates to workflows created earlier in the run when admin policy denies them', async () => {
		const { context, filePath } = makeContext({
			source: 'workflow source',
			overrides: {
				aiCreatedWorkflowIds: new Set(['wf-created']),
				permissions: {
					createWorkflow: 'always_allow',
					updateWorkflow: 'blocked',
				} as InstanceAiContext['permissions'],
			},
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-created',
		});

		expect(result).toMatchObject({
			success: false,
			workflowId: 'wf-created',
			remediation: {
				category: 'blocked',
				shouldEdit: false,
				reason: 'permission_blocked',
			},
			errors: ['Action blocked by admin'],
		});
		expect(compileWorkflowSource).not.toHaveBeenCalled();
		expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
	});

	it('returns conflict remediation when the workflow changed outside the conversation', async () => {
		const { context, filePath, trackTelemetry } = makeContext({ source: 'workflow source' });
		const tool = createBuildWorkflowTool(context);

		await executeTool<BuildToolOutput>(tool, {
			filePath,
			workflowId: 'wf-bound',
		});

		vi.mocked(context.workflowService.updateFromWorkflowJSON).mockRejectedValueOnce(
			new WorkflowSaveConflictError('wf-bound'),
		);

		const result = await executeTool<BuildToolOutput>(tool, { filePath });

		expect(result).toMatchObject({
			success: false,
			filePath,
			workflowId: 'wf-bound',
			remediation: {
				category: 'code_fixable',
				shouldEdit: true,
				reason: 'workflow_modified_externally',
			},
		});
		expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenLastCalledWith(
			'wf-bound',
			expect.any(Object),
			{ expectedChecksum: 'checksum-update' },
		);
		expect(trackTelemetry).toHaveBeenCalledWith(
			'instance_ai_workflow_source_build',
			expect.objectContaining({
				result: 'failure',
				stage: 'conflict',
				target_workflow_id: 'wf-bound',
			}),
		);
	});

	it('preserves setup-applied placeholder values before updating an existing workflow', async () => {
		const rebuiltWorkflow = {
			name: 'Daily Berlin Rain Alert',
			nodes: [
				{
					id: 'new-email',
					name: 'Email Rain Alert',
					type: 'n8n-nodes-base.gmail',
					typeVersion: 2.1,
					position: [0, 0] as [number, number],
					parameters: {
						resource: 'message',
						operation: 'send',
						sendTo: '<__PLACEHOLDER_VALUE__Your email address__>',
						subject: 'Rain alert',
					},
				},
				{
					id: 'new-slack',
					name: 'Slack Sunny Day',
					type: 'n8n-nodes-base.slack',
					typeVersion: 2.3,
					position: [280, 0] as [number, number],
					parameters: {
						resource: 'message',
						operation: 'post',
						select: 'user',
						user: {
							__rl: true,
							mode: 'username',
							value: 'oleg',
							cachedResultName: 'oleg',
						},
					},
				},
			],
			connections: {},
		};
		const existingWorkflow = {
			name: 'Daily Berlin Rain Alert',
			nodes: [
				{
					id: 'old-email',
					name: 'Email Rain Alert',
					type: 'n8n-nodes-base.gmail',
					typeVersion: 2.1,
					position: [0, 0] as [number, number],
					parameters: {
						resource: 'message',
						operation: 'send',
						sendTo: 'person@example.com',
						subject: 'Old rain alert',
					},
				},
			],
			connections: {},
		};
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: rebuiltWorkflow,
			warnings: [],
			compiler: 'sandbox-tsx',
		});
		const { context, filePath } = makeContext({
			source: 'workflow source',
			overrides: {
				workflowService: {
					createFromWorkflowJSON: vi.fn(
						async () => await Promise.resolve({ id: 'wf-1', versionId: 'v-1' }),
					),
					updateFromWorkflowJSON: vi.fn(
						async (workflowId: string) =>
							await Promise.resolve({ id: workflowId, versionId: 'v-next' }),
					),
					get: vi.fn(
						async (workflowId: string) =>
							await Promise.resolve({
								id: workflowId,
								versionId: 'v-current',
								checksum: 'checksum-current',
							}),
					),
					getAsWorkflowJSON: vi.fn(async () => await Promise.resolve(existingWorkflow)),
					clearAiTemporary: vi.fn(async () => await Promise.resolve()),
				} as unknown as InstanceAiContext['workflowService'],
			},
		});

		await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-existing',
		});

		expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenCalledWith(
			'wf-existing',
			expect.any(Object),
			{ expectedChecksum: 'checksum-current' },
		);
		const savedWorkflow = vi.mocked(context.workflowService.updateFromWorkflowJSON).mock
			.calls[0]?.[1];
		const emailNode = savedWorkflow?.nodes.find((node) => node.name === 'Email Rain Alert');
		const slackNode = savedWorkflow?.nodes.find((node) => node.name === 'Slack Sunny Day');
		expect(emailNode?.parameters).toMatchObject({
			sendTo: 'person@example.com',
			subject: 'Rain alert',
		});
		expect(slackNode?.parameters?.user).toMatchObject({ value: 'oleg' });
	});

	it('updates an existing workflow from a WorkflowJSON workspace source file', async () => {
		const workflowJson = {
			id: 'wf-existing',
			name: 'Daily Slack Channel Digest',
			nodes: [
				{
					id: 'node-1',
					name: 'Send Summary DM',
					type: 'n8n-nodes-base.slack',
					typeVersion: 2.5,
					position: [0, 0] as [number, number],
					parameters: {
						resource: 'message',
						operation: 'post',
						select: 'user',
						user: { __rl: true, mode: 'username', value: 'oleg', cachedResultName: '@oleg' },
					},
				},
			],
			connections: {},
			settings: { executionOrder: 'v1' as const },
		};
		const source = JSON.stringify(workflowJson, null, 2);
		const { context, filePath } = makeContext({
			source,
			filePath: 'src/workflows/daily-slack-digest.workflow.json',
		});
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: workflowJson,
			warnings: [],
			compiler: 'workflow-json',
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-existing',
		});

		expect(result).toMatchObject({
			success: true,
			filePath,
			sourceHash: hashWorkflowSource(source),
			workflowId: 'wf-existing',
			workflowName: 'Daily Slack Channel Digest',
		});
		expect(compileWorkflowSource).toHaveBeenCalledWith(context, filePath, source, undefined, {
			engine: 'v1',
		});
		expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenCalledWith(
			'wf-existing',
			workflowJson,
			{ expectedChecksum: 'checksum-current' },
		);
		expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
	});

	/**
	 * The compiled graph carries whatever ids the source declared. Surviving nodes must
	 * keep theirs so execution logs and the version diff still pair up (INS-970, INS-1120,
	 * INS-1179), and duplicates must be broken before reaching the DB, where
	 * (workflowId, nodeId) is a primary key.
	 */
	it('saves the node ids declared in the compiled workflow', async () => {
		const workflowJson = {
			id: 'wf-existing',
			name: 'Digest',
			nodes: [
				{
					id: 'saved-trigger',
					name: 'Start',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [0, 0] as [number, number],
					parameters: {},
				},
				{
					id: 'saved-set',
					name: 'Process',
					type: 'n8n-nodes-base.set',
					typeVersion: 3.4,
					position: [220, 0] as [number, number],
					parameters: {},
				},
			],
			connections: {},
			settings: { executionOrder: 'v1' as const },
		};
		const { context, filePath } = makeContext({
			source: JSON.stringify(workflowJson, null, 2),
			filePath: 'src/workflows/digest.workflow.json',
		});
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: workflowJson,
			warnings: [],
			compiler: 'workflow-json',
		});

		await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-existing',
		});

		const saved = vi.mocked(context.workflowService.updateFromWorkflowJSON).mock.calls[0][1];
		expect(saved.nodes.find((n) => n.name === 'Start')?.id).toBe('saved-trigger');
		expect(saved.nodes.find((n) => n.name === 'Process')?.id).toBe('saved-set');
	});

	/**
	 * With recovery-by-name in place this only fires when NOTHING matched — neither an id nor a
	 * name — i.e. the rebuild genuinely replaced the graph. That is the case worth reporting.
	 */
	it('warns without blocking when a rebuild matches no saved node at all', async () => {
		const rebuilt = {
			id: 'wf-existing',
			name: 'Digest',
			nodes: [
				{
					id: 'fresh-1',
					name: 'Rebuilt From Scratch',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [0, 0] as [number, number],
					parameters: {},
				},
			],
			connections: {},
			settings: { executionOrder: 'v1' as const },
		};
		const { context, filePath } = makeContext({
			source: JSON.stringify(rebuilt, null, 2),
			filePath: 'src/workflows/digest.workflow.json',
		});
		vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue({
			name: 'Digest',
			nodes: [
				{
					id: 'saved-1',
					name: 'Start',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
			],
			connections: {},
		});
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: rebuilt,
			warnings: [],
			compiler: 'workflow-json',
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-existing',
		});

		expect(result.success).toBe(true);
		expect(result.warnings?.join('\n')).toContain('node_ids_not_preserved');
	});

	/** A build that drops a node setting changes how the node runs, so the agent must see it. */
	it('warns without blocking when a rebuild drops a setting of a saved node', async () => {
		const savedNode = {
			id: 'saved-fetch',
			name: 'Fetch Orders',
			type: 'n8n-nodes-base.httpRequest',
			typeVersion: 4.2,
			position: [220, 0] as [number, number],
			parameters: { url: 'https://example.com/orders' },
		};
		const rebuilt = {
			id: 'wf-existing',
			name: 'Orders',
			nodes: [savedNode],
			connections: {},
			settings: { executionOrder: 'v1' as const },
		};
		const { context, filePath } = makeContext({
			source: JSON.stringify(rebuilt, null, 2),
			filePath: 'src/workflows/orders.workflow.json',
		});
		vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue({
			name: 'Orders',
			nodes: [{ ...savedNode, onError: 'continueRegularOutput', executeOnce: true }],
			connections: {},
		});
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: rebuilt,
			warnings: [],
			compiler: 'workflow-json',
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-existing',
		});

		expect(result.success).toBe(true);
		expect(context.workflowService.updateFromWorkflowJSON).toHaveBeenCalled();
		const warnings = result.warnings?.join('\n') ?? '';
		expect(warnings).toContain('node_settings_changed');
		expect(warnings).toContain('Fetch Orders');
		expect(warnings).toContain('onError');
		expect(warnings).toContain('executeOnce');
	});

	it('does not warn about settings when a rebuild keeps them', async () => {
		const savedNode = {
			id: 'saved-fetch',
			name: 'Fetch Orders',
			type: 'n8n-nodes-base.httpRequest',
			typeVersion: 4.2,
			position: [220, 0] as [number, number],
			parameters: { url: 'https://example.com/orders' },
			onError: 'continueRegularOutput' as const,
		};
		const rebuilt = {
			id: 'wf-existing',
			name: 'Orders',
			nodes: [savedNode],
			connections: {},
			settings: { executionOrder: 'v1' as const },
		};
		const { context, filePath } = makeContext({
			source: JSON.stringify(rebuilt, null, 2),
			filePath: 'src/workflows/orders.workflow.json',
		});
		vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue({
			name: 'Orders',
			nodes: [savedNode],
			connections: {},
		});
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: rebuilt,
			warnings: [],
			compiler: 'workflow-json',
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-existing',
		});

		expect(result.success).toBe(true);
		expect(result.warnings?.join('\n') ?? '').not.toContain('node_settings_changed');
	});

	/**
	 * A node added in an earlier build has no `id` in the source file — nothing writes the
	 * assigned one back — so a rebuild from that file arrives with a fresh UUID. The save must
	 * hand it back the id it already has, or its identity churns on every rebuild.
	 */
	it('recovers the saved id of a rebuilt node whose source declares none', async () => {
		const rebuilt = {
			id: 'wf-existing',
			name: 'Digest',
			nodes: [
				{
					id: 'saved-trigger',
					name: 'Start',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [0, 0] as [number, number],
					parameters: {},
				},
				{
					id: 'fresh-uuid-this-build',
					name: 'Added Earlier',
					type: 'n8n-nodes-base.set',
					typeVersion: 3.4,
					position: [220, 0] as [number, number],
					parameters: {},
				},
			],
			connections: {},
			settings: { executionOrder: 'v1' as const },
		};
		const { context, filePath } = makeContext({
			source: JSON.stringify(rebuilt, null, 2),
			filePath: 'src/workflows/digest.workflow.json',
		});
		vi.mocked(context.workflowService.getAsWorkflowJSON).mockResolvedValue({
			name: 'Digest',
			nodes: [
				{
					id: 'saved-trigger',
					name: 'Start',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
				{
					id: 'assigned-on-first-build',
					name: 'Added Earlier',
					type: 'n8n-nodes-base.set',
					typeVersion: 3.4,
					position: [220, 0],
					parameters: {},
				},
			],
			connections: {},
		});
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: rebuilt,
			warnings: [],
			compiler: 'workflow-json',
		});

		await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-existing',
		});

		const saved = vi.mocked(context.workflowService.updateFromWorkflowJSON).mock.calls[0][1];
		expect(saved.nodes.find((n) => n.name === 'Added Earlier')?.id).toBe('assigned-on-first-build');
		expect(saved.nodes.find((n) => n.name === 'Start')?.id).toBe('saved-trigger');
	});

	it('breaks duplicate node ids before saving', async () => {
		const duplicated = {
			id: 'wf-existing',
			name: 'Digest',
			nodes: [
				{
					id: 'shared',
					name: 'Start',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [0, 0] as [number, number],
					parameters: {},
				},
				{
					id: 'shared',
					name: 'Process',
					type: 'n8n-nodes-base.set',
					typeVersion: 3.4,
					position: [220, 0] as [number, number],
					parameters: {},
				},
			],
			connections: {},
			settings: { executionOrder: 'v1' as const },
		};
		const { context, filePath } = makeContext({
			source: JSON.stringify(duplicated, null, 2),
			filePath: 'src/workflows/digest.workflow.json',
		});
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: duplicated,
			warnings: [],
			compiler: 'workflow-json',
		});

		await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-existing',
		});

		const saved = vi.mocked(context.workflowService.updateFromWorkflowJSON).mock.calls[0][1];
		const savedIds = saved.nodes.map((n) => n.id);
		expect(savedIds[0]).toBe('shared');
		expect(new Set(savedIds).size).toBe(2);
	});

	it('returns a code-fixable error for malformed WorkflowJSON source files', async () => {
		const source = '{ "name": "Broken", ';
		const { context, filePath } = makeContext({
			source,
			filePath: 'src/workflows/broken.workflow.json',
		});
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: false,
			reason: 'workflow_json_parse_failed',
			editable: true,
			errors: ['Failed to parse workflow JSON: Unexpected end of JSON input'],
			summary: 'Workflow JSON source did not parse.',
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-existing',
		});

		expect(result).toMatchObject({
			success: false,
			filePath,
			sourceHash: hashWorkflowSource(source),
			workflowId: 'wf-existing',
			remediation: {
				category: 'code_fixable',
				shouldEdit: true,
				reason: 'workflow_json_parse_failed',
			},
		});
		expect(result.errors?.[0]).toContain('Failed to parse workflow JSON');
		expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
	});

	it('returns a code-fixable error for incomplete WorkflowJSON source files', async () => {
		const source = JSON.stringify({ name: 'Missing nodes', connections: {} });
		const { context, filePath } = makeContext({
			source,
			filePath: 'src/workflows/incomplete.workflow.json',
		});
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: false,
			reason: 'workflow_json_invalid',
			editable: true,
			errors: ['Workflow JSON must include name, nodes, and connections.'],
			summary: 'Workflow JSON source is missing required workflow fields.',
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-existing',
		});

		expect(result).toMatchObject({
			success: false,
			filePath,
			sourceHash: hashWorkflowSource(source),
			workflowId: 'wf-existing',
			remediation: {
				category: 'code_fixable',
				shouldEdit: true,
				reason: 'workflow_json_invalid',
			},
		});
		expect(result.errors).toEqual(['Workflow JSON must include name, nodes, and connections.']);
		expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
	});

	it('uses the current workspace file hash after source edits', async () => {
		const originalSource = 'old source';
		const editedSource = 'edited source';
		const { context, files, filePath } = makeContext({ source: originalSource });
		files.set(filePath, editedSource);

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});

		expect(result).toMatchObject({
			success: true,
			sourceHash: hashWorkflowSource(editedSource),
		});
		await expect(getWorkflowSourceFileBinding(context, filePath)).resolves.toMatchObject({
			sourceHash: hashWorkflowSource(editedSource),
			workflowId: 'wf-1',
			workflowVersionId: 'v-1',
		});
	});

	it('escalates when the same source build failure repeats for one source file', async () => {
		const { context, filePath } = makeContext({ source: 'a.join()' });
		const failure = workflowSourceBuildFailure(
			"Failed to execute workflow source: Method 'join' is not available.",
		);
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce(failure).mockResolvedValueOnce(failure);

		const tool = createBuildWorkflowTool(context);
		const first = await executeTool<{ success: boolean; errors?: string[] }>(tool, { filePath });
		const second = await executeTool<{ success: boolean; errors?: string[] }>(tool, { filePath });

		expect(first.success).toBe(false);
		expect((first.errors ?? []).join('\n')).not.toContain('You already tried this');
		expect(second.success).toBe(false);
		expect((second.errors ?? []).join('\n')).toContain('You already tried this');
		expect((second.errors ?? []).join('\n')).not.toContain('workflow-sdk-language.md');
	});

	it('rejects obsolete inline build payload fields', () => {
		expect(
			buildWorkflowInputSchema.safeParse({
				filePath: 'src/workflows/main.workflow.ts',
				sourceRef: 'wfsrc_legacy',
			}).success,
		).toBe(false);
		expect(
			buildWorkflowInputSchema.safeParse({
				filePath: 'src/workflows/main.workflow.ts',
				code: 'const workflow = new Workflow()',
			}).success,
		).toBe(false);
		expect(
			buildWorkflowInputSchema.safeParse({
				filePath: 'src/workflows/main.workflow.ts',
				patches: [{ old: 'foo', new: 'bar' }],
			}).success,
		).toBe(false);
	});

	it('rejects structurally invalid source paths at the schema layer', () => {
		expect(buildWorkflowInputSchema.safeParse({ filePath: '../main.workflow.ts' }).success).toBe(
			false,
		);
		expect(buildWorkflowInputSchema.safeParse({ filePath: '~/main.workflow.ts' }).success).toBe(
			false,
		);
		expect(
			buildWorkflowInputSchema.safeParse({ filePath: '/src/../../../etc/passwd' }).success,
		).toBe(false);
		expect(buildWorkflowInputSchema.safeParse({ filePath: 'src\\main.workflow.ts' }).success).toBe(
			false,
		);
	});

	it('accepts absolute paths at the schema layer so the handler can resolve them', () => {
		// Root membership is only checkable at handler time; a schema rejection
		// would surface as a hard AI_InvalidToolInputError instead of a
		// recoverable tool result.
		expect(buildWorkflowInputSchema.safeParse({ filePath: '/tmp/main.workflow.ts' }).success).toBe(
			true,
		);
	});

	it('builds from an absolute path under the workspace root', async () => {
		const source = 'workflow source from workspace';
		const { context, filePath } = makeContext({
			source,
			overrides: { workspaceRoot: '/home/user/workspace' },
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath: `/home/user/workspace/${filePath}`,
			name: 'Daily Weather to Slack',
		});

		// Normalized to the workspace-relative path throughout (binding + output).
		expect(result).toMatchObject({ success: true, filePath, workflowId: 'wf-1' });
		expect(compileWorkflowSource).toHaveBeenCalledWith(context, filePath, source, undefined, {
			engine: 'v1',
		});
	});

	it('builds from an absolute path under the fallback workspace root', async () => {
		const source = 'workflow source from workspace';
		const { context, filePath } = makeContext({
			source,
			overrides: {
				workspaceRoot: '/home/user/workspace',
				fallbackWorkspaceRoot: '/home/daytona/workspace',
			},
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath: `/home/daytona/workspace/${filePath}`,
			name: 'Daily Weather to Slack',
		});

		expect(result).toMatchObject({ success: true, filePath, workflowId: 'wf-1' });
		expect(compileWorkflowSource).toHaveBeenCalledWith(context, filePath, source, undefined, {
			engine: 'v1',
		});
	});

	it('returns a recoverable error for absolute paths outside the workspace root', async () => {
		const { context } = makeContext({
			overrides: { workspaceRoot: '/home/user/workspace' },
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath: '/tmp/main.workflow.ts',
		});

		expect(result).toMatchObject({
			success: false,
			filePath: '/tmp/main.workflow.ts',
			remediation: { category: 'code_fixable', reason: 'invalid_file_path' },
		});
		expect((result.errors ?? []).join('\n')).toContain('workspace-relative path');
	});

	it('returns blocked remediation when the bound workflow no longer exists', async () => {
		const { context, filePath } = makeContext({ source: 'workflow source' });
		vi.mocked(context.workflowService.updateFromWorkflowJSON).mockRejectedValue(
			new WorkflowNotFoundError('wf-deleted'),
		);

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-deleted',
		});

		expect(result).toMatchObject({
			success: false,
			filePath,
			workflowId: 'wf-deleted',
			remediation: {
				category: 'blocked',
				shouldEdit: false,
				reason: 'bound_workflow_not_found',
			},
		});
		expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
	});

	it('returns a structured save failure when preserving existing webhook IDs fails', async () => {
		const { context, filePath } = makeContext({ source: 'workflow source' });
		vi.mocked(ensureWebhookIds).mockRejectedValueOnce(
			new Error('Failed to load existing workflow wf-bound to preserve webhook IDs', {
				cause: new WorkflowNotFoundError('wf-bound'),
			}),
		);

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-bound',
		});

		expect(result).toMatchObject({
			success: false,
			filePath,
			workflowId: 'wf-bound',
			remediation: {
				category: 'blocked',
				shouldEdit: false,
				reason: 'bound_workflow_not_found',
			},
		});
		expect(result.errors?.[0]).toContain('preserve webhook IDs');
		expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
	});

	it('returns blocked remediation when binding to a missing workflow id fails', async () => {
		const { context, filePath } = makeContext({ source: 'workflow source' });
		vi.mocked(context.workflowService.get).mockRejectedValue(
			new WorkflowNotFoundError('wf-deleted'),
		);

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			workflowId: 'wf-deleted',
		});

		expect(result).toMatchObject({
			success: false,
			filePath,
			remediation: {
				category: 'blocked',
				shouldEdit: false,
				reason: 'workflow_id_not_found',
			},
		});
		expect(result.errors?.[0]).toContain('Failed to bind source file');
		expect(result.remediation?.guidance).toContain(
			'Run workflow_builder_build_workflow through call_tool again with the same filePath and omit workflowId',
		);
		expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
		expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
	});

	it('returns blocked remediation when create permission is blocked', async () => {
		const { context, filePath, trackTelemetry } = makeContext({
			overrides: {
				permissions: {
					createWorkflow: 'blocked',
					updateWorkflow: 'always_allow',
				} as InstanceAiContext['permissions'],
			},
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});

		expect(result).toMatchObject({
			success: false,
			filePath,
			remediation: {
				category: 'blocked',
				shouldEdit: false,
				reason: 'permission_blocked',
			},
			errors: ['Action blocked by admin'],
		});
		expect(compileWorkflowSource).not.toHaveBeenCalled();
		expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
		expect(trackTelemetry).toHaveBeenCalledWith(
			'instance_ai_workflow_source_build',
			expect.objectContaining({
				result: 'blocked',
				stage: 'permission',
				file_path: filePath,
				remediation_category: 'blocked',
				remediation_reason: 'permission_blocked',
			}),
		);
	});

	it('routes credential save failures to setup', async () => {
		const { context, filePath } = makeContext({ source: 'workflow source' });
		vi.mocked(context.workflowService.createFromWorkflowJSON).mockRejectedValue(
			new Error('Credential "slackApi" is not accessible'),
		);

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});

		expect(result).toMatchObject({
			success: false,
			filePath,
			remediation: {
				category: 'needs_setup',
				shouldEdit: false,
				reason: 'workflow_save_credential_setup_required',
			},
		});
	});

	it('returns the violations of a save that a policy refused', async () => {
		const { context, filePath } = makeContext({ source: 'workflow source' });
		const violation = {
			kind: 'node-type-unavailable',
			checkId: 'node-type-availability',
			message: 'Node type "n8n-nodes-base.gmailTrigger" is blocked by an instance policy',
			subject: 'n8n-nodes-base.gmailTrigger',
			subjectType: 'nodeType',
			scope: 'instance',
		};
		vi.mocked(context.workflowService.createFromWorkflowJSON).mockRejectedValue(
			Object.assign(new Error('Blocked by policy'), {
				isPolicyRefusal: true,
				violations: [violation],
			}),
		);

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});

		expect(result).toMatchObject({
			success: false,
			remediation: { reason: 'policy_refusal' },
			violations: [violation],
		});
	});

	it('returns no violations for a save failure that is not a policy refusal', async () => {
		const { context, filePath } = makeContext({ source: 'workflow source' });
		vi.mocked(context.workflowService.createFromWorkflowJSON).mockRejectedValue(
			new Error('This instance is read-only'),
		);

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});

		expect(result).not.toHaveProperty('violations');
	});

	it('blocks read-only save failures', async () => {
		const { context, filePath } = makeContext({ source: 'workflow source' });
		vi.mocked(context.workflowService.createFromWorkflowJSON).mockRejectedValue(
			new Error('This instance is read-only'),
		);

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});

		expect(result).toMatchObject({
			success: false,
			filePath,
			remediation: {
				category: 'blocked',
				shouldEdit: false,
				reason: 'workflow_save_permission_blocked',
			},
		});
	});

	it('blocks an edit outside the thread project before compile, approval, and save', async () => {
		const { context, filePath, trackTelemetry } = makeContext({
			overrides: {
				permissions: {
					createWorkflow: 'always_allow',
					updateWorkflow: 'require_approval',
				} as InstanceAiContext['permissions'],
				assertInThreadProject: vi.fn().mockRejectedValue(new OutsideThreadProjectError()),
			},
		});
		const suspend = vi.fn();

		const result = await executeTool<BuildToolOutput>(
			createBuildWorkflowTool(context),
			{ filePath, workflowId: 'wf-other' },
			{ suspend },
		);

		expect(context.assertInThreadProject).toHaveBeenCalledWith({
			kind: 'workflow',
			id: 'wf-other',
		});
		expect(result).toMatchObject({
			success: false,
			filePath,
			workflowId: 'wf-other',
			errors: [new OutsideThreadProjectError().message],
			remediation: {
				category: 'blocked',
				shouldEdit: false,
				reason: 'workflow_outside_thread_project',
			},
		});
		expect(suspend).not.toHaveBeenCalled();
		expect(compileWorkflowSource).not.toHaveBeenCalled();
		expect(context.workflowService.updateFromWorkflowJSON).not.toHaveBeenCalled();
		await expect(getWorkflowSourceFileBinding(context, filePath)).resolves.toBeUndefined();
		expect(trackTelemetry).toHaveBeenCalledWith(
			'instance_ai_workflow_source_build',
			expect.objectContaining({ result: 'blocked', stage: 'permission' }),
		);
	});

	it.each([false, true])('tracks only enabled triggers (disabled=%s)', async (disabled) => {
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: {
				...structuredClone(generatedWorkflow),
				nodes: [
					...structuredClone(generatedWorkflow.nodes),
					{
						id: 'schedule-1',
						name: 'Schedule',
						disabled,
						type: 'n8n-nodes-base.scheduleTrigger',
						typeVersion: 1,
						position: [0, 100],
						parameters: {},
					},
				],
			},
			warnings: [],
			compiler: 'sandbox-tsx',
		});
		const reportBuildOutcome = vi.fn<
			(outcome: WorkflowBuildOutcome) => Promise<{ type: 'verify'; workflowId: string }>
		>(async () => await Promise.resolve({ type: 'verify', workflowId: 'wf-1' }));
		const onBuildOutcome = vi.fn<(outcome: WorkflowBuildOutcome) => void>();
		const { context, filePath } = makeContext({
			overrides: {
				workflowBuildContext: {
					threadId: 'thread-1',
					runId: 'run-1',
					taskId: 'task-1',
					workItemId: 'wi-triggers',
					workflowTaskService: { reportBuildOutcome } as unknown as NonNullable<
						InstanceAiContext['workflowBuildContext']
					>['workflowTaskService'],
					onBuildOutcome,
				},
			},
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});

		expect(result).toMatchObject({
			success: true,
			workflowId: 'wf-1',
			workItemId: 'wi-triggers',
		});
		const storedOutcome = onBuildOutcome.mock.calls[0]?.[0] as WorkflowBuildOutcome | undefined;
		expect(storedOutcome).toMatchObject({
			workItemId: 'wi-triggers',
			taskId: 'task-1',
			sourceFilePath: filePath,
			verificationProgress: disabled ? undefined : {},
		});
		expect(storedOutcome?.triggerNodes?.some((trigger) => trigger.nodeName === 'Schedule')).toBe(
			!disabled,
		);
		expect(storedOutcome).not.toHaveProperty('sourceArtifact');

		const reportedOutcome = reportBuildOutcome.mock.calls[0]?.[0] as
			| WorkflowBuildOutcome
			| undefined;
		expect(reportedOutcome).toMatchObject({
			workItemId: 'wi-triggers',
			sourceFilePath: filePath,
		});
		expect(reportedOutcome).not.toHaveProperty('sourceArtifact');
	});

	it('routes source-declared node outputs through the simulation plan', async () => {
		const onBuildOutcome = vi.fn<(outcome: WorkflowBuildOutcome) => void>();
		const reportBuildOutcome = vi.fn(async () => await Promise.resolve(null));
		const rainyOutput = [
			{
				daily: {
					time: ['2026-06-23'],
					precipitation_sum: [6.4],
					precipitation_probability_max: [85],
				},
			},
		];
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: {
				...structuredClone(generatedWorkflow),
				nodes: [
					...structuredClone(generatedWorkflow.nodes),
					{
						id: 'weather-1',
						name: 'Get Berlin Weather',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 4.4,
						position: [240, 0],
						parameters: { method: 'GET', url: 'https://api.open-meteo.com/v1/forecast' },
					},
				],
			},
			declaredOutputFixtures: { 'Get Berlin Weather': rainyOutput },
			warnings: [],
			compiler: 'sandbox-tsx',
		});
		const { context, filePath } = makeContext({
			overrides: {
				workflowBuildContext: {
					threadId: 'thread-1',
					runId: 'run-1',
					taskId: 'task-1',
					workItemId: 'wi-1',
					workflowTaskService: { reportBuildOutcome } as unknown as NonNullable<
						InstanceAiContext['workflowBuildContext']
					>['workflowTaskService'],
					onBuildOutcome,
				},
			},
		});

		await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), { filePath });

		const outcome = onBuildOutcome.mock.calls[0]?.[0] as WorkflowBuildOutcome | undefined;
		expect(outcome?.nodeSimulationPlan).toContainEqual({
			nodeName: 'Get Berlin Weather',
			verdict: 'simulate',
			reason: 'Source declares verification output for this node',
			confidence: 'high',
			source: 'deterministic',
		});
		expect(outcome?.simulationFixtures).toEqual({ 'Get Berlin Weather': rainyOutput });
		expect(outcome?.verificationPinData).toBeUndefined();
	});

	it('warns when a chat-model node uses a provider without a stored credential while another LLM credential exists', async () => {
		const { context, filePath } = makeContext({ source: 'workflow source' });
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: {
				name: 'Generated workflow',
				nodes: [
					{
						id: 'model-1',
						name: 'OpenAI Chat Model',
						type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
						typeVersion: 1,
						position: [0, 0] as [number, number],
						parameters: {},
					},
				],
				connections: {},
			},
			warnings: [],
			compiler: 'sandbox-tsx',
		});
		vi.mocked(buildCredentialMap).mockResolvedValueOnce(
			new Map([
				['googlePalmApi', [{ id: 'g1', name: 'Google Gemini account', type: 'googlePalmApi' }]],
			]),
		);

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});

		expect(result.success).toBe(true);
		const warningText = (result.warnings ?? []).join('\n');
		expect(warningText).toContain('[chat_model_provider_mismatch]');
		expect(warningText).toContain('"Google Gemini account" (googlePalmApi, id: g1)');
	});

	it('does not warn about the provider when the resolver attached the n8n Connect managed credential', async () => {
		const { context, filePath } = makeContext({ source: 'workflow source' });
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: {
				name: 'Generated workflow',
				nodes: [
					{
						id: 'model-1',
						name: 'OpenAI Chat Model',
						type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
						typeVersion: 1,
						position: [0, 0] as [number, number],
						parameters: {},
					},
				],
				connections: {},
			},
			warnings: [],
			compiler: 'sandbox-tsx',
		});
		vi.mocked(buildCredentialMap).mockResolvedValueOnce(
			new Map([
				['googlePalmApi', [{ id: 'g1', name: 'Google Gemini account', type: 'googlePalmApi' }]],
			]),
		);
		vi.mocked(resolveCredentials).mockResolvedValueOnce({
			mockedNodeNames: ['OpenAI Chat Model'],
			mockedCredentialTypes: [],
			mockedCredentialsByNode: {},
			heldForNewCredentialTypes: [],
			resolvedCredentialsByNode: {
				'OpenAI Chat Model': [
					{ type: 'openAiApi', id: null, name: 'Gateway credits', __aiGatewayManaged: true },
				],
			},
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});

		expect(result.success).toBe(true);
		expect((result.warnings ?? []).join('\n')).not.toContain('chat_model_provider_mismatch');
	});

	it('passes Gateway credits rejections to the credential resolution note', async () => {
		const { context, filePath } = makeContext({ source: 'workflow source' });
		const gatewayRejectionsByNode = { 'Analyze image': 'image.analyze not supported' };
		vi.mocked(resolveCredentials).mockResolvedValueOnce({
			mockedNodeNames: [],
			mockedCredentialTypes: [],
			mockedCredentialsByNode: {},
			heldForNewCredentialTypes: [],
			resolvedCredentialsByNode: {},
			gatewayRejectionsByNode,
		});

		await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), { filePath });

		expect(buildCredentialResolutionNote).toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			expect.objectContaining({ gatewayRejectionsByNode }),
		);
	});

	it('passes the managed-OAuth auth switches of the last build to the next build', async () => {
		const { context, filePath } = makeContext({ source: 'workflow source' });
		const priorSwitches = { Notion: {} };
		await saveWorkflowSourceFileBinding(context, { filePath, managedAuthSwitches: priorSwitches });
		const managedAuthSwitches = { Notion: { authentication: 'apiKey' } };
		vi.mocked(resolveCredentials).mockResolvedValueOnce({
			mockedNodeNames: [],
			mockedCredentialTypes: [],
			mockedCredentialsByNode: {},
			heldForNewCredentialTypes: [],
			resolvedCredentialsByNode: {},
			managedAuthSwitches,
		});

		await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), { filePath });

		expect(vi.mocked(resolveCredentials).mock.lastCall?.[7]).toEqual(priorSwitches);
		await expect(getWorkflowSourceFileBinding(context, filePath)).resolves.toMatchObject({
			managedAuthSwitches,
		});
	});

	it('skips supplemental diagnostics on a sandbox failure', async () => {
		const { context, filePath } = makeContext({});
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: false,
			reason: 'workflow_source_sandbox_unavailable',
			editable: false,
			errors: ['Sandbox unavailable'],
			summary: 'Sandbox unavailable',
		});
		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});
		expect(result.success).toBe(false);
		expect(result.errors).toEqual(['Sandbox unavailable']);
		expect(appendWorkflowSourceDiagnostics).not.toHaveBeenCalled();
	});

	it('returns source file metadata and compiler findings on validation failures', async () => {
		const { context, filePath } = makeContext({ source: 'invalid source' });
		vi.mocked(appendWorkflowSourceDiagnostics).mockImplementationOnce(
			async (_context, _path, errors) =>
				await Promise.resolve([
					...errors,
					'[TS2322] src/workflows/main.workflow.ts:4:1: Type mismatch',
				]),
		);
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: { name: 'Generated workflow', nodes: [], connections: {} },
			warnings: [{ code: 'UNKNOWN_CONFIG_KEY', message: 'Unknown config key "recipient"' }],
			compiler: 'sandbox-tsx',
		});
		vi.mocked(partitionWarnings).mockReturnValueOnce({
			blocking: [{ code: 'UNKNOWN_CONFIG_KEY', message: 'Unknown config key "recipient"' }],
			informational: [],
		});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});

		expect(result).toMatchObject({
			success: false,
			filePath,
			sourceHash: hashWorkflowSource('invalid source'),
			remediation: {
				category: 'code_fixable',
				shouldEdit: true,
				reason: 'workflow_source_validation_failed',
			},
			errors: [
				'[UNKNOWN_CONFIG_KEY]: Unknown config key "recipient"',
				'[TS2322] src/workflows/main.workflow.ts:4:1: Type mismatch',
			],
		});
		expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
	});

	it('returns a wrapped mock output that only the host SDK reports', async () => {
		const { context, filePath } = makeContext({});
		const authored = workflow('wf-1', 'Mocks').add(
			trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Start' } }).to(
				node({
					type: 'n8n-nodes-base.httpRequest',
					version: 4.3,
					config: {
						name: 'Fetch Orders',
						parameters: { url: 'https://example.com' },
						output: [{ json: { orderId: 'ord_1' } }],
					},
				}),
			),
		);
		const compiledJson = authored.toJSON({ tidyUp: true });
		// The published SDK in the sandbox reported nothing; the host check adds the finding.
		vi.mocked(compileWorkflowSource).mockResolvedValueOnce({
			success: true,
			workflow: compiledJson,
			warnings: collectHostSdkValidatorWarnings(
				compiledJson,
				authored.generatePinData().toJSON().pinData,
				[],
			),
			compiler: 'sandbox-tsx',
		});
		const actualWarnings = await vi.importActual<typeof import('../workflow-validation-warnings')>(
			'../workflow-validation-warnings',
		);
		vi.mocked(partitionWarnings).mockImplementationOnce(actualWarnings.partitionWarnings);

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});

		expect(result).toMatchObject({
			success: false,
			remediation: { reason: 'workflow_source_validation_failed' },
		});
		expect(result.errors).toEqual([
			expect.stringMatching(
				/^\[MOCK_OUTPUT_JSON_ENVELOPE\] \(Fetch Orders\): Node 'Fetch Orders' wraps/,
			),
		]);
		expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
	});

	it('returns chat-model validation errors without supplemental source diagnostics', async () => {
		const { context, filePath } = makeContext({});
		vi.mocked(partitionWarnings)
			.mockReturnValueOnce({ blocking: [], informational: [] })
			.mockReturnValueOnce({
				blocking: [
					{
						code: 'chat_model_validation',
						nodeName: 'Chat Model',
						message: 'The credential cannot use this model.',
						severity: 'error',
					},
				],
				informational: [],
			});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
		});

		expect(result).toMatchObject({
			success: false,
			errors: ['[chat_model_validation] (Chat Model): The credential cannot use this model.'],
			remediation: { reason: 'chat_model_validation_failed' },
		});
		expect(appendWorkflowSourceDiagnostics).not.toHaveBeenCalled();
		expect(context.workflowService.createFromWorkflowJSON).not.toHaveBeenCalled();
	});

	it('keeps repeated validation-error escalation stable when diagnostics are unavailable', async () => {
		const { context, filePath } = makeContext({ source: 'workflow source' });
		const validationResult = {
			success: true as const,
			workflow: { name: 'Generated workflow', nodes: [], connections: {} },
			warnings: [{ code: 'UNKNOWN_CONFIG_KEY', message: 'Unknown config key "recipient"' }],
			compiler: 'sandbox-tsx' as const,
		};
		const partitionedWarnings = {
			blocking: [{ code: 'UNKNOWN_CONFIG_KEY', message: 'Unknown config key "recipient"' }],
			informational: [],
		};
		vi.mocked(compileWorkflowSource)
			.mockResolvedValueOnce(validationResult)
			.mockResolvedValueOnce(validationResult);
		vi.mocked(partitionWarnings)
			.mockReturnValueOnce(partitionedWarnings)
			.mockReturnValueOnce(partitionedWarnings);

		vi.mocked(appendWorkflowSourceDiagnostics).mockImplementationOnce(
			async (_context, _filePath, errors) =>
				await Promise.resolve([...errors, '[TS2322] src/main.ts:1:1: Type mismatch']),
		);
		const tool = createBuildWorkflowTool(context);

		await executeTool<{ success: boolean; errors?: string[] }>(tool, { filePath });
		const second = await executeTool<{ success: boolean; errors?: string[] }>(tool, { filePath });
		const errorText = (second.errors ?? []).join('\n');
		expect(errorText).toContain('You already tried this');
		expect(errorText).not.toContain('workflow-sdk-language.md');
		expect(errorText).not.toContain('Code node');
	});

	it('adds HTTP raw-body guidance to repeated specifyBody validation errors', async () => {
		const { context, filePath } = makeContext({ source: 'workflow source' });
		const validationResult = {
			success: true as const,
			workflow: { name: 'Generated workflow', nodes: [], connections: {} },
			warnings: [
				{
					code: 'INVALID_PARAMETER',
					nodeName: 'HTTP Request',
					message:
						'Node "EWS FindItem": parameters.specifyBody: This field is only allowed when one of: (sendBody=true, contentType="json") or (sendBody=true, contentType="form-urlencoded")',
				},
			],
			compiler: 'sandbox-tsx' as const,
		};
		const partitionedWarnings = {
			blocking: validationResult.warnings,
			informational: [],
		};
		vi.mocked(compileWorkflowSource)
			.mockResolvedValueOnce(validationResult)
			.mockResolvedValueOnce(validationResult);
		vi.mocked(partitionWarnings)
			.mockReturnValueOnce(partitionedWarnings)
			.mockReturnValueOnce(partitionedWarnings);

		const tool = createBuildWorkflowTool(context);

		await executeTool<{ success: boolean; errors?: string[] }>(tool, { filePath });
		const second = await executeTool<{ success: boolean; errors?: string[] }>(tool, { filePath });
		const errorText = (second.errors ?? []).join('\n');
		expect(errorText).toContain('contentType="raw"');
		expect(errorText).toContain('omit specifyBody');
		expect(errorText).toContain('rawContentType');
		expect(errorText).not.toContain('workflow-sdk-language.md');
	});

	it('gives each workflow source file in a run its own work item', async () => {
		// Storage keeps the latest outcome per work item.
		const latestOutcomes = new Map<string, WorkflowBuildOutcome>();
		const reportBuildOutcome = vi.fn(async (outcome: WorkflowBuildOutcome) => {
			latestOutcomes.set(outcome.workItemId, outcome);
			return await Promise.resolve({ type: 'verify', workflowId: outcome.workflowId ?? '' });
		});
		const { context, filePath } = makeContext({
			overrides: {
				workflowBuildContext: {
					threadId: 'thread-1',
					runId: 'run-1',
					taskId: 'task-1',
					workItemId: 'wi-run',
					workflowTaskService: { reportBuildOutcome } as unknown as NonNullable<
						InstanceAiContext['workflowBuildContext']
					>['workflowTaskService'],
				},
			},
		});
		const tool = createBuildWorkflowTool(context);

		const first = await executeTool<BuildToolOutput>(tool, { filePath });
		vi.mocked(context.workflowService.createFromWorkflowJSON).mockResolvedValueOnce({
			id: 'wf-2',
			versionId: 'v-2',
			checksum: 'checksum-2',
		} as WorkflowDetail);
		const second = await executeTool<BuildToolOutput>(tool, {
			filePath: 'src/workflows/second.workflow.ts',
			sourceCode: 'second workflow source',
		});
		expect(first).toMatchObject({ success: true, workflowId: 'wf-1', workItemId: 'wi-run' });
		expect(second).toMatchObject({ success: true, workflowId: 'wf-2' });
		expect(second.workItemId).toMatch(/^wi_/);
		expect(latestOutcomes.get(second.workItemId ?? '')?.workflowId).toBe('wf-2');
		// Building the second workflow must not replace the first one's outcome.
		expect(latestOutcomes.get('wi-run')?.workflowId).toBe('wf-1');

		const firstAgain = await executeTool<BuildToolOutput>(tool, { filePath });
		expect(firstAgain).toMatchObject({ success: true, workflowId: 'wf-1', workItemId: 'wi-run' });
	});

	it('keeps an explicit work item for later builds of the same file that omit it', async () => {
		const { context, filePath } = makeContext({
			overrides: {
				workflowBuildContext: {
					threadId: 'thread-1',
					runId: 'run-1',
					taskId: 'task-1',
					workItemId: 'wi-run',
				},
			},
		});
		const tool = createBuildWorkflowTool(context);

		const explicit = await executeTool<BuildToolOutput>(tool, { filePath, workItemId: 'wi-old' });
		const omitted = await executeTool<BuildToolOutput>(tool, { filePath });

		expect(explicit).toMatchObject({ success: true, workItemId: 'wi-old' });
		expect(omitted).toMatchObject({ success: true, workItemId: 'wi-old' });
	});

	it('uses workflowBuildContext work item as the repeat-failure key', async () => {
		const workflowBuildContext = {
			threadId: 'thread-1',
			runId: 'run-1',
			taskId: 'task-1',
			workItemId: 'wi-1',
		};
		const { context, filePath } = makeContext({ overrides: { workflowBuildContext } });

		const failure = workflowSourceBuildFailure(
			"Failed to execute workflow source: Method 'join' is not available.",
		);
		vi.mocked(compileWorkflowSource)
			.mockResolvedValueOnce(failure)
			.mockResolvedValueOnce(failure)
			.mockResolvedValueOnce(failure);

		const tool = createBuildWorkflowTool(context);
		await executeTool<{ success: boolean; errors?: string[] }>(tool, { filePath });
		// Each run gets a new build context.
		context.workflowBuildContext = { ...workflowBuildContext, runId: 'run-2', workItemId: 'wi-2' };
		const firstForSecondWorkItem = await executeTool<{ success: boolean; errors?: string[] }>(
			tool,
			{ filePath },
		);
		const repeatForSecondWorkItem = await executeTool<{ success: boolean; errors?: string[] }>(
			tool,
			{ filePath },
		);

		expect((firstForSecondWorkItem.errors ?? []).join('\n')).not.toContain(
			'You already tried this',
		);
		expect((repeatForSecondWorkItem.errors ?? []).join('\n')).toContain('You already tried this');
	});

	it('does not share repeat-failure history between main and supporting workflows', async () => {
		const { context, filePath } = makeContext({
			overrides: {
				workflowBuildContext: {
					threadId: 'thread-1',
					runId: 'run-1',
					taskId: 'task-1',
					workItemId: 'wi-main',
				},
			},
		});

		const failure = workflowSourceBuildFailure(
			"Failed to execute workflow source: Method 'join' is not available.",
		);
		vi.mocked(compileWorkflowSource)
			.mockResolvedValueOnce(failure)
			.mockResolvedValueOnce(failure)
			.mockResolvedValueOnce(failure);

		const tool = createBuildWorkflowTool(context);
		await executeTool<{ success: boolean; errors?: string[] }>(tool, { filePath });
		const firstSupportingAttempt = await executeTool<{ success: boolean; errors?: string[] }>(
			tool,
			{ filePath, isSupportingWorkflow: true, name: 'Support workflow' },
		);
		const repeatSupportingAttempt = await executeTool<{ success: boolean; errors?: string[] }>(
			tool,
			{ filePath, isSupportingWorkflow: true, name: 'Support workflow' },
		);

		expect((firstSupportingAttempt.errors ?? []).join('\n')).not.toContain(
			'You already tried this',
		);
		expect((repeatSupportingAttempt.errors ?? []).join('\n')).toContain('You already tried this');
	});
});

describe('autoImportMissingSdkSymbols', () => {
	it('adds missing symbols to an existing SDK import', () => {
		const source =
			"import {\n  workflow,\n  node,\n} from '@n8n/workflow-sdk';\n\nexport default workflow('id', 'n');";
		const result = autoImportMissingSdkSymbols(source, [
			'ReferenceError: expr is not defined',
			'nodeJson is not defined',
		]);

		expect(result?.symbols.sort()).toEqual(['expr', 'nodeJson']);
		expect(result?.source).toContain('expr,');
		expect(result?.source).toContain('nodeJson,');
		expect(result?.source).toContain('workflow,');
	});

	it('prepends an import when none exists', () => {
		const result = autoImportMissingSdkSymbols('export default workflow();', [
			'workflow is not defined',
		]);

		expect(result?.source.startsWith("import { workflow } from '@n8n/workflow-sdk';")).toBe(true);
	});

	it('ignores unknown symbols and unrelated errors', () => {
		expect(
			autoImportMissingSdkSymbols('code', ['myHelper is not defined', 'Unexpected token']),
		).toBeUndefined();
	});
});

describe('auto-import recovery on compile failure', () => {
	beforeEach(async () => {
		vi.clearAllMocks();
		vi.mocked(appendWorkflowSourceDiagnostics).mockImplementation(
			async (_context, _filePath, errors) => await Promise.resolve(errors),
		);
		// Real classifier: guards that auto_imported_sdk_symbols stays informational.
		const actual = await vi.importActual<{ partitionWarnings: typeof partitionWarnings }>(
			'../workflow-validation-warnings',
		);
		vi.mocked(partitionWarnings).mockImplementation(actual.partitionWarnings);
		vi.mocked(analyzeWorkflow).mockResolvedValue([]);
	});

	it('injects missing SDK imports, persists the corrected source, and retries once', async () => {
		const source = "export default workflow('id', 'n').add(t).to(s);";
		const { context, files, filePath } = makeContext({ source });

		vi.mocked(compileWorkflowSource)
			.mockResolvedValueOnce(workflowSourceBuildFailure('ReferenceError: expr is not defined'))
			.mockResolvedValueOnce({
				success: true,
				workflow: structuredClone(generatedWorkflow),
				warnings: [],
				compiler: 'sandbox-tsx',
			});

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			name: 'Recovered Workflow',
		});

		expect(result.success).toBe(true);
		// Corrected source persisted so later edits/repairs see it.
		const persisted = files.get(filePath);
		expect(persisted).toContain("import { expr } from '@n8n/workflow-sdk';");
		expect(result.sourceHash).toBe(hashWorkflowSource(persisted!));
		// The model is told what was fixed.
		expect(result.warnings?.join('\n')).toContain(
			'Auto-added missing @n8n/workflow-sdk import(s): expr',
		);
		expect(compileWorkflowSource).toHaveBeenCalledTimes(2);
		expect(appendWorkflowSourceDiagnostics).not.toHaveBeenCalled();
	});

	it('returns the retried errors when the recovery retry still fails', async () => {
		const source = "export default workflow('id', 'n').add(t).to(s);";
		const { context, files, filePath } = makeContext({ source });

		vi.mocked(compileWorkflowSource)
			.mockResolvedValueOnce(workflowSourceBuildFailure('ReferenceError: expr is not defined'))
			.mockResolvedValueOnce(workflowSourceBuildFailure("Cannot find name 'unrelated'"));
		vi.mocked(appendWorkflowSourceDiagnostics).mockImplementationOnce(
			async (_context, path, errors) => {
				await Promise.resolve();
				expect(files.get(path)).toContain("import { expr } from '@n8n/workflow-sdk';");
				expect(errors).toEqual(["Cannot find name 'unrelated'"]);
				return [
					...errors,
					'[TS2304] src/workflows/main.workflow.ts:2:1: Cannot find name unrelated',
				];
			},
		);

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			name: 'Still Broken Workflow',
		});

		expect(result.success).toBe(false);
		// Errors describe the persisted (import-injected) file, not the original source.
		expect(result.errors?.join('\n')).toContain("Cannot find name 'unrelated'");
		expect(result.errors?.join('\n')).not.toContain('expr is not defined');
		expect(result.errors?.join('\n')).toContain('[TS2304]');
		expect(appendWorkflowSourceDiagnostics).toHaveBeenCalledTimes(1);
		expect(files.get(filePath)).toContain("import { expr } from '@n8n/workflow-sdk';");
		expect(compileWorkflowSource).toHaveBeenCalledTimes(2);
	});

	it('falls through to the original error when recovery does not apply', async () => {
		const source = "export default workflow('id', 'n');";
		const { context, filePath } = makeContext({ source });

		vi.mocked(compileWorkflowSource).mockResolvedValue(
			workflowSourceBuildFailure('Unexpected token'),
		);

		const result = await executeTool<BuildToolOutput>(createBuildWorkflowTool(context), {
			filePath,
			name: 'Broken Workflow',
		});

		expect(result.success).toBe(false);
		expect(result.errors?.join('\n')).toContain('Unexpected token');
		expect(compileWorkflowSource).toHaveBeenCalledTimes(1);
	});
});

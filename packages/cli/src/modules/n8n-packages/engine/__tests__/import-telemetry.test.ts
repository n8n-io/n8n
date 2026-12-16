import type { EventService } from '@n8n/backend-services';
import type { OperationContext, WorkflowEntity } from '@n8n/db';
import type { SecurityContext } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import type { RelayEventMap } from '@/events/maps/relay.event-map';

import type { CredentialApplyResult } from '../../entities/credential/credential.types';
import type { PersistedAgentOutcome } from '../../entities/agent/agent-import.types';
import type { DataTableImportRequest } from '../../entities/data-table/data-table.types';
import type { PersistedWorkflowOutcome } from '../../entities/workflow/workflow-import.types';
import type {
	ImportContext,
	RemovedFolderSummary,
	RemovedWorkflowSummary,
	ResolvedImportPackageRequest,
} from '../../n8n-packages.types';
import type { PackageManifest } from '../../spec/manifest.schema';
import type { PackageCredentialRequirement } from '../../spec/requirements.schema';
import type { ImportContentResult } from '../import-orchestrator';
import { emitPackageImportedEvent, type PackageImportScope } from '../import-telemetry';

const outcome = (
	id: string,
	sourceWorkflowId: string,
	status: PersistedWorkflowOutcome['status'],
): PersistedWorkflowOutcome => {
	const workflow = mock<WorkflowEntity>({ id });
	return status === 'skipped'
		? { status, sourceWorkflowId, workflow }
		: { status, sourceWorkflowId, workflow, item: mock() };
};

const requirement = (id: string): PackageCredentialRequirement => ({
	id,
	name: id,
	type: 'githubApi',
	usedBy: [{ kind: 'workflow', id: 'ignored' }],
});

const scope = (input: {
	projectId: string;
	folderId?: string | null;
	outcomes: PersistedWorkflowOutcome[];
	agents?: PersistedAgentOutcome[];
	removedWorkflows?: RemovedWorkflowSummary[];
	removedFolders?: RemovedFolderSummary[];
	credentialResult: CredentialApplyResult;
	requirements?: PackageCredentialRequirement[];
	dataTable?: { matched: number; created: number; updated?: number; requirements: number };
	variables?: {
		matched: number;
		missing: number;
		requirements: number;
		createdWithValue?: number;
		stubbed?: number;
		existing?: number;
		overwritten?: number;
	};
	/** Tag ids per resolution bucket; the same id may recur across scopes. */
	tags?: {
		matched?: string[];
		created?: string[];
		renamed?: string[];
		reconciled?: string[];
		skipped?: string[];
		requirementIds?: string[];
	};
}): PackageImportScope => {
	const context: ImportContext = {
		user: mock(),
		projectId: input.projectId,
		folderId: input.folderId ?? null,
		publicApi: false,
	};
	const dt = input.dataTable ?? { matched: 0, created: 0, requirements: 0 };
	const vars = input.variables ?? { matched: 0, missing: 0, requirements: 0 };
	const missingVariableNames = Array.from({ length: vars.missing }, (_, i) => `missing-var-${i}`);
	const [createdCount, stubbedCount] = [vars.createdWithValue ?? 0, vars.stubbed ?? 0];
	const createdVariableNames = missingVariableNames.slice(0, createdCount);
	const stubbedVariableNames = missingVariableNames.slice(
		createdCount,
		createdCount + stubbedCount,
	);
	const existingVariableNames = missingVariableNames.slice(
		createdCount + stubbedCount,
		createdCount + stubbedCount + (vars.existing ?? 0),
	);
	const overwrittenVariableNames = Array.from(
		{ length: vars.overwritten ?? 0 },
		(_, i) => `overwritten-var-${i}`,
	);
	const tags = input.tags ?? {};
	const toTagRefs = (ids: string[] = []) => ids.map((id) => ({ id, name: `name-of-${id}` }));
	const imported: ImportContentResult = {
		agentOutcomes: input.agents ?? [],
		workflowOutcomes: input.outcomes,
		removedWorkflows: input.removedWorkflows ?? [],
		removedFolders: input.removedFolders ?? [],
		folderSummaries: [],
		bindings: { agents: new Map(), workflows: new Map(), credentials: new Map() },
		credentialResult: input.credentialResult,
		dataTablePlan: {
			creations: new Array(dt.created),
			updates: new Array(dt.updated ?? 0),
			columnAlignments: [],
			matched: [],
			failures: [],
			matchedCount: dt.matched,
		},
		variablePlan: {
			matched: [
				...Array.from({ length: vars.matched }, (_, i) => `matched-var-${i}`),
				...overwrittenVariableNames,
			].map((name) => ({ name, scopes: ['global'] })),
			missing: missingVariableNames.map((name) => ({ name })),
			creations: [...createdVariableNames, ...stubbedVariableNames, ...existingVariableNames].map(
				(name) => ({ name }),
			),
			conflicts: overwrittenVariableNames.map((name) => ({ name })),
			overwrites: overwrittenVariableNames.map((name) => ({
				variableId: `id-of-${name}`,
				name,
				value: 'from-package',
			})),
		},
		variableResult: {
			created: createdVariableNames,
			stubbed: stubbedVariableNames,
			skippedExisting: existingVariableNames,
			updated: overwrittenVariableNames,
		},
		tagPlan: {
			matched: toTagRefs(tags.matched),
			creations: toTagRefs(tags.created),
			renames: (tags.renamed ?? []).map((id) => ({ id, from: 'old', to: `name-of-${id}` })),
			reconciles: (tags.reconciled ?? []).map((id) => ({
				id,
				name: `name-of-${id}`,
				oldId: `old-${id}`,
			})),
			dropped: toTagRefs(tags.skipped),
			failures: [],
		},
	};
	return {
		context,
		imported,
		credentialRequest: {
			requirements: input.requirements,
			matchingMode: 'id-only',
			missingMode: 'create-stub',
			credentialBindings: undefined,
			conflictPolicy: 'overwrite',
			updateScope: { projectIds: new Set([context.projectId]) },
		},
		dataTableRequest: mock<DataTableImportRequest>({
			requirements: dt.requirements === 0 ? undefined : new Array(dt.requirements),
		}),
		variableRequest: {
			requirements: vars.requirements === 0 ? undefined : new Array(vars.requirements),
			missingMode: 'do-nothing',
			conflictPolicy: 'keep-existing',
		},
		tagRequest: {
			requirements: (tags.requirementIds ?? []).map((id) => ({
				id,
				name: `name-of-${id}`,
				usedBy: [{ kind: 'workflow', id: 'ignored' }],
			})),
			missingMode: 'create',
			conflictPolicy: 'skip',
		},
	};
};

const request = mock<ResolvedImportPackageRequest>({
	user: mock(),
	conflictPolicy: 'new-version',
	idPolicy: 'source',
	credentialMatchingMode: 'id-only',
	credentialMissingMode: 'create-stub',
	credentialConflictPolicy: 'overwrite',
	publishingPolicy: 'preserve-published-state',
	folderConflictPolicy: 'overwrite',
	variableMissingMode: 'create-stub',
	variableConflictPolicy: 'overwrite',
	variableParentPolicy: 'global',
	missingNodeTypeMode: 'fail',
	tagMissingMode: 'create',
	tagConflictPolicy: 'rename',
});

const manifest = mock<PackageManifest>({ sourceId: 'src-1', packageFormatVersion: '1' });

function lastImportedPayload(
	eventService: ReturnType<typeof mock<EventService>>,
): RelayEventMap['n8n-package-imported'] {
	expect(eventService.emit).toHaveBeenCalledTimes(1);
	const [eventName, payload] = eventService.emit.mock.calls[0];
	expect(eventName).toBe('n8n-package-imported');
	return payload as RelayEventMap['n8n-package-imported'];
}

describe('emitPackageImportedEvent', () => {
	it('counts a credential once when a later scope shares the one that an earlier scope created', () => {
		const eventService = mock<EventService>();
		const credentialResult = (stubbed: string[]) => ({
			bindings: new Map([['credA', 'shared-a']]),
			matched: [],
			stubbed,
			seeded: [],
			incomplete: [],
			updated: [],
		});

		emitPackageImportedEvent(eventService, {
			request,
			manifest,
			scopes: [
				scope({
					projectId: 'P1',
					outcomes: [],
					credentialResult: credentialResult(['credA']),
					requirements: [requirement('credA')],
				}),
				scope({
					projectId: 'P2',
					outcomes: [],
					credentialResult: credentialResult(['credA']),
					requirements: [requirement('credA')],
				}),
			],
		});

		const payload = lastImportedPayload(eventService);
		expect(payload.credentialIds.created).toEqual(['shared-a']);
	});

	it('aggregates counts, project ids and credential ids across every scope', () => {
		const eventService = mock<EventService>();

		emitPackageImportedEvent(eventService, {
			request,
			manifest,
			scopes: [
				scope({
					projectId: 'P1',
					folderId: 'F1',
					outcomes: [outcome('wf1', 'WF1', 'created'), outcome('wf2', 'WF2', 'skipped')],
					agents: [
						mock<PersistedAgentOutcome>({
							status: 'created',
							sourceAgentId: 'WF1',
							agent: mock({ id: 'agent1' }),
						}),
						mock<PersistedAgentOutcome>({
							status: 'skipped',
							sourceAgentId: 'WF2',
							agent: mock({ id: 'agent2' }),
						}),
					],
					credentialResult: {
						bindings: new Map([['credA', 'target-a']]),
						matched: ['credA'],
						stubbed: [],
						seeded: [],
						incomplete: [],
						updated: [],
					},
					requirements: [requirement('credA')],
					dataTable: { matched: 1, created: 0, updated: 1, requirements: 2 },
					variables: { matched: 1, missing: 0, requirements: 1 },
					tags: { matched: ['T1'], created: ['T2'], requirementIds: ['T1', 'T2'] },
				}),
				scope({
					projectId: 'P2',
					outcomes: [outcome('wf3', 'WF3', 'updated')],
					agents: [
						mock<PersistedAgentOutcome>({
							status: 'updated',
							sourceAgentId: 'WF3',
							agent: mock({ id: 'agent3' }),
						}),
					],
					credentialResult: {
						bindings: new Map([
							['credB', 'stub-b'],
							['credC', 'seed-c'],
							['credD', 'incomplete-d'],
						]),
						matched: [],
						stubbed: ['credB'],
						seeded: ['credC'],
						incomplete: ['credD'],
						updated: [],
					},
					requirements: [requirement('credB'), requirement('credC'), requirement('credD')],
					dataTable: { matched: 0, created: 2, requirements: 2 },
					variables: {
						matched: 0,
						missing: 2,
						requirements: 3,
						createdWithValue: 1,
						stubbed: 1,
						overwritten: 1,
					},
					// T2 recurs from scope 1: tags are global, so it must count once.
					tags: {
						created: ['T2'],
						renamed: ['T3'],
						reconciled: ['T5'],
						skipped: ['T4'],
						requirementIds: ['T2', 'T3', 'T4', 'T5'],
					},
				}),
			],
		});

		const payload = lastImportedPayload(eventService);
		expect(payload.projectIds).toEqual(['P1', 'P2']);
		// Skipped workflows are excluded; only wf1 and wf3 were actually written.
		expect(payload.workflowIds).toEqual(['wf1', 'wf3']);
		expect(payload.agentIds).toEqual(['agent1', 'agent3']);
		expect(payload.options).toMatchObject({
			workflowIdPolicy: 'source',
			agentIdPolicy: 'source',
			workflowPublishingPolicy: 'preserve-published-state',
			agentPublishingPolicy: 'preserve-published-state',
		});
		// A multi-scope import has no single folder to attribute the event to.
		expect(payload.folderId).toBeNull();
		// Credential ids are resolved through each scope's binding map (source id -> target id).
		expect(payload.credentialIds).toEqual({
			matched: ['target-a'],
			created: ['stub-b', 'seed-c', 'incomplete-d'],
			updated: [],
		});
		expect(payload.counts).toEqual({
			agents: { created: 1, updated: 1, skipped: 1 },
			workflows: { created: 1, updated: 1, skipped: 1, archived: 0, deleted: 0 },
			folders: { removed: 0 },
			credentials: { matched: 1, created: 3, updated: 0, requirements: 4 },
			dataTables: { matched: 1, created: 2, updated: 1, requirements: 4 },
			// scope 2's two missing requirements were created, so post-apply missing is 0; its
			// overwritten name matched first but is counted as updated, not matched.
			variables: { matched: 1, missing: 0, created: 1, stubbed: 1, updated: 1, requirements: 4 },
			// T2 and its requirement appear in both scopes but count once (unique tag ids).
			tags: { matched: 1, created: 1, renamed: 1, reconciled: 1, skipped: 1, requirements: 5 },
		});
		expect(payload.packageSourceId).toBe('src-1');
		expect(payload.options.credentialConflictPolicy).toBe('overwrite');
		expect(payload.options.variableMissingMode).toBe('create-stub');
		expect(payload.options.variableConflictPolicy).toBe('overwrite');
		expect(payload.options.variableParentPolicy).toBe('global');
		expect(payload.options.tagMissingMode).toBe('create');
		expect(payload.options.tagConflictPolicy).toBe('rename');
	});

	it('counts an updated credential once across scopes, and not as matched', () => {
		const eventService = mock<EventService>();
		const credentialResult = (updated: string[]): CredentialApplyResult => ({
			bindings: new Map([
				['credA', 'target-a'],
				['credB', 'target-b'],
			]),
			matched: ['credA', 'credB'],
			stubbed: [],
			seeded: [],
			incomplete: [],
			updated,
		});

		emitPackageImportedEvent(eventService, {
			request,
			manifest,
			scopes: [
				scope({ projectId: 'P1', outcomes: [], credentialResult: credentialResult(['credA']) }),
				// The second scope found credA already written, so it only matched it.
				scope({ projectId: 'P2', outcomes: [], credentialResult: credentialResult([]) }),
			],
		});

		const payload = lastImportedPayload(eventService);
		expect(payload.credentialIds).toEqual({
			matched: ['target-b', 'target-b'],
			created: [],
			updated: ['target-a'],
		});
		expect(payload.counts.credentials).toEqual({
			matched: 2,
			created: 0,
			updated: 1,
			requirements: 0,
		});
	});

	it('still counts a missing requirement the import left unfilled', () => {
		const eventService = mock<EventService>();

		emitPackageImportedEvent(eventService, {
			request,
			manifest,
			scopes: [
				scope({
					projectId: 'P1',
					outcomes: [outcome('wf1', 'WF1', 'created')],
					credentialResult: {
						bindings: new Map(),
						matched: [],
						stubbed: [],
						seeded: [],
						incomplete: [],
						updated: [],
					},
					// Of three missing requirements, one was created with a value and one already existed.
					variables: { matched: 0, missing: 3, requirements: 3, createdWithValue: 1, existing: 1 },
				}),
			],
		});

		// The one that already existed is reported as matched, like the API summary does, so all
		// three requirements are accounted for.
		expect(lastImportedPayload(eventService).counts.variables).toEqual({
			matched: 1,
			missing: 1,
			created: 1,
			stubbed: 0,
			updated: 0,
			requirements: 3,
		});
	});

	it('reconciles the names of every scope together before counting them', () => {
		const eventService = mock<EventService>();

		emitPackageImportedEvent(eventService, {
			request,
			manifest,
			scopes: [
				// Both scopes need the same name: the first creates it, so the second finds the
				// destination occupied and skips. Only one row exists, and nothing pre-existed.
				scope({
					projectId: 'P1',
					outcomes: [outcome('wf1', 'WF1', 'created')],
					credentialResult: {
						bindings: new Map(),
						matched: [],
						stubbed: [],
						seeded: [],
						incomplete: [],
						updated: [],
					},
					variables: { matched: 0, missing: 1, requirements: 1, createdWithValue: 1 },
				}),
				scope({
					projectId: 'P2',
					outcomes: [outcome('wf2', 'WF2', 'created')],
					credentialResult: {
						bindings: new Map(),
						matched: [],
						stubbed: [],
						seeded: [],
						incomplete: [],
						updated: [],
					},
					variables: { matched: 0, missing: 1, requirements: 1, existing: 1 },
				}),
			],
		});

		expect(lastImportedPayload(eventService).counts.variables).toEqual({
			matched: 0,
			missing: 0,
			created: 1,
			stubbed: 0,
			updated: 0,
			requirements: 2,
		});
	});

	it('counts reconciliation removals by what actually happened', () => {
		const eventService = mock<EventService>();
		const removed = (workflowId: string, deletion: 'archived' | 'deleted') => ({
			workflowId,
			name: workflowId,
			projectId: 'P1',
			parentFolderId: null,
			deletion,
		});

		emitPackageImportedEvent(eventService, {
			request,
			manifest,
			scopes: [
				scope({
					projectId: 'P1',
					outcomes: [outcome('wf1', 'WF1', 'created')],
					// A hard-delete whose row could not be dropped yet reports archived, and counts so.
					removedWorkflows: [removed('stale-1', 'archived'), removed('stale-2', 'deleted')],
					removedFolders: [
						{ folderId: 'F-stale', name: 'stale', projectId: 'P1', parentFolderId: null },
					],
					credentialResult: {
						bindings: new Map(),
						matched: [],
						stubbed: [],
						seeded: [],
						incomplete: [],
						updated: [],
					},
				}),
			],
		});

		const payload = lastImportedPayload(eventService);
		expect(payload.counts.workflows).toEqual({
			created: 1,
			updated: 0,
			skipped: 0,
			archived: 1,
			deleted: 1,
		});
		expect(payload.counts.folders).toEqual({ removed: 1 });
		// The settled policy is reported as-is; the dispatcher resolved it before any importer ran.
		expect(payload.options.folderConflictPolicy).toBe('overwrite');
	});

	it('adds the login of the operation context of the request', () => {
		const eventService = mock<EventService>();
		const ctx: OperationContext = {
			security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
		};

		emitPackageImportedEvent(eventService, {
			request: Object.assign(mock<ResolvedImportPackageRequest>(), { ...request, ctx }),
			manifest,
			scopes: [],
		});

		expect(lastImportedPayload(eventService).loginId).toBe('login-1');
	});

	it('preserves the folder id for a single-scope import', () => {
		const eventService = mock<EventService>();

		emitPackageImportedEvent(eventService, {
			request,
			manifest,
			scopes: [
				scope({
					projectId: 'P1',
					folderId: 'F1',
					outcomes: [outcome('wf1', 'WF1', 'created')],
					credentialResult: {
						bindings: new Map(),
						matched: [],
						stubbed: [],
						seeded: [],
						incomplete: [],
						updated: [],
					},
				}),
			],
		});

		expect(lastImportedPayload(eventService).folderId).toBe('F1');
	});
});

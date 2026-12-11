import assert from 'node:assert/strict';
import * as path from 'node:path';
import { describe, it } from 'node:test';

import type { AuthenticatedN8nApiClient } from '@/n8n-api-client/authenticated-n8n-api-client';
import type { Workflow } from '@/n8n-api-client/n8n-api-client.types';
import { ScenarioDataFileLoader } from '@/scenario/scenario-data-loader';
import { ScenarioLoader } from '@/scenario/scenario-loader';
import { ScenarioDataImporter } from '@/test-execution/scenario-data-importer';

type SerializedWorkflowPayload = Record<string, unknown> & {
	id?: unknown;
	name: string;
	nodes?: Array<{
		parameters?: Record<string, unknown>;
	}>;
};

function createFakeApiClient(options: { existingWorkflows?: Workflow[] } = {}) {
	const existingWorkflows = options.existingWorkflows ?? [];
	const createdWorkflowPayloads: SerializedWorkflowPayload[] = [];
	const createdWorkflowsById = new Map<string, Workflow>();
	const activatedWorkflowIds: string[] = [];
	const archivedWorkflowIds: string[] = [];
	const deletedWorkflowIds: string[] = [];
	let nextWorkflowNumber = 1;

	const client = {
		async get<T>(endpoint: string): Promise<{ data: T }> {
			if (endpoint === '/workflows') {
				return { data: { count: existingWorkflows.length, data: existingWorkflows } as T };
			}
			if (endpoint === '/credentials') {
				return { data: { count: 0, data: [] } as T };
			}
			if (endpoint === '/data-tables-global') {
				return { data: { data: { count: 0, data: [] } } as T };
			}
			throw new Error(`Unexpected GET ${endpoint}`);
		},

		async post<T>(endpoint: string, data: unknown): Promise<{ data: T }> {
			if (endpoint === '/workflows') {
				const payload = structuredClone(data) as SerializedWorkflowPayload;
				createdWorkflowPayloads.push(payload);

				if (payload.id !== undefined) {
					throw new Error(
						'Custom workflow ids are disabled. Remove the id, or set N8N_WORKFLOWS_ALLOW_CUSTOM_IDS=true.',
					);
				}

				const generatedId = `generatedId${String(nextWorkflowNumber).padStart(5, '0')}`;
				nextWorkflowNumber += 1;

				const created: Workflow = {
					id: generatedId,
					name: payload.name,
					versionId: `version-${generatedId}`,
				};
				createdWorkflowsById.set(generatedId, created);

				return { data: { data: created } as T };
			}

			const activateMatch = /^\/workflows\/([^/]+)\/activate$/.exec(endpoint);
			if (activateMatch) {
				const workflowId = activateMatch[1];
				activatedWorkflowIds.push(workflowId);
				const workflow = createdWorkflowsById.get(workflowId);
				if (!workflow) throw new Error(`Unknown workflow ${workflowId}`);
				return { data: { data: workflow } as T };
			}

			const archiveMatch = /^\/workflows\/([^/]+)\/archive$/.exec(endpoint);
			if (archiveMatch) {
				archivedWorkflowIds.push(archiveMatch[1]);
				return { data: {} as T };
			}

			throw new Error(`Unexpected POST ${endpoint}`);
		},

		async delete<T>(endpoint: string): Promise<{ status: number; data: T }> {
			const deleteMatch = /^\/workflows\/([^/]+)$/.exec(endpoint);
			if (deleteMatch) {
				deletedWorkflowIds.push(deleteMatch[1]);
				return { status: 200, data: {} as T };
			}

			throw new Error(`Unexpected DELETE ${endpoint}`);
		},

		async delay() {},
	};

	return {
		apiClient: client as unknown as AuthenticatedN8nApiClient,
		createdWorkflowPayloads,
		activatedWorkflowIds,
		archivedWorkflowIds,
		deletedWorkflowIds,
	};
}

void describe('ScenarioDataImporter', async () => {
	await it('lets n8n generate workflow ids and updates references in subsequent workflows', async () => {
		const fake = createFakeApiClient();
		const importer = new ScenarioDataImporter(fake.apiClient);

		const childWorkflow = {
			id: 'SubWorkflowBenchmarkChild',
			name: 'Sub-workflow child',
			versionId: 'unused-version',
			nodes: [],
		} as Workflow;

		const parentWorkflow = {
			name: 'Sub-workflow',
			nodes: [
				{
					parameters: {
						workflowId: {
							__rl: true,
							value: 'SubWorkflowBenchmarkChild',
							mode: 'id',
						},
					},
				},
			],
		} as unknown as Workflow;

		await importer.importTestScenarioData({
			workflows: [childWorkflow, parentWorkflow],
			credentials: [],
			dataTable: null,
		});

		assert.equal(fake.createdWorkflowPayloads.length, 2);
		assert.equal('id' in fake.createdWorkflowPayloads[0], false);
		assert.equal('id' in fake.createdWorkflowPayloads[1], false);
		assert.equal(fake.createdWorkflowPayloads[0].name, '[BENCHMARK] Sub-workflow child');
		assert.equal(fake.createdWorkflowPayloads[1].name, '[BENCHMARK] Sub-workflow');
		assert.deepEqual(fake.createdWorkflowPayloads[1].nodes?.[0].parameters?.workflowId, {
			__rl: true,
			value: 'generatedId00001',
			mode: 'id',
		});
		assert.deepEqual(fake.activatedWorkflowIds, ['generatedId00001', 'generatedId00002']);
	});

	await it('does not overwrite fields in subsequent workflows when an imported workflow has no id or an empty id', async () => {
		const fake = createFakeApiClient();
		const importer = new ScenarioDataImporter(fake.apiClient);

		const workflowWithoutId = {
			name: 'First workflow',
			nodes: [],
		} as unknown as Workflow;

		const workflowWithEmptyId = {
			id: '',
			name: 'Second workflow',
			versionId: '',
			nodes: [],
		} as Workflow;

		const followingWorkflow = {
			name: 'Third workflow',
			nodes: [
				{
					parameters: {
						emptyField: '',
					},
				},
			],
		} as unknown as Workflow;

		await importer.importTestScenarioData({
			workflows: [workflowWithoutId, workflowWithEmptyId, followingWorkflow],
			credentials: [],
			dataTable: null,
		});

		assert.equal(fake.createdWorkflowPayloads.length, 3);
		assert.equal(fake.createdWorkflowPayloads[2].nodes?.[0].parameters?.emptyField, '');
	});

	await it('deletes only existing benchmark workflows with the same name even when another workflow uses the fixture id', async () => {
		const fake = createFakeApiClient({
			existingWorkflows: [
				{
					id: 'SubWorkflowBenchmarkChild',
					name: 'User workflow',
					versionId: 'v0',
					isArchived: false,
				},
				{
					id: 'oldBenchActive01',
					name: '[BENCHMARK] Sub-workflow child',
					versionId: 'v0',
					isArchived: false,
				},
				{
					id: 'oldBenchArchvd02',
					name: '[BENCHMARK] Sub-workflow',
					versionId: 'v0',
					isArchived: true,
				},
			],
		});
		const importer = new ScenarioDataImporter(fake.apiClient);

		const childWorkflow = {
			id: 'SubWorkflowBenchmarkChild',
			name: 'Sub-workflow child',
			versionId: 'v1',
		} as Workflow;

		const parentWorkflow = {
			name: 'Sub-workflow',
		} as unknown as Workflow;

		await importer.importTestScenarioData({
			workflows: [childWorkflow, parentWorkflow],
			credentials: [],
			dataTable: null,
		});

		assert.deepEqual(fake.archivedWorkflowIds, ['oldBenchActive01']);
		assert.deepEqual(fake.deletedWorkflowIds, ['oldBenchActive01', 'oldBenchArchvd02']);
	});

	await it('imports the sub-workflow scenario fixtures with a generated child id', async () => {
		const scenariosPath = path.resolve(__dirname, '../../../scenarios');
		const [scenario] = new ScenarioLoader().loadAll(scenariosPath, 'sub-workflow');
		assert.ok(scenario);

		const scenarioData = new ScenarioDataFileLoader().loadDataForScenario(scenario);
		const fake = createFakeApiClient();
		const importer = new ScenarioDataImporter(fake.apiClient);

		await importer.importTestScenarioData(scenarioData);

		assert.equal(fake.createdWorkflowPayloads.length, 2);
		assert.equal('id' in fake.createdWorkflowPayloads[0], false);
		assert.equal('id' in fake.createdWorkflowPayloads[1], false);
		const executeWorkflowNode = fake.createdWorkflowPayloads[1].nodes?.find(
			(node) => node.parameters && 'workflowId' in node.parameters,
		);
		assert.deepEqual(executeWorkflowNode?.parameters?.workflowId, {
			__rl: true,
			value: 'generatedId00001',
			mode: 'id',
		});
	});
});

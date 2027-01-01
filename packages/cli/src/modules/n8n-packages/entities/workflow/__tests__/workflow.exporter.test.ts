import type { User, WorkflowEntity } from '@n8n/db';
import { jsonParse } from 'n8n-workflow';
import type { INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { CapturingWriter } from '../../../io/__tests__/utils/capturing-writer';
import { CredentialRequirementsExtractor } from '../../credential/credential-requirements.extractor';
import type { WorkflowCredentialRequirement } from '../../credential/credential.types';
import { DataTableRequirementsExtractor } from '../../data-table/data-table-requirements.extractor';
import type { WorkflowDataTableRequirement } from '../../data-table/data-table.types';
import {
	PackageEntityAccessDeniedError,
	PackageEntityNotFoundError,
	PackageWorkflowInvalidError,
} from '../../package-export.errors';
import { TagRequirementsExtractor } from '../../tag/tag-requirements.extractor';
import { VariableRequirementsExtractor } from '../../variable/variable-requirements.extractor';
import type { WorkflowVariableRequirement } from '../../variable/variable.types';
import { WorkflowExporter } from '../workflow.exporter';
import { WorkflowSerializer } from '../workflow.serializer';

const user = mock<User>({ id: 'user-1' });

function makeWorkflow(overrides: Partial<WorkflowEntity> = {}): WorkflowEntity {
	return {
		id: 'wf_abc1234567',
		name: 'My Workflow',
		nodes: [],
		connections: {},
		versionId: 'v1',
		activeVersionId: null,
		active: false,
		isArchived: false,
		settings: undefined,
		parentFolder: null,
		...overrides,
	} as unknown as WorkflowEntity;
}

function makeExporter(
	returned: WorkflowEntity[],
	credentialExtractor?: CredentialRequirementsExtractor,
	dataTableExtractor?: DataTableRequirementsExtractor,
	variableExtractor?: VariableRequirementsExtractor,
) {
	const finder = mock<WorkflowFinderService>();
	finder.findWorkflowsByIdsForUser.mockResolvedValue(returned);
	finder.findExistingWorkflowIds.mockResolvedValue(new Set());
	const exporter = new WorkflowExporter(
		finder,
		new WorkflowSerializer(),
		credentialExtractor ?? new CredentialRequirementsExtractor(),
		dataTableExtractor ?? new DataTableRequirementsExtractor(),
		variableExtractor ?? new VariableRequirementsExtractor(),
		new TagRequirementsExtractor(),
	);
	return { exporter, finder };
}

describe('WorkflowExporter', () => {
	it('asks the finder for the workflows using the workflow:export scope', async () => {
		const workflow = makeWorkflow();
		const { exporter, finder } = makeExporter([workflow]);
		const writer = new CapturingWriter();

		await exporter.export({
			user,
			workflowIds: [workflow.id],
			writer,
			includeTags: true,
			versionPolicy: 'latest',
		});

		expect(finder.findWorkflowsByIdsForUser).toHaveBeenCalledWith(
			[workflow.id],
			user,
			['workflow:export'],
			{ includeParentFolder: true, includeTags: true, includeActiveVersion: false },
		);
	});

	it('throws when the finder omits a requested id (unauthorized or missing)', async () => {
		const present = makeWorkflow({ id: 'present_1' });
		const { exporter } = makeExporter([present]);
		const writer = new CapturingWriter();

		await expect(
			exporter.export({
				user,
				workflowIds: ['present_1', 'missing-or-denied'],
				writer,
				includeTags: true,
				versionPolicy: 'latest',
			}),
		).rejects.toThrow('1 workflow(s) not found or not accessible. Export aborted.');
	});

	it('throws PackageEntityNotFoundError when the missing id does not exist at all', async () => {
		const present = makeWorkflow({ id: 'present_1' });
		const { exporter, finder } = makeExporter([present]);
		finder.findExistingWorkflowIds.mockResolvedValue(new Set());
		const writer = new CapturingWriter();

		await expect(
			exporter.export({
				user,
				workflowIds: ['present_1', 'missing'],
				writer,
				includeTags: true,
				versionPolicy: 'latest',
			}),
		).rejects.toBeInstanceOf(PackageEntityNotFoundError);
	});

	it('throws PackageEntityAccessDeniedError when the missing id exists but is inaccessible', async () => {
		const present = makeWorkflow({ id: 'present_1' });
		const { exporter, finder } = makeExporter([present]);
		finder.findExistingWorkflowIds.mockResolvedValue(new Set(['denied-1']));
		const writer = new CapturingWriter();

		await expect(
			exporter.export({
				user,
				workflowIds: ['present_1', 'denied-1'],
				writer,
				includeTags: true,
				versionPolicy: 'latest',
			}),
		).rejects.toBeInstanceOf(PackageEntityAccessDeniedError);
	});

	it('checks existence only for the missing ids, not the ones already found', async () => {
		const present = makeWorkflow({ id: 'present_1' });
		const { exporter, finder } = makeExporter([present]);
		const writer = new CapturingWriter();

		await expect(
			exporter.export({
				user,
				workflowIds: ['present_1', 'missing'],
				writer,
				includeTags: true,
				versionPolicy: 'latest',
			}),
		).rejects.toThrow();

		expect(finder.findExistingWorkflowIds).toHaveBeenCalledWith(['missing']);
	});

	it('writes one entry per requested workflow id after deduping repeated ids', async () => {
		const workflow = makeWorkflow({ id: 'wf_repeated', name: 'Repeated' });
		const { exporter } = makeExporter([workflow]);
		const writer = new CapturingWriter();

		const { entries } = await exporter.export({
			user,
			workflowIds: [workflow.id, workflow.id],
			writer,
			includeTags: true,
			versionPolicy: 'latest',
		});

		expect(entries).toEqual([
			{
				id: workflow.id,
				name: workflow.name,
				target: 'workflows/repeated-wf_repeated',
				isArchived: false,
			},
		]);
		expect(
			writer.files.filter((f) => f.path === 'workflows/repeated-wf_repeated/workflow.json'),
		).toHaveLength(1);
	});

	it('preserves the requested workflow order even when the finder returns a different order', async () => {
		const a = makeWorkflow({ id: 'wf_a', name: 'Alpha', settings: { errorWorkflow: 'wf_b' } });
		const b = makeWorkflow({ id: 'wf_b', name: 'Beta', settings: { errorWorkflow: 'wf_c' } });
		const { exporter } = makeExporter([b, a]);
		const writer = new CapturingWriter();

		const { entries, requirements } = await exporter.export({
			user,
			workflowIds: [a.id, b.id],
			writer,
			includeTags: true,
			versionPolicy: 'latest',
		});

		expect(entries.map(({ id }) => id)).toEqual([a.id, b.id]);
		expect(requirements.subWorkflows).toEqual([
			{ workflowId: 'wf_a', referencedWorkflowId: 'wf_b' },
			{ workflowId: 'wf_b', referencedWorkflowId: 'wf_c' },
		]);
		expect(writer.files.map(({ path }) => path)).toEqual([
			'workflows/alpha-wf_a/workflow.json',
			'workflows/alpha-wf_a/workflow-metadata.json',
			'workflows/beta-wf_b/workflow.json',
			'workflows/beta-wf_b/workflow-metadata.json',
		]);
	});

	it('exports AI Gateway-managed credentials with null ids', async () => {
		const workflow = makeWorkflow({
			nodes: [
				{
					id: 'node-1',
					name: 'AI Model',
					type: '@n8n/n8n-nodes-langchain.lmChatGoogleGemini',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
					credentials: {
						googlePalmApi: { id: null, name: '', __aiGatewayManaged: true },
					},
				},
			],
		});
		const { exporter } = makeExporter([workflow]);
		const writer = new CapturingWriter();

		await exporter.export({
			user,
			workflowIds: [workflow.id],
			writer,
			includeTags: true,
			versionPolicy: 'latest',
		});

		const workflowFile = writer.files.find(
			(f) => f.path === 'workflows/my-workflow-wf_abc1234567/workflow.json',
		);
		const parsed = jsonParse<{ nodes: { credentials: Record<string, unknown> }[] }>(
			workflowFile!.content,
		);
		expect(parsed.nodes[0].credentials.googlePalmApi).toEqual({
			id: null,
			name: '',
			__aiGatewayManaged: true,
		});
	});

	it('throws a 422 that names the workflow and invalid fields when stored data fails the schema', async () => {
		const workflow = makeWorkflow({
			nodes: [{ id: 'n1', name: 'Node', type: 'x', typeVersion: 1, parameters: {} }] as never,
		});
		const { exporter } = makeExporter([workflow]);

		const error = await exporter
			.export({
				user,
				workflowIds: [workflow.id],
				writer: new CapturingWriter(),
				includeTags: true,
				versionPolicy: 'latest',
			})
			.catch((e: unknown) => e);

		expect(error).toBeInstanceOf(PackageWorkflowInvalidError);
		expect((error as PackageWorkflowInvalidError).httpStatusCode).toBe(422);
		expect((error as PackageWorkflowInvalidError).message).toContain(workflow.id);
		expect((error as PackageWorkflowInvalidError).message).toContain('nodes.0.position');
	});

	it('writes node groups into workflow.json', async () => {
		const workflow = makeWorkflow({
			nodeGroups: [
				{ id: 'group-1', name: 'Ingest', nodeIds: ['node-1'], description: 'Pulls the data in' },
			],
		});
		const { exporter } = makeExporter([workflow]);
		const writer = new CapturingWriter();

		await exporter.export({
			user,
			workflowIds: [workflow.id],
			writer,
			includeTags: true,
			versionPolicy: 'latest',
		});

		const workflowFile = writer.files.find(
			(f) => f.path === 'workflows/my-workflow-wf_abc1234567/workflow.json',
		);
		expect(jsonParse<unknown>(workflowFile!.content)).toMatchObject({
			nodeGroups: [
				{ id: 'group-1', name: 'Ingest', nodeIds: ['node-1'], description: 'Pulls the data in' },
			],
		});
	});

	it('omits nodeGroups from workflow.json when the workflow has none', async () => {
		const workflow = makeWorkflow({ nodeGroups: [] });
		const { exporter } = makeExporter([workflow]);
		const writer = new CapturingWriter();

		await exporter.export({
			user,
			workflowIds: [workflow.id],
			writer,
			includeTags: true,
			versionPolicy: 'latest',
		});

		const workflowFile = writer.files.find(
			(f) => f.path === 'workflows/my-workflow-wf_abc1234567/workflow.json',
		);
		expect(jsonParse<object>(workflowFile!.content)).not.toHaveProperty('nodeGroups');
	});

	it('nests output under `<basePrefix>/workflows` when a basePrefix is given', async () => {
		// This is the seam the folder exporter uses to place contained workflows
		// under their folder's directory.
		const workflow = makeWorkflow({ id: 'wf_nested', name: 'Triage' });
		const { exporter } = makeExporter([workflow]);
		const writer = new CapturingWriter();

		const { entries } = await exporter.export({
			user,
			workflowIds: [workflow.id],
			writer,
			includeTags: true,
			versionPolicy: 'latest',
			basePrefix: 'folders/in_progress',
		});

		expect(entries[0].target).toBe('folders/in_progress/workflows/triage-wf_nested');
		expect(writer.files.map((f) => f.path)).toContain(
			'folders/in_progress/workflows/triage-wf_nested/workflow.json',
		);
	});

	it('disambiguates targets when two workflows share a name', async () => {
		const a = makeWorkflow({ id: 'wf_aaaaa', name: 'Same Name' });
		const b = makeWorkflow({ id: 'wf_bbbbb', name: 'Same Name' });
		const { exporter } = makeExporter([a, b]);
		const writer = new CapturingWriter();

		const { entries } = await exporter.export({
			user,
			workflowIds: [a.id, b.id],
			writer,
			includeTags: true,
			versionPolicy: 'latest',
		});

		const targets = entries.map((e) => e.target);
		expect(targets).toEqual(['workflows/same-name-wf_aaaaa', 'workflows/same-name-wf_bbbbb']);

		const writtenPaths = writer.files.map((f) => f.path);
		expect(writtenPaths).toContain('workflows/same-name-wf_aaaaa/workflow.json');
		expect(writtenPaths).toContain('workflows/same-name-wf_bbbbb/workflow.json');
	});

	it('runs the extractor on each workflow and concatenates the results into requirements.credentials', async () => {
		// Per-workflow extraction logic lives in CredentialRequirementsExtractor's
		// own suite; this test only proves the exporter wires the extractor in.
		const a = makeWorkflow({ id: 'wf_a' });
		const b = makeWorkflow({ id: 'wf_b' });
		const extractor = mock<CredentialRequirementsExtractor>();
		extractor.extractFromWorkflow.mockImplementation((workflow) => [
			{
				workflowId: workflow.id,
				credentialId: `cred-from-${workflow.id}`,
				credentialName: workflow.id,
				credentialType: 'httpHeaderAuth',
			},
		]);
		const { exporter } = makeExporter([a, b], extractor);
		const writer = new CapturingWriter();

		const { requirements } = await exporter.export({
			user,
			workflowIds: [a.id, b.id],
			writer,
			includeTags: true,
			versionPolicy: 'latest',
		});

		expect(extractor.extractFromWorkflow).toHaveBeenCalledTimes(2);
		expect(requirements.credentials).toEqual<WorkflowCredentialRequirement[]>([
			{
				workflowId: 'wf_a',
				credentialId: 'cred-from-wf_a',
				credentialName: 'wf_a',
				credentialType: 'httpHeaderAuth',
			},
			{
				workflowId: 'wf_b',
				credentialId: 'cred-from-wf_b',
				credentialName: 'wf_b',
				credentialType: 'httpHeaderAuth',
			},
		]);
	});

	it('runs the data-table extractor on each workflow and concatenates the results into requirements.dataTables', async () => {
		const a = makeWorkflow({ id: 'wf_a' });
		const b = makeWorkflow({ id: 'wf_b' });
		const extractor = mock<DataTableRequirementsExtractor>();
		extractor.extract.mockImplementation((workflow) => [
			{ workflowId: workflow.id, dataTableId: `dt-from-${workflow.id}` },
		]);
		const { exporter } = makeExporter([a, b], undefined, extractor);
		const writer = new CapturingWriter();

		const { requirements } = await exporter.export({
			user,
			workflowIds: [a.id, b.id],
			writer,
			includeTags: true,
			versionPolicy: 'latest',
		});

		expect(extractor.extract).toHaveBeenCalledTimes(2);
		expect(requirements.dataTables).toEqual<WorkflowDataTableRequirement[]>([
			{ workflowId: 'wf_a', dataTableId: 'dt-from-wf_a' },
			{ workflowId: 'wf_b', dataTableId: 'dt-from-wf_b' },
		]);
	});

	it('runs the variable extractor on each workflow and concatenates the results into requirements.variables', async () => {
		const a = makeWorkflow({ id: 'wf_a' });
		const b = makeWorkflow({ id: 'wf_b' });
		const extractor = mock<VariableRequirementsExtractor>();
		extractor.extract.mockImplementation((workflow) => [
			{ workflowId: workflow.id, variableName: `VAR_FROM_${workflow.id}` },
		]);
		const { exporter } = makeExporter([a, b], undefined, undefined, extractor);
		const writer = new CapturingWriter();

		const { requirements } = await exporter.export({
			user,
			workflowIds: [a.id, b.id],
			writer,
			includeTags: true,
			versionPolicy: 'latest',
		});

		expect(extractor.extract).toHaveBeenCalledTimes(2);
		expect(requirements.variables).toEqual<WorkflowVariableRequirement[]>([
			{ workflowId: 'wf_a', variableName: 'VAR_FROM_wf_a' },
			{ workflowId: 'wf_b', variableName: 'VAR_FROM_wf_b' },
		]);
	});

	it('keeps only distinct node types and versions for each workflow', async () => {
		const nodeA: INode = {
			id: 'n1',
			name: 'HTTP',
			type: 'n8n-nodes-base.httpRequest',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		};
		const a = makeWorkflow({
			id: 'wf_a',
			nodes: [
				nodeA,
				{ ...nodeA, id: 'n2', name: 'Other HTTP' },
				{ ...nodeA, id: 'n3', name: 'HTTP v2', typeVersion: 2 },
			],
		});
		const b = makeWorkflow({ id: 'wf_b' });
		const { exporter } = makeExporter([a, b]);
		const writer = new CapturingWriter();

		const { requirements } = await exporter.export({
			user,
			workflowIds: [a.id, b.id],
			writer,
			includeTags: true,
			versionPolicy: 'latest',
		});

		expect(requirements.nodeTypes).toEqual([
			{
				workflowId: 'wf_a',
				nodes: [
					{ type: 'n8n-nodes-base.httpRequest', typeVersion: 1 },
					{ type: 'n8n-nodes-base.httpRequest', typeVersion: 2 },
				],
			},
			{ workflowId: 'wf_b', nodes: [] },
		]);
	});
});

import type { User, WorkflowEntity } from '@n8n/db';
import { jsonParse } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { CapturingWriter } from '../../../io/__tests__/utils/capturing-writer';
import { CredentialRequirementsExtractor } from '../../credential/credential-requirements.extractor';
import { DataTableRequirementsExtractor } from '../../data-table/data-table-requirements.extractor';
import {
	PackageEntityAccessDeniedError,
	PackageEntityNotFoundError,
} from '../../package-export.errors';
import { TagRequirementsExtractor } from '../../tag/tag-requirements.extractor';
import { VariableRequirementsExtractor } from '../../variable/variable-requirements.extractor';
import { WorkflowExporter } from '../workflow.exporter';
import { WorkflowSerializer } from '../workflow.serializer';
import { PackageWorkflowInvalidError } from '../../package-export.errors';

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

function makeExporter(returned: WorkflowEntity[]) {
	const finder = mock<WorkflowFinderService>();
	finder.findWorkflowsByIdsForUser.mockResolvedValue(returned);
	finder.findExistingWorkflowIds.mockResolvedValue(new Set());
	const exporter = new WorkflowExporter(
		finder,
		new WorkflowSerializer(),
		new CredentialRequirementsExtractor(),
		new DataTableRequirementsExtractor(),
		new VariableRequirementsExtractor(),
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
		const a = makeWorkflow({ id: 'wf_a', name: 'Alpha' });
		const b = makeWorkflow({ id: 'wf_b', name: 'Beta' });
		const { exporter } = makeExporter([b, a]);
		const writer = new CapturingWriter();

		const { entries } = await exporter.export({
			user,
			workflowIds: [a.id, b.id],
			writer,
			includeTags: true,
			versionPolicy: 'latest',
		});

		expect(entries.map(({ id }) => id)).toEqual([a.id, b.id]);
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
		expect(workflowFile).toBeDefined();
		const parsed = jsonParse<{ nodes: Array<{ credentials: Record<string, unknown> }> }>(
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
});

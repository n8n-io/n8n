import { mockInstance } from '@n8n/backend-test-utils';
import { User, WorkflowEntity } from '@n8n/db';
import { BadRequestError, ConflictError } from '@n8n/errors';

import { workflowAuthoring } from '..';
import type { Call } from '../../../operation';

import { NodeTypes } from '@/node-types';
import { WorkflowCreationService } from '@/workflows/workflow-creation.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowService } from '@/workflows/workflow.service';

const call: Call = {
	user: new User(),
	ctx: {},
	scopes: ['workflow:create', 'workflow:update', 'workflow:read'],
	signal: new AbortController().signal,
};
const code = `const start = trigger({type: 'n8n-nodes-base.manualTrigger', version: 1, config: {name: 'Start'}});
export default workflow('local', 'Draft', {settings: {timezone: 'Europe/Berlin'}}).add(start);`;

async function invoke(name: string, input: unknown) {
	const tool = workflowAuthoring().find((op) => op.name === name && op.direct);
	if (!tool) throw new Error(`Missing direct tool: ${name}`);
	return await tool.invoke(call, input);
}

describe('workflow authoring', () => {
	const creation = mockInstance(WorkflowCreationService);
	const types = mockInstance(NodeTypes);
	const finder = mockInstance(WorkflowFinderService);
	const workflows = mockInstance(WorkflowService);
	const current = Object.assign(new WorkflowEntity(), {
		id: 'target',
		versionId: 'v2',
		name: 'Old',
		updatedAt: new Date('2026-05-01T00:00:00Z'),
	});
	const update = {
		code,
		workflowId: 'target',
		expectedVersionId: 'v2',
		expectedUpdatedAt: '2026-05-01T00:00:00.000Z',
	};

	it.each([{ expectedVersionId: 'v1' }, { expectedUpdatedAt: '2026-04-01T00:00:00.000Z' }])(
		'rejects a stale draft: %o',
		async (stale) => {
			finder.findWorkflowForUser.mockResolvedValue(current);
			await expect(invoke('update_workflow_from_code', { ...update, ...stale })).rejects.toThrow(
				/changed.*get_workflow/,
			);
		},
	);

	it('writes the requested draft with a checksum and does not publish it', async () => {
		finder.findWorkflowForUser.mockResolvedValue(current);
		workflows.update.mockImplementation(async (_, workflow, id) =>
			Object.assign(workflow, { id, versionId: 'v3' }),
		);
		const result = await invoke('update_workflow_from_code', update);
		expect(result).toMatchObject({ workflowId: 'target', name: 'Draft', versionId: 'v3' });
		expect(workflows.update).toHaveBeenCalledWith(
			call.user,
			expect.objectContaining({ name: 'Draft' }),
			'target',
			expect.objectContaining({
				expectedChecksum: expect.stringMatching(/^[a-f0-9]{64}$/),
				publishIfActive: false,
				readOnlyNodeEdits: 'reject',
				source: 'n8n-mcp',
				apiKeyScopes: call.scopes,
			}),
			call.ctx,
		);
	});

	it.each([
		[new ConflictError('private detail'), /changed.*get_workflow/],
		[new BadRequestError('private detail'), /credentials/],
	] as const)('gives safe guidance for a rejected save: %o', async (error, message) => {
		finder.findWorkflowForUser.mockResolvedValue(current);
		workflows.update.mockRejectedValueOnce(error);
		const result = invoke('update_workflow_from_code', update);
		await expect(result).rejects.toThrow(message);
		await expect(result).rejects.not.toThrow('private detail');
	});

	it('reports a graph error and blocks the same draft on save', async () => {
		const input = { code: "export default workflow('id', 'Empty');" };
		await expect(invoke('validate_workflow', input)).resolves.toMatchObject({
			valid: false,
			errors: [expect.stringMatching(/NO_NODES.*trigger/)],
		});
		await expect(invoke('create_workflow_from_code', input)).rejects.toThrow(/NO_NODES/);
	});

	it.each([
		[code.replace("timezone: 'Europe/Berlin'", "redactionPolicy: 'none'"), /settings/],
		[code.replace("'Draft'", "'  '"), /name/],
	] as const)('reports invalid authoring: %s', async (source, hint) => {
		await expect(invoke('validate_workflow', { code: source })).resolves.toMatchObject({
			valid: false,
			errors: [expect.stringMatching(hint)],
		});
	});

	it('reports missing node definitions without returning internal details', async () => {
		types.getByNameAndVersion.mockImplementation(() => {
			throw new Error('unknown node');
		});
		try {
			await expect(invoke('validate_workflow', { code })).resolves.toMatchObject({
				valid: false,
				errors: [expect.stringMatching(/type and version/)],
			});
		} finally {
			types.getByNameAndVersion.mockReset();
		}
	});

	it('returns a complete starter workflow that passes validation', async () => {
		const guide = await invoke('get_workflow_sdk_reference', {});
		const example = (guide as { example: string }).example;
		await expect(invoke('validate_workflow', { code: example })).resolves.toMatchObject({
			valid: true,
			nodeCount: 2,
			errors: [],
		});
	});

	it('explains how to configure a new HTTP credential', async () => {
		const source = `${code.slice(0, code.indexOf('export'))}
const fetchRows = node({ type: 'n8n-nodes-base.httpRequest', version: 4.4, config: { name: 'Fetch',
parameters: { url: 'https://example.com', authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth' },
credentials: { httpHeaderAuth: newCredential('Orders API') } } });
export default workflow('id', 'Orders').add(start).to(fetchRows);`;
		await expect(invoke('validate_workflow', { code: source })).resolves.toMatchObject({
			valid: false,
			errors: [expect.stringContaining('httpTemplatedCustomAuth')],
		});
	});

	it('provides SDK wiring examples for a scheduling task and its technique guide', async () => {
		await expect(
			invoke('get_workflow_sdk_reference', { section: 'wiring' }),
		).resolves.toMatchObject({
			reference: expect.stringContaining('export default workflow'),
		});
		await expect(
			invoke('get_workflow_best_practices', { technique: 'scheduling' }),
		).resolves.toMatchObject({
			guidance: expect.stringContaining('Schedule Trigger'),
		});
	});

	it('rejects incomplete code with a repair hint and no source excerpt', async () => {
		const input = { code: 'export default privateValue(' };
		const result = await invoke('validate_workflow', input);
		expect(result).toMatchObject({
			valid: false,
			errors: [expect.stringMatching(/line 1.*get_workflow_sdk_reference/)],
		});
		expect(JSON.stringify(result)).not.toContain('privateValue');
		await expect(invoke('create_workflow_from_code', input)).rejects.toThrow(
			/line 1.*get_workflow_sdk_reference/,
		);
	});

	it('creates a draft in the requested folder without using the local SDK id as the workflow id', async () => {
		creation.createWorkflow.mockImplementation(async (_, workflow) => {
			expect(workflow).toBeInstanceOf(WorkflowEntity);
			expect(workflow.id).toBeUndefined();
			return Object.assign(workflow, { id: 'saved', versionId: 'v1' });
		});
		const result = await invoke('create_workflow_from_code', {
			code,
			projectId: 'team',
			folderId: 'reports',
			description: 'A draft',
			versionName: 'First',
			versionDescription: 'Add trigger',
		});

		expect(result).toMatchObject({ workflowId: 'saved', name: 'Draft', versionId: 'v1' });
		expect(creation.createWorkflow).toHaveBeenCalledWith(
			call.user,
			expect.objectContaining({
				description: 'A draft',
				nodes: [expect.objectContaining({ name: 'Start', type: 'n8n-nodes-base.manualTrigger' })],
				settings: { timezone: 'Europe/Berlin' },
			}),
			{
				source: 'n8n-mcp',
				projectId: 'team',
				parentFolderId: 'reports',
				versionName: 'First',
				versionDescription: 'Add trigger',
			},
			call.ctx,
		);
	});
});

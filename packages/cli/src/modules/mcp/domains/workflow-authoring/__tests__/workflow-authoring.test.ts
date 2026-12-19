import { mockInstance } from '@n8n/backend-test-utils';
import { User, WorkflowEntity } from '@n8n/db';
import { BadRequestError, ConflictError, LockedError } from '@n8n/errors';
import type { INodeType } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { workflowAuthoring } from '..';
import type { Call } from '../../../operation';

import { CollaborationService } from '@/collaboration/collaboration.service';
import { FolderNotFoundError } from '@/errors/folder-not-found.error';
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

async function invoke(name: string, input: unknown, caller = call) {
	const tool = workflowAuthoring().find((op) => op.name === name && op.direct);
	if (!tool) throw new Error(`Missing direct tool: ${name}`);
	return await tool.invoke(caller, input);
}

describe('workflow authoring', () => {
	const collaboration = mockInstance(CollaborationService);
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

	const jsonUpdate = {
		params: { workflowId: 'target' },
		body: {
			name: 'JSON Draft',
			nodes: [],
			connections: {},
			settings: { redactionPolicy: 'all', engineType: 'ignored' },
			staticData: { cursor: 'server state' },
			shared: [{ role: 'workflow:owner' }],
		},
		expectedVersionId: 'v2',
		expectedUpdatedAt: '2026-05-01T00:00:00.000Z',
	};

	it.each([
		[undefined, undefined],
		[null, '0'],
		['folder', 'folder'],
	] as const)('saves JSON with folder %s and no server state', async (folder, expected) => {
		finder.findWorkflowForUser.mockResolvedValue(current);
		workflows.update.mockImplementation(async (_, workflow, id) =>
			Object.assign(workflow, { id, versionId: 'v3' }),
		);
		const result = await invoke('update_workflow', {
			...jsonUpdate,
			body: { ...jsonUpdate.body, parentFolderId: folder },
		});
		expect(result).toMatchObject({ workflowId: 'target', name: 'JSON Draft', versionId: 'v3' });
		const [user, entity, id, options, ctx] = workflows.update.mock.lastCall!;
		expect([user, id, ctx]).toEqual([call.user, 'target', call.ctx]);
		expect(entity.settings).toEqual({ redactionPolicy: 'all' });
		expect(entity.staticData).toBeUndefined();
		expect(entity.shared).toBeUndefined();
		expect(options?.parentFolderId).toBe(expected);
		expect(options).toMatchObject({
			expectedChecksum: expect.stringMatching(/^[a-f0-9]{64}$/),
			publishIfActive: false,
			readOnlyNodeEdits: 'reject',
			source: 'n8n-mcp',
			apiKeyScopes: call.scopes,
		});
		expect(collaboration.broadcastWorkflowUpdate).toHaveBeenCalledWith('target', call.user.id);
	});

	it('advertises draft fields without server state or publication controls', () => {
		const tool = workflowAuthoring().find(({ name }) => name === 'update_workflow');
		expect(tool?.schema).toMatchObject({
			required: expect.arrayContaining([
				'params',
				'body',
				'expectedVersionId',
				'expectedUpdatedAt',
			]),
			properties: { body: { required: ['name', 'nodes', 'connections', 'settings'] } },
		});
		for (const field of ['active', 'staticData', 'shared']) {
			expect(tool?.schema).not.toHaveProperty(`properties.body.properties.${field}`);
		}
	});

	it.each([
		{ query: { publishIfActive: true } },
		{ expectedVersionId: undefined },
		{ expectedUpdatedAt: undefined },
		{ body: { ...jsonUpdate.body, active: true } },
		{ params: { workflowId: 'target', forceSave: true } },
	])('rejects an invalid JSON update: %o', async (changes) => {
		await expect(invoke('update_workflow', { ...jsonUpdate, ...changes })).rejects.toThrow(
			/Invalid input/,
		);
	});

	it('checks current workflow access before checking the editor lock', async () => {
		finder.findWorkflowForUser.mockResolvedValueOnce(null);
		collaboration.ensureWorkflowEditable.mockClear();
		await expect(invoke('update_workflow', jsonUpdate)).rejects.toThrow(/not editable/);
		expect(finder.findWorkflowForUser).toHaveBeenLastCalledWith(
			'target',
			call.user,
			['workflow:read', 'workflow:update'],
			{ ctx: call.ctx },
		);
		expect(collaboration.ensureWorkflowEditable).not.toHaveBeenCalled();
	});

	it('reports an invalid destination folder without returning its ID', async () => {
		finder.findWorkflowForUser.mockResolvedValue(current);
		workflows.update.mockRejectedValueOnce(new FolderNotFoundError('private detail'));
		const result = invoke('update_workflow', jsonUpdate);
		await expect(result).rejects.toThrow(/folder/);
		await expect(result).rejects.not.toThrow('private detail');
	});

	it.each([{ expectedVersionId: 'v1' }, { expectedUpdatedAt: '2026-04-01T00:00:00.000Z' }])(
		'rejects a stale draft: %o',
		async (stale) => {
			finder.findWorkflowForUser.mockResolvedValue(current);
			await expect(invoke('update_workflow', { ...jsonUpdate, ...stale })).rejects.toThrow(
				/changed.*get_workflow/,
			);
			await expect(invoke('update_workflow_from_code', { ...update, ...stale })).rejects.toThrow(
				/changed.*get_workflow/,
			);
		},
	);

	it('requires the token to allow draft updates even if the user has access', async () => {
		finder.findWorkflowForUser.mockResolvedValue(current);
		workflows.update.mockClear().mockResolvedValue(current);
		await expect(
			invoke('update_workflow_from_code', update, { ...call, scopes: ['workflow:read'] }),
		).rejects.toThrow(/not available/);
		expect(workflows.update).not.toHaveBeenCalled();
	});

	it('does not overwrite a draft that is open for editing', async () => {
		finder.findWorkflowForUser.mockResolvedValue(current);
		collaboration.ensureWorkflowEditable.mockRejectedValueOnce(new LockedError('private detail'));
		workflows.update.mockClear().mockResolvedValue(current);
		await expect(invoke('update_workflow_from_code', update)).rejects.toThrow(/editor/);
		expect(workflows.update).not.toHaveBeenCalled();
	});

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

	it('saves a pending list selection and reports the field to set up', async () => {
		const source = `const start = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Start' } });
const read = node({ type: 'n8n-nodes-base.googleSheets', version: 4.7, config: { name: 'Read Orders', parameters: {
  resource: 'sheet', operation: 'read',
  documentId: { __rl: true, mode: 'url', value: placeholder('Spreadsheet URL') },
  sheetName: { __rl: true, mode: 'name', value: 'Orders' }
} } });
export default workflow('orders', 'Orders').add(start).to(read);`;
		const sheets = mock<INodeType>({ description: {} });
		sheets.description.properties = [
			{
				displayName: 'Document',
				name: 'documentId',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				displayOptions: { show: { resource: ['sheet'] } },
				modes: [
					{ displayName: 'List', name: 'list', type: 'list' },
					{ displayName: 'URL', name: 'url', type: 'string' },
				],
			},
		];
		types.getByNameAndVersion
			.calledWith('n8n-nodes-base.googleSheets', 4.7)
			.mockReturnValue(sheets);
		creation.createWorkflow.mockImplementation(async (_, workflow) => workflow);

		const result = await invoke('create_workflow_from_code', { code: source });
		expect(creation.createWorkflow.mock.lastCall?.[1].nodes[1].parameters).toEqual({
			resource: 'sheet',
			operation: 'read',
			documentId: { __rl: true, mode: 'list', value: '' },
			sheetName: { __rl: true, mode: 'name', value: 'Orders' },
		});
		expect(result).toMatchObject({ warnings: [expect.stringMatching(/Read Orders.*documentId/)] });
	});

	it('resolves the active field using defaults without changing other values or adding defaults', async () => {
		const source = `const start = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Start' } });
const step = node({ type: 'example.lookup', version: 2, config: { name: 'Lookup', parameters: {
  project: { __rl: true, mode: 'id', value: placeholder('Pick a project') },
  folder: { __rl: true, mode: 'id', value: expr('{{ $json.folder }}') },
  record: { __rl: true, mode: 'list', value: 'row-1', cachedResultName: 'First' },
  file: { __rl: true, mode: 'id', value: placeholder('File ID') }
} } });
export default workflow('lookup', 'Lookup').add(start).to(step);`;
		const lookup = mock<INodeType>({ description: {} });
		const id = { displayName: 'ID', name: 'id', type: 'string' } as const;
		const list = { displayName: 'List', name: 'list', type: 'list' } as const;
		const locator = { type: 'resourceLocator', default: '', displayName: 'Item' } as const;
		lookup.description.properties = [
			{ displayName: 'Operation', name: 'operation', type: 'options', default: 'get' },
			...['project', 'folder', 'record'].map((name) => ({
				...locator,
				name,
				modes: [id, list],
				displayOptions: { show: { operation: ['get'] } },
			})),
			{
				...locator,
				name: 'file',
				modes: [id, list],
				displayOptions: { show: { operation: ['create'] } },
			},
			{ ...locator, name: 'file', modes: [id] },
		];
		types.getByNameAndVersion.calledWith('example.lookup', 2).mockReturnValue(lookup);
		finder.findWorkflowForUser.mockResolvedValue(current);
		workflows.update.mockImplementation(async (_, workflow) => workflow);

		const result = await invoke('update_workflow_from_code', { ...update, code: source });
		expect(workflows.update.mock.lastCall?.[1].nodes[1].parameters).toEqual({
			project: { __rl: true, mode: 'list', value: '' },
			folder: { __rl: true, mode: 'id', value: '={{ $json.folder }}' },
			record: { __rl: true, mode: 'list', value: 'row-1', cachedResultName: 'First' },
			file: { __rl: true, mode: 'id', value: '<__PLACEHOLDER_VALUE__File ID__>' },
		});
		expect(result).toMatchObject({ warnings: [expect.stringMatching(/Lookup.*project/)] });
	});

	it('reports a pending selection in a collection, including SDK-cleared list placeholders', async () => {
		const source = `const start = trigger({ type: 'example.trigger', version: 1, config: { name: 'Watch', parameters: {
  options: { source: { __rl: true, mode: 'list', value: placeholder('Source') } }
} } });
export default workflow('watch', 'Watch').add(start);`;
		const trigger = mock<INodeType>({ description: {} });
		trigger.description.properties = [
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				default: {},
				options: [
					{
						displayName: 'Source',
						name: 'source',
						type: 'resourceLocator',
						default: '',
						modes: [{ displayName: 'List', name: 'list', type: 'list' }],
					},
				],
			},
		];
		types.getByNameAndVersion.calledWith('example.trigger', 1).mockReturnValue(trigger);
		await expect(invoke('validate_workflow', { code: source })).resolves.toMatchObject({
			valid: true,
			warnings: expect.arrayContaining([expect.stringMatching(/Watch.*options\.source/)]),
		});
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

	it.each([{}, { section: 'parameters' }, { section: 'nodes' }])(
		'explains how to defer resource selection in the SDK guide: %o',
		async (input) => {
			await expect(invoke('get_workflow_sdk_reference', input)).resolves.toMatchObject({
				reference: expect.stringMatching(/mode: 'list', value: placeholder\(.*before running/),
			});
		},
	);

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

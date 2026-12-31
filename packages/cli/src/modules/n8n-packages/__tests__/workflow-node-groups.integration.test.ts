import { LicenseState } from '@n8n/backend-common';
import { createTeamProject, createWorkflow, testDb, testModules } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { WorkflowRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { GROUP_DESCRIPTION_MAX_LENGTH } from 'n8n-workflow';

import { createOwner } from '@test-integration/db/users';
import { LicenseMocker } from '@test-integration/license';
import { initNodeTypes } from '@test-integration/utils';

import { N8nPackagesService } from '../n8n-packages.service';
import type { ImportPackageRequest } from '../n8n-packages.types';
import { importPackageRequest } from './fixtures/import-request';
import { buildImportPackageBuffer, serializedWorkflow } from './fixtures/package-fixtures';
import { streamToBuffer } from './utils/tar-support';

let service: N8nPackagesService;
let workflowRepository: WorkflowRepository;

const licenseMocker = new LicenseMocker();

const nodes = [
	{
		id: 'manual-trigger',
		name: 'Manual Trigger',
		type: 'n8n-nodes-base.manualTrigger',
		typeVersion: 1,
		position: [0, 0] as [number, number],
		parameters: {},
	},
	{
		id: 'set-node',
		name: 'Set',
		type: 'n8n-nodes-base.set',
		typeVersion: 3.4,
		position: [200, 0] as [number, number],
		parameters: {},
	},
	{
		id: 'set-node-2',
		name: 'Set 2',
		type: 'n8n-nodes-base.set',
		typeVersion: 3.4,
		position: [400, 0] as [number, number],
		parameters: {},
	},
];

const groups = [
	{ id: 'group-1', name: 'Shape', nodeIds: ['set-node'], description: 'Shapes the payload' },
	{ id: 'group-2', name: 'Enrich', nodeIds: ['set-node-2'] },
];

beforeAll(async () => {
	await testModules.loadModules(['n8n-packages']);
	await testDb.init();
	await initNodeTypes();
	licenseMocker.mockLicenseState(Container.get(LicenseState));
	service = Container.get(N8nPackagesService);
	workflowRepository = Container.get(WorkflowRepository);
});

afterAll(async () => {
	await testDb.terminate();
});

beforeEach(async () => {
	await testDb.truncate(['WorkflowEntity', 'SharedWorkflow', 'ProjectRelation', 'Project']);
});

type ImportParams = { user: User; packageBuffer: Buffer } & Partial<
	Omit<ImportPackageRequest, 'user' | 'packageBuffer'>
>;

async function importPackage(params: ImportParams) {
	return await service.importPackage(
		importPackageRequest({ variableParentPolicy: 'project', ...params }),
	);
}

describe('workflow package import — node groups', () => {
	it('restores node groups after a real export and import', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const source = await createWorkflow(
			{ name: 'Grouped workflow', nodes, connections: {}, nodeGroups: groups },
			project,
		);

		const { stream } = await service.exportPackage({ user: owner, workflowIds: [source.id] });
		const packageBuffer = await streamToBuffer(stream);
		await workflowRepository.delete(source.id);

		const importer = await createOwner();
		const result = await importPackage({ user: importer, packageBuffer });

		const imported = await workflowRepository.findOneByOrFail({
			id: result.workflows[0].localId,
		});
		expect(imported.nodeGroups).toEqual(groups);
	});

	it('imports without groups when the package predates node groups', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'wf-legacy', name: 'Legacy workflow' }),
			]),
		});

		const imported = await workflowRepository.findOneByOrFail({
			id: result.workflows[0].localId,
		});
		expect(imported.nodeGroups).toEqual([]);
	});

	it('drops only the invalid groups and truncates an over-long description, keeping the import', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'wf-broken-groups',
					name: 'Workflow with broken groups',
					nodes,
					nodeGroups: [
						{ id: 'group-1', name: 'Missing node', nodeIds: ['node-that-is-not-here'] },
						// The canvas does not allow a trigger in a group.
						{ id: 'group-2', name: 'Trigger', nodeIds: ['manual-trigger'] },
						{
							id: 'group-3',
							name: 'Shape',
							nodeIds: ['set-node'],
							description: 'x'.repeat(GROUP_DESCRIPTION_MAX_LENGTH + 1),
						},
					],
				}),
			]),
		});

		const imported = await workflowRepository.findOneByOrFail({
			id: result.workflows[0].localId,
		});
		expect(imported.nodeGroups).toEqual([
			{
				id: 'group-3',
				name: 'Shape',
				nodeIds: ['set-node'],
				description: 'x'.repeat(GROUP_DESCRIPTION_MAX_LENGTH),
			},
		]);
	});
});

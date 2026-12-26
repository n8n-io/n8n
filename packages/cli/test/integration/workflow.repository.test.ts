import {
	createWorkflow,
	createWorkflowHistory,
	setActiveVersion,
	testDb,
} from '@n8n/backend-test-utils';
import { WorkflowRepository } from '@n8n/db';
import type { WorkflowEntity } from '@n8n/db';
import { Container } from '@n8n/di';
import type { VersionedWorkflowSettings } from 'n8n-workflow';

describe('WorkflowRepository', () => {
	let repository: WorkflowRepository;

	beforeAll(async () => {
		await testDb.init();
		repository = Container.get(WorkflowRepository);
	});

	beforeEach(async () => {
		await testDb.truncate(['WorkflowEntity']);
	});

	afterAll(async () => await testDb.terminate());

	async function activate(workflow: WorkflowEntity, versionSettings: VersionedWorkflowSettings) {
		await createWorkflowHistory(workflow, undefined, undefined, { settings: versionSettings });
		await setActiveVersion(workflow.id, workflow.versionId);
	}

	describe('getCountByEngine', () => {
		test('counts every workflow by its settings and active workflows by their active version', async () => {
			await createWorkflow({ settings: {} });
			await createWorkflow({ settings: { engineType: 'v2' } });
			await activate(await createWorkflow({ settings: { engineType: 'v2' } }), {
				engineType: 'v2',
			});
			// An old version without a stored engine runs on v1, whatever the draft says.
			await activate(await createWorkflow({ settings: { engineType: 'v2' } }), {});

			const counts = await repository.getCountByEngine();

			expect(counts).toEqual({
				total: { v1: 1, v2: 3 },
				active: { v1: 1, v2: 1 },
			});
		});

		test('leaves archived workflows out when asked to', async () => {
			await createWorkflow({ settings: {} });
			await createWorkflow({ settings: { engineType: 'v2' } });
			await createWorkflow({ settings: { engineType: 'v2' }, isArchived: true });
			await createWorkflow({ settings: {}, isArchived: true });

			expect(await repository.getCountByEngine()).toEqual({
				total: { v1: 2, v2: 2 },
				active: { v1: 0, v2: 0 },
			});
			expect(await repository.getCountByEngine({ excludeArchived: true })).toEqual({
				total: { v1: 1, v2: 1 },
				active: { v1: 0, v2: 0 },
			});
		});

		test('counts active workflows by their workflow settings when asked to', async () => {
			// Without version-scoped settings, production runs use the engine in the workflow settings.
			await activate(await createWorkflow({ settings: {} }), { engineType: 'v2' });
			await activate(await createWorkflow({ settings: {} }), {});
			// An inactive workflow does not count as active, whatever its settings say.
			await createWorkflow({ settings: { engineType: 'v2' } });

			expect(await repository.getCountByEngine()).toEqual({
				total: { v1: 2, v2: 1 },
				active: { v1: 1, v2: 1 },
			});
			expect(await repository.getCountByEngine({ activeEngineFrom: 'workflow' })).toEqual({
				total: { v1: 2, v2: 1 },
				active: { v1: 2, v2: 0 },
			});
		});

		test('returns zero counts on an empty instance', async () => {
			const counts = await repository.getCountByEngine();

			expect(counts).toEqual({
				total: { v1: 0, v2: 0 },
				active: { v1: 0, v2: 0 },
			});
		});
	});
});

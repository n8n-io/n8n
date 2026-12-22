import { createTeamProject, createWorkflow, testDb, testModules } from '@n8n/backend-test-utils';
import {
	AgentCustomFieldValue,
	CustomFieldDefinition,
	CustomFieldOption,
	WorkflowCustomFieldValue,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { createAgent } from '@test-integration/db/agents';

describe('Custom field values', () => {
	beforeAll(async () => {
		await testModules.loadModules(['agents']);
		await testDb.init();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it.each(['workflow', 'agent'] as const)(
		'loads the definition and option for %s values',
		async (resource) => {
			const db = Container.get(DataSource);
			const definition = await db.getRepository(CustomFieldDefinition).save({
				key: resource,
				label: 'Priority',
				type: 'single-select',
				appliesTo: [resource],
			});
			const option = await db.getRepository(CustomFieldOption).save({
				definitionId: definition.id,
				label: 'High',
				labelKey: 'high',
				position: 0,
			});
			const project = await createTeamProject();
			const repository = db.getRepository<WorkflowCustomFieldValue | AgentCustomFieldValue>(
				resource === 'workflow' ? WorkflowCustomFieldValue : AgentCustomFieldValue,
			);
			const owner =
				resource === 'workflow'
					? { workflowId: (await createWorkflow({}, project)).id }
					: { agentId: (await createAgent({ projectId: project.id })).id };
			const value = await repository.save({ ...owner, definition, option });

			const loaded = await repository.findOneOrFail({
				where: { id: value.id },
				relations: { definition: true, option: true },
			});
			expect(loaded.definition.id).toBe(definition.id);
			expect(loaded.option?.id).toBe(option.id);
		},
	);
});

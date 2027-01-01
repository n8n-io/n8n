import {
	createTeamProject,
	getPersonalProject,
	mockInstance,
	testModules,
} from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { v4 as uuid } from 'uuid';

import { Reset } from '@/commands/ldap/reset';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { KnowledgeCollection } from '@/modules/knowledge/entities';
import { KnowledgeCollectionRepository } from '@/modules/knowledge/repositories/knowledge-collection.repository';
import { Push } from '@/push';
import { Telemetry } from '@/telemetry';
import { setupTestCommand } from '@test-integration/utils/test-command';

import { createLdapUser } from '../../shared/db/users';

mockInstance(Telemetry);
mockInstance(Push);
mockInstance(LoadNodesAndCredentials);

beforeAll(async () => {
	await testModules.loadModules(['knowledge', 'agents']);
});

const command = setupTestCommand(Reset);

// The command starts the modules once per process, so this file runs it once.
test('moves the knowledge collections of the LDAP users to the project', async () => {
	const collectionRepository = Container.get(KnowledgeCollectionRepository);
	const teamProject = await createTeamProject();
	for (const [index, email] of ['lina@ldap.test', 'leo@ldap.test'].entries()) {
		const user = await createLdapUser({ email, role: { slug: 'global:member' } }, uuid());
		const personalProject = await getPersonalProject(user);
		await collectionRepository.insertShared(
			{
				name: 'Notes',
				description: 'Notes',
				slug: `notes_${index}`,
				projectId: personalProject.id,
				createdById: user.id,
			},
			{},
		);
	}

	await command.run([`--projectId=${teamProject.id}`]);

	const moved = await Container.get(DataSource)
		.getRepository(KnowledgeCollection)
		.findBy({ projectId: teamProject.id });
	// The second collection to move gets its slug in the name.
	expect(moved.map((collection) => collection.name).sort()).toEqual([
		'Notes',
		expect.stringMatching(/^Notes \(notes_[01]\)$/),
	]);
});

import type { LicenseState } from '@n8n/backend-common';
import type { TelemetryProxy } from '@n8n/backend-services';
import { createTeamProject, testDb } from '@n8n/backend-test-utils';
import { ProjectRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { createAdmin, createOwner } from '@test-integration/db/users';

import { createSearchProjectsTool } from '../tools/search-projects.tool';

beforeAll(async () => {
	await testDb.init();
});

afterAll(async () => {
	await testDb.terminate();
});

test('search_projects includes team projects an instance admin did not create', async () => {
	const owner = await createOwner();
	const admin = await createAdmin();
	await createTeamProject('Engineering', admin);
	// CONTEXT-763: Instance admins have full access without an explicit project role.
	await createTeamProject('Marketing', owner);
	const tool = createSearchProjectsTool(
		admin,
		Container.get(ProjectRepository),
		mock<LicenseState>({ isTeamProjectsLicensed: () => true }),
		mock<TelemetryProxy>(),
	);

	const { structuredContent } = await tool.handler({ type: 'team' });

	expect(structuredContent?.data).toContainEqual(expect.objectContaining({ name: 'Engineering' }));
	expect(structuredContent?.data).toContainEqual(expect.objectContaining({ name: 'Marketing' }));
});

import type { LicenseState } from '@n8n/backend-common';
import type { TelemetryProxy } from '@n8n/backend-services';
import {
	createTeamProject,
	getPersonalProject,
	linkUserToProject,
	testDb,
} from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { ProjectService } from '@/services/project.service.ee';
import { createAdmin, createMember, createOwner } from '@test-integration/db/users';

import { createSearchProjectsTool } from '../tools/search-projects.tool';

beforeAll(async () => {
	await testDb.init();
});

beforeEach(async () => {
	await testDb.truncate(['User', 'Project']);
});

afterAll(async () => {
	await testDb.terminate();
});

const searchProjects = (user: User) =>
	createSearchProjectsTool(
		user,
		Container.get(ProjectService),
		mock<LicenseState>({ isTeamProjectsLicensed: () => true }),
		mock<TelemetryProxy>(),
	);

test('search_projects includes team projects an instance admin did not create', async () => {
	const owner = await createOwner();
	const admin = await createAdmin();
	await createTeamProject('Engineering', admin);
	await createTeamProject('Marketing', owner);

	const tool = searchProjects(admin);

	expect((await tool.handler({})).structuredContent).toMatchObject({
		data: expect.arrayContaining([expect.objectContaining({ name: 'Marketing' })]),
		count: 4,
	});
	expect((await tool.handler({ type: 'team' })).structuredContent).toMatchObject({
		data: [{ name: 'Engineering' }, { name: 'Marketing' }],
		count: 2,
	});
});

test('an owner can find an exact match outside the first page without a project role', async () => {
	const owner = await createOwner();
	const admin = await createAdmin();
	await createTeamProject('Archive Marketing', owner);
	const marketing = await createTeamProject('Marketing', admin);

	const { structuredContent } = await searchProjects(owner).handler({
		query: 'marketing',
		limit: 1,
	});

	expect(structuredContent).toMatchObject({
		data: [{ id: marketing.id, matchType: 'exact' }],
		count: 2,
	});
});

test('members see their personal project and joined teams but cannot find other teams by name', async () => {
	const owner = await createOwner();
	const member = await createMember();
	const personal = await getPersonalProject(member);
	const shared = await createTeamProject('Engineering', owner);
	await linkUserToProject(member, shared, 'project:viewer');
	await createTeamProject('Marketing', owner);
	const tool = searchProjects(member);

	expect((await tool.handler({})).structuredContent).toMatchObject({
		data: [{ id: shared.id }, { id: personal.id }],
		count: 2,
	});
	expect((await tool.handler({ query: 'Marketing' })).structuredContent).toEqual({
		teamProjectsEnabled: true,
		data: [],
		count: 0,
	});
});

import { createProjectListItem, createProjectSharingData, createTestProject } from './utils';

const shared = createProjectSharingData();

it.each(['personal', 'team'] as const)(
	'starts the %s list after the shared fixture in each test',
	(projectType) => {
		const projects = [shared, createProjectListItem(projectType), createTestProject()];

		expect(projects.map(({ id, name, type }) => [id, name, type])).toEqual([
			['fixture-project-1', 'Project 1', 'personal'],
			['fixture-project-2', 'Project 2', projectType],
			['fixture-project-3', 'Project 3', 'team'],
		]);
		for (const project of projects) {
			expect(project.createdAt).toBe('2024-01-01T00:00:00.000Z');
			expect(project.updatedAt).toBe('2024-01-02T00:00:00.000Z');
		}
	},
);

it('keeps explicit project details, including a null name', () => {
	const details = {
		id: 'custom-id',
		name: null,
		createdAt: '2025-06-01T00:00:00.000Z',
		updatedAt: '2025-06-05T00:00:00.000Z',
	} as const;

	expect(createProjectSharingData(details)).toMatchObject(details);
	expect(createProjectListItem({ ...details, role: 'project:admin' })).toMatchObject({
		...details,
		role: 'project:admin',
	});
	expect(createTestProject(details)).toMatchObject(details);
});

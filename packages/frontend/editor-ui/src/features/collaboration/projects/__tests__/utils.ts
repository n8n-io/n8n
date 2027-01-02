import type {
	Project,
	ProjectListItem,
	ProjectSharingData,
	ProjectType,
} from '@/features/collaboration/projects/projects.types';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';

// Keep IDs for file-level fixtures. Reuse only the numbers that a test allocates.
let projectNumber = 0;
beforeEach(() => {
	const start = projectNumber;
	return () => {
		projectNumber = start;
	};
});

export function createProjectSharingData(
	data?: ProjectType | Partial<ProjectSharingData>,
): ProjectSharingData {
	const number = ++projectNumber;
	return {
		id: `fixture-project-${number}`,
		name: `Project ${number}`,
		icon: { type: 'icon', value: 'folder' },
		type: ProjectTypes.Personal,
		createdAt: '2024-01-01T00:00:00.000Z',
		updatedAt: '2024-01-02T00:00:00.000Z',
		...(typeof data === 'string' ? { type: data } : data),
	};
}

export function createProjectListItem(
	data?: ProjectType | Partial<ProjectListItem>,
): ProjectListItem {
	return {
		...createProjectSharingData(),
		role: 'project:editor',
		...(typeof data === 'string' ? { type: data } : data),
	};
}

export function createTestProject(data: Partial<Project> = {}): Project {
	return {
		...createProjectSharingData(ProjectTypes.Team),
		relations: [],
		scopes: [],
		rolesManaged: false,
		...data,
	};
}

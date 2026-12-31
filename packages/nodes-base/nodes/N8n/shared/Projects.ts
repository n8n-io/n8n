import type { ILoadOptionsFunctions, INodePropertyOptions } from 'n8n-workflow';
import { requestPath } from 'n8n-workflow';

import { apiRequestAllItems } from './GenericFunctions';

interface Project {
	id: string;
	name: string;
	type: string;
}

export async function getTeamProjects(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	const projects: Project[] = await apiRequestAllItems.call(this, 'GET', requestPath`projects`, {});
	return projects
		.filter(({ type }) => type === 'team')
		.map(({ id, name }) => ({ name, value: id }))
		.sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

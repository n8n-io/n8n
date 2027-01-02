import type { ILoadOptionsFunctions, INodePropertyOptions } from 'n8n-workflow';
import { requestPath } from 'n8n-workflow';

import { apiRequest } from './GenericFunctions';

export async function getCommunityPackages(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	const packages: Array<{ packageName: string; installedVersion: string }> = await apiRequest.call(
		this,
		'GET',
		requestPath`community-packages`,
		{},
	);

	return packages
		.map(({ packageName, installedVersion }) => ({
			name: packageName,
			value: packageName,
			description: installedVersion,
		}))
		.sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

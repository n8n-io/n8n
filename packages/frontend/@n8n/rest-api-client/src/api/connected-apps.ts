import type { ListConnectedAppsResponseDto } from '@n8n/api-types';

import type { IRestApiContext } from '../types';
import { makeRestApiRequest } from '../utils';

export async function getConnectedApps(
	context: IRestApiContext,
	options: { ownership: 'mine' | 'all'; take: number; skip: number; name?: string },
): Promise<ListConnectedAppsResponseDto> {
	return await makeRestApiRequest(context, 'GET', '/connected-apps', options);
}

/** `userId` names the user whose access to end; the default is the current user. */
export async function revokeConnectedApp(
	context: IRestApiContext,
	clientId: string,
	userId?: string,
): Promise<{ success: boolean }> {
	return await makeRestApiRequest(
		context,
		'DELETE',
		`/connected-apps/${encodeURIComponent(clientId)}`,
		userId ? { userId } : undefined,
	);
}

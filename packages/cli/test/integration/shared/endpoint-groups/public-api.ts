import { PUBLIC_API_REST_PATH_SEGMENT } from '../constants';
import type { EndpointGroupLoader } from '../types';

export const publicApiEndpoints: EndpointGroupLoader = async ({ app }) => {
	const { loadPublicApiVersions } = await import('@/public-api/index.js');
	const { apiRouters } = await loadPublicApiVersions(PUBLIC_API_REST_PATH_SEGMENT);
	app.use(...apiRouters);
};

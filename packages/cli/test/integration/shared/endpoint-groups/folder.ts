import type { EndpointGroupLoader } from '../types';

export const folderEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/folder.controller.js');
};

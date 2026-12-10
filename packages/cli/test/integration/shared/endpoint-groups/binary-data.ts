import type { EndpointGroupLoader } from '../types';

export const binaryDataEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/binary-data.controller.js');
};

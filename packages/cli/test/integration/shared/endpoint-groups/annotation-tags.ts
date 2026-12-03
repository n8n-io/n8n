import type { EndpointGroupLoader } from '../types';

export const annotationTagsEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/annotation-tags.controller.ee.js');
};

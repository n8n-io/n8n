import type { EndpointGroupLoader } from '../types';

export const workflowReviewsEndpoints: EndpointGroupLoader = async () => {
	await import('@/modules/workflow-reviews.ee/workflow-reviews.module.js');
};

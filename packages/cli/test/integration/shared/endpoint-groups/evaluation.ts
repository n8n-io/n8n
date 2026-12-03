import type { EndpointGroupLoader } from '../types';

export const evaluationEndpoints: EndpointGroupLoader = async () => {
	await import('@/evaluation.ee/test-runs.controller.ee.js');
};

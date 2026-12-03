import type { EndpointGroupLoader } from '../types';

export const workflowHistoryEndpoints: EndpointGroupLoader = async () => {
	await import('@/workflows/workflow-history/workflow-history.controller.js');
};

import type { EndpointGroupLoader } from '../types';

export const workflowDependenciesEndpoints: EndpointGroupLoader = async () => {
	await import('@/modules/workflow-index/workflow-dependency.controller.js');
};

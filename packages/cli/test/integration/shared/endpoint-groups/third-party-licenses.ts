import type { EndpointGroupLoader } from '../types';

export const thirdPartyLicensesEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/third-party-licenses.controller.js');
};

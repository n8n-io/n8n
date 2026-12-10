import type { EndpointGroupLoader } from '../types';

export const invitationsEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/invitation.controller.js');
};

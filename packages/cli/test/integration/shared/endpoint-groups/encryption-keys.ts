import type { EndpointGroupLoader } from '../types';

export const encryptionKeysEndpoints: EndpointGroupLoader = async () => {
	await import('@/modules/encryption-key-manager/encryption-key.controller.js');
};

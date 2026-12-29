import { Container } from '@n8n/di';

import { ControllerRegistryMetadata } from './controller-registry-metadata';
import type { Controller } from './types';

/**
 * Sends the JSON response body of a Public API route in chunks, so a large body does not block
 * the event loop. The body is the same as without the decorator.
 */
export const StreamJsonResponse = (): MethodDecorator => (target, handlerName) => {
	const routeMetadata = Container.get(ControllerRegistryMetadata).getRouteMetadata(
		target.constructor as Controller,
		String(handlerName),
	);
	routeMetadata.streamJsonResponse = true;
};

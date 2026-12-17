import { Container } from '@n8n/di';

import { ControllerRegistryMetadata } from './controller-registry-metadata';
import type { Controller } from './types';

/**
 * Keeps a Public API route out of the generated OpenAPI spec and `/discover`.
 * The route still registers and runs with all of its checks.
 */
export const ApiHidden = (): MethodDecorator => (target, handlerName) => {
	const routeMetadata = Container.get(ControllerRegistryMetadata).getRouteMetadata(
		target.constructor as Controller,
		String(handlerName),
	);
	routeMetadata.hiddenFromSpec = true;
};

import { Container } from '@n8n/di';

import { ControllerRegistryMetadata } from './controller-registry-metadata';
import type { Controller } from './types';

/** Keeps a public API route out of the generated OpenAPI spec. The route still serves requests. */
export const HiddenFromSpec = (): MethodDecorator => (target, handlerName) => {
	const routeMetadata = Container.get(ControllerRegistryMetadata).getRouteMetadata(
		target.constructor as Controller,
		String(handlerName),
	);
	routeMetadata.hiddenFromSpec = true;
};

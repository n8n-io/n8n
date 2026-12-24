import { Container } from '@n8n/di';

import { ControllerRegistryMetadata } from './controller-registry-metadata';
import type { Controller } from './types';

/** While `isEnabled` returns false, the route answers 404, before authentication and the scope checks. */
export const EnabledWhen =
	(isEnabled: () => boolean): MethodDecorator =>
	(target, handlerName) => {
		const routeMetadata = Container.get(ControllerRegistryMetadata).getRouteMetadata(
			target.constructor as Controller,
			String(handlerName),
		);
		routeMetadata.enabledWhen = isEnabled;
	};

import { Container } from '@n8n/di';

import { ApiHidden } from '../api-hidden';
import { ControllerRegistryMetadata } from '../controller-registry-metadata';
import { Get } from '../route';
import type { Controller } from '../types';

describe('@ApiHidden Decorator', () => {
	let controllerRegistryMetadata: ControllerRegistryMetadata;

	beforeEach(() => {
		vi.resetAllMocks();
		Container.reset();

		controllerRegistryMetadata = new ControllerRegistryMetadata();
		Container.set(ControllerRegistryMetadata, controllerRegistryMetadata);
	});

	it('marks only the decorated route as hidden from the spec', () => {
		class TestController {
			@Get('/')
			@ApiHidden()
			hidden() {}

			@Get('/visible')
			visible() {}
		}

		const hiddenRoute = controllerRegistryMetadata.getRouteMetadata(
			TestController as Controller,
			'hidden',
		);
		const visibleRoute = controllerRegistryMetadata.getRouteMetadata(
			TestController as Controller,
			'visible',
		);
		expect(hiddenRoute.hiddenFromSpec).toBe(true);
		expect(visibleRoute.hiddenFromSpec).toBeUndefined();
	});
});

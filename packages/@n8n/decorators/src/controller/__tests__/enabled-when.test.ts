import { Container } from '@n8n/di';

import { ControllerRegistryMetadata } from '../controller-registry-metadata';
import { EnabledWhen } from '../enabled-when';
import type { Controller } from '../types';

describe('@EnabledWhen Decorator', () => {
	let controllerRegistryMetadata: ControllerRegistryMetadata;

	beforeEach(() => {
		controllerRegistryMetadata = new ControllerRegistryMetadata();
		Container.set(ControllerRegistryMetadata, controllerRegistryMetadata);
	});

	it('should set the condition on route metadata', () => {
		const isEnabled = () => true;

		class TestController {
			@EnabledWhen(isEnabled)
			testMethod() {}
		}

		const routeMetadata = controllerRegistryMetadata.getRouteMetadata(
			TestController as Controller,
			'testMethod',
		);

		expect(routeMetadata.enabledWhen).toBe(isEnabled);
	});
});

import { Container } from '@n8n/di';

import { ControllerRegistryMetadata } from '../controller-registry-metadata';
import { Get } from '../route';
import { StreamJsonResponse } from '../stream-json-response';
import type { Controller } from '../types';

describe('@StreamJsonResponse Decorator', () => {
	let controllerRegistryMetadata: ControllerRegistryMetadata;

	beforeEach(() => {
		vi.resetAllMocks();
		Container.reset();

		controllerRegistryMetadata = new ControllerRegistryMetadata();
		Container.set(ControllerRegistryMetadata, controllerRegistryMetadata);
	});

	it('marks only the decorated route to stream its JSON response', () => {
		class TestController {
			@Get('/')
			@StreamJsonResponse()
			streamed() {}

			@Get('/plain')
			plain() {}
		}

		const streamedRoute = controllerRegistryMetadata.getRouteMetadata(
			TestController as Controller,
			'streamed',
		);
		const plainRoute = controllerRegistryMetadata.getRouteMetadata(
			TestController as Controller,
			'plain',
		);
		expect(streamedRoute.streamJsonResponse).toBe(true);
		expect(plainRoute.streamJsonResponse).toBeUndefined();
	});
});

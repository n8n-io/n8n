import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';

import { ModelUsageController } from '../model-usage.controller';

describe('ModelUsageController route metadata', () => {
	const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		ModelUsageController as never,
	);
	const routes = Array.from(metadata.routes.entries()).map(([handlerName, route]) => ({
		handlerName,
		route,
	}));

	it('mounts the calls and the summary under /model-usage', () => {
		expect(metadata.basePath).toBe('/model-usage');
		expect(routes.map(({ handlerName, route }) => [handlerName, route.method, route.path])).toEqual(
			[
				['listCalls', 'get', '/calls'],
				['getSummary', 'get', '/summary'],
			],
		);
	});

	it.each(routes)('$handlerName needs the global modelUsage:read scope', ({ route }) => {
		expect(route.accessScope).toEqual({ scope: 'modelUsage:read', globalOnly: true });
	});
});

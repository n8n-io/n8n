import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { ProtectedResourceRegistry } from '@n8n/backend-services/auth';
import { BackendModule, type ModuleInterface } from '@n8n/decorators';
import { Container } from '@n8n/di';

@BackendModule({ name: 'mcp', instanceTypes: ['main'] })
export class McpModule implements ModuleInterface {
	async init() {
		const { McpProtectedResource } = await import('./mcp-protected-resource.js');
		const resource = Container.get(McpProtectedResource);
		await import('./management.controller.js');
		const { InstanceAuthentication } = await import('./authentication.js');
		const { createCatalog } = await import('./instance.js');
		const catalog = createCatalog(resource);
		Container.get(ProtectedResourceRegistry).register(resource);
		const { McpTransport } = await import('./transport.js');
		const { McpAudit } = await import('./audit.js');
		const { Telemetry } = await import('../../telemetry/index.js');
		const logger = Container.get(Logger);
		Container.set(
			McpTransport,
			new McpTransport(
				Container.get(InstanceAuthentication),
				resource,
				logger,
				catalog,
				new McpAudit(Container.get(EventService), Container.get(Telemetry), logger),
			),
		);
	}

	async settings() {
		const { McpSettingsService } = await import('./mcp.settings.service.js');
		const { McpProtectedResource } = await import('./mcp-protected-resource.js');
		return {
			...(await Container.get(McpSettingsService).getFrontendSettings()),
			serverUrl: Container.get(McpProtectedResource).getResourceUrl(),
		};
	}
}

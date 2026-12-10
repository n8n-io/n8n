import { Container } from '@n8n/di';
import type { EndpointGroupLoader } from '../types';

export const otelEndpoints: EndpointGroupLoader = async () => {
	const { OtelService } = await import('@/modules/otel/otel.service.js');
	await Container.get(OtelService).init();
	await import('@/modules/otel/otel-settings.controller.js');
};

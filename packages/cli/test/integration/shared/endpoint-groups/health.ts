import { testDb } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { resolveBackendHealthEndpointPath } from '@/utils/health-endpoint.util';
import type { EndpointGroupLoader } from '../types';

export const healthEndpoints: EndpointGroupLoader = ({ app }) => {
	const globalConfig = Container.get(GlobalConfig);
	const healthPath = resolveBackendHealthEndpointPath(globalConfig);
	const readinessPath = `${healthPath}/readiness`;

	app.get(readinessPath, (_req, res) => {
		testDb.isReady()
			? res.status(200).send({ status: 'ok' })
			: res.status(503).send({ status: 'error' });
	});
};

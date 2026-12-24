import { randomUUID } from 'node:crypto';
import { GenericContainer, Wait } from 'testcontainers';

import { TEST_CONTAINER_IMAGES } from '../../test-containers';
import type { HelperContext, Service, ServiceMeta, ServiceResult } from '../types';

import { createGymTenant, providers, type GymTenant } from './tenant';

export type { GymTenant } from './tenant';
export type { SlackBlock, SlackMessage, SlackHelper } from './slack';
export type { AnthropicHelper } from './anthropic';

const PORT = 8080;
const CA_PATH = '/tmp/gym-ca.pem';

type GymResult = ServiceResult<ServiceMeta> & { tenant: GymTenant };

export const gym: Service<GymResult> = {
	description: 'AI Gym',
	async start(network, projectName, _options, ctx) {
		const harnessToken = randomUUID();
		const container = await new GenericContainer(TEST_CONTAINER_IMAGES.gym)
			.withEnvironment({ GYM_HARNESS_TOKEN: harnessToken })
			.withCommand([
				'--mode',
				'gym',
				'--shell',
				'reference',
				'--bind',
				'0.0.0.0',
				'--https-port',
				'443',
				'--dns-port',
				'0',
				'--max-tenants',
				'32',
			])
			.withNetwork(network)
			.withNetworkAliases('gym')
			.withExposedPorts(PORT)
			.withWaitStrategy(Wait.forHttp('/_sim/v1/ca.pem', PORT).forStatusCode(200))
			.withLabels({
				'com.docker.compose.project': projectName,
				'com.docker.compose.service': 'gym',
			})
			.withName(`${projectName}-gym`)
			.start();
		ctx?.registerContainer?.(container);
		const apiUrl = `http://${container.getHost()}:${container.getMappedPort(PORT)}/_sim/v1`;
		const response = await fetch(`${apiUrl}/ca.pem`);
		if (!response.ok) throw new Error('Cannot read the Gym CA');
		return {
			container,
			tenant: await createGymTenant(apiUrl, harnessToken),
			meta: {
				n8nHostnames: Object.values(providers).map(({ hostname }) => hostname),
				n8nFilesToMount: [{ content: await response.text(), target: CA_PATH }],
			},
		};
	},
	env: () => ({ NODE_EXTRA_CA_CERTS: CA_PATH }),
};

export function createGymHelper(ctx: HelperContext) {
	const result = ctx.serviceResults.gym as GymResult | undefined;
	if (!result) throw new Error('Gym service not found');
	return result.tenant;
}

declare module '../types' {
	interface ServiceHelpers {
		gym: GymTenant;
	}
}

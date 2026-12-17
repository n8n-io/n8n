import type { Gym } from '@n8n/ai-gym';
import type {
	InstanceAiEvalSimAdminRequest,
	InstanceAiEvalSimAdminResult,
	InstanceAiEvalSimRequestRequest,
	InstanceAiEvalSimRequestResult,
} from '@n8n/api-types';
import { OutboundHttp } from '@n8n/backend-network';
import { Container, Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';

import type { SimTenant } from './sim-request-guard';

/**
 * The AI Gym (`@n8n/ai-gym`) that simulates the services of eval runs, in this process.
 * It loads on the first use, so an instance that runs no simulated-services eval never
 * loads it.
 */
@Service()
export class EvalSimGym {
	private gym: Promise<Gym> | undefined;

	private async load(): Promise<Gym> {
		let sdk: typeof import('@n8n/ai-gym');
		try {
			// oxlint-disable-next-line import-x-alias/no-extraneous-dependencies -- not a dependency of n8n yet: the eval deployment installs it
			sdk = await import('@n8n/ai-gym');
		} catch (error) {
			throw new OperationalError(
				'Simulated-services runs need the @n8n/ai-gym package on the eval instance',
				{ cause: error },
			);
		}
		// Nodes filter by the real time (messages of the last day, a polling trigger).
		return await sdk.Gym.create({ clock: 'wall' });
	}

	private async get(): Promise<Gym> {
		this.gym ??= this.load();
		try {
			return await this.gym;
		} catch (error) {
			this.gym = undefined;
			throw error;
		}
	}

	/** One request to the gym's admin API: the eval harness seeds and reads a run's tenant with it. */
	async admin(request: InstanceAiEvalSimAdminRequest): Promise<InstanceAiEvalSimAdminResult> {
		return await (await this.get()).admin(request.method, request.path, request.body);
	}

	/**
	 * One request to a simulated service, answered by the tenant in this process. A request to
	 * any other host is refused.
	 */
	async request(request: InstanceAiEvalSimRequestRequest): Promise<InstanceAiEvalSimRequestResult> {
		const tenant = await this.tenant(request.tenant);
		const client = Container.get(OutboundHttp).requests();
		const response: unknown = await tenant.run(
			{ unmatched: 'block' },
			async () =>
				await client.request({
					method: request.method,
					url: request.url,
					headers: request.headers,
					body: request.body,
					json: typeof request.body === 'object',
					ignoreHttpStatusErrors: true,
					returnFullResponse: true,
					disableFollowRedirect: true,
				}),
		);
		if (!isRecord(response) || typeof response.statusCode !== 'number') {
			throw new OperationalError('The simulated service gave no answer with a status');
		}
		return { status: response.statusCode, body: response.body };
	}

	/** The tenant that the eval harness created for a run. */
	async tenant(id: string): Promise<SimTenant> {
		return await (await this.get()).tenant(id);
	}
}

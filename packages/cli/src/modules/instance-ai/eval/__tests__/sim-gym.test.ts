import { InstanceAiEvalSimAdminRequest, InstanceAiEvalSimRequestRequest } from '@n8n/api-types';
import { OutboundHttp } from '@n8n/backend-network';
import { Container } from '@n8n/di';

import { EvalSimGym } from '../sim-gym';

const create = vi.fn();
vi.mock('@n8n/ai-gym', () => ({ Gym: { create } }));

describe('EvalSimGym', () => {
	const gym = { admin: vi.fn(), tenant: vi.fn() };

	beforeEach(() => {
		vi.clearAllMocks();
		create.mockResolvedValue(gym);
	});

	it('loads the gym one time, on the first use, with the clock of the host', async () => {
		const simGym = new EvalSimGym();
		expect(create).not.toHaveBeenCalled();
		const tenant = { run: vi.fn() };
		gym.tenant.mockResolvedValue(tenant);
		gym.admin.mockResolvedValue({ status: 201, body: { id: 'ev-1' } });

		const answer = await simGym.admin(
			new InstanceAiEvalSimAdminRequest({
				method: 'POST',
				path: '/_sim/v1/tenants',
				body: { id: 'ev-1' },
			}),
		);

		expect(answer).toEqual({ status: 201, body: { id: 'ev-1' } });
		expect(gym.admin).toHaveBeenCalledWith('POST', '/_sim/v1/tenants', { id: 'ev-1' });
		await expect(simGym.tenant('ev-1')).resolves.toBe(tenant);
		expect(create).toHaveBeenCalledTimes(1);
		expect(create).toHaveBeenCalledWith({ clock: 'wall' });
	});

	it("sends a request to a simulated service inside the run's tenant", async () => {
		const send = vi.fn().mockResolvedValue({ statusCode: 200, body: { ok: true } });
		vi.spyOn(Container.get(OutboundHttp), 'requests').mockReturnValue(
			// Only `request` is used.
			{ request: send } as unknown as ReturnType<OutboundHttp['requests']>,
		);
		const tenant = {
			run: vi.fn(async (_options: unknown, fn: () => Promise<unknown>) => await fn()),
		};
		gym.tenant.mockResolvedValue(tenant);

		const answer = await new EvalSimGym().request(
			new InstanceAiEvalSimRequestRequest({
				tenant: 'ev-1',
				method: 'GET',
				url: 'https://slack.com/api/conversations.list',
				headers: { authorization: 'Bearer t' },
			}),
		);

		expect(answer).toEqual({ status: 200, body: { ok: true } });
		expect(gym.tenant).toHaveBeenCalledWith('ev-1');
		// A request to any other host must not leave the process.
		expect(tenant.run).toHaveBeenCalledWith({ unmatched: 'block' }, expect.any(Function));
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({
				method: 'GET',
				url: 'https://slack.com/api/conversations.list',
				headers: { authorization: 'Bearer t' },
				ignoreHttpStatusErrors: true,
				disableFollowRedirect: true,
			}),
		);
	});

	it('tries to load the gym again after a failed load', async () => {
		const simGym = new EvalSimGym();
		create.mockRejectedValueOnce(new Error('Unable to locate aigym.node'));

		await expect(simGym.tenant('ev-1')).rejects.toThrow('Unable to locate aigym.node');
		await simGym.tenant('ev-1');

		expect(create).toHaveBeenCalledTimes(2);
	});
});

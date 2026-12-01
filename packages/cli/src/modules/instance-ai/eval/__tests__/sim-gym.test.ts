import { InstanceAiEvalSimAdminRequest } from '@n8n/api-types';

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

	it('tries to load the gym again after a failed load', async () => {
		const simGym = new EvalSimGym();
		create.mockRejectedValueOnce(new Error('Unable to locate aigym.node'));

		await expect(simGym.tenant('ev-1')).rejects.toThrow('Unable to locate aigym.node');
		await simGym.tenant('ev-1');

		expect(create).toHaveBeenCalledTimes(2);
	});
});

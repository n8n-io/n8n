import { tenantName } from '../tenant-name';

const RUN_ID = 'ltdwum3qiehg7aub-f82a1cfb-e372-46fc-9974-63f308db6a32';

describe('tenantName', () => {
	it('prefixes the run id, cleans it and ends with a hash', () => {
		expect(tenantName('Agent_1/Chat')).toMatch(/^guard-agent-1-chat-[0-9a-f]{8}$/);
	});

	it('keeps a long run id within the 63 characters that the gym accepts', () => {
		const name = tenantName(RUN_ID);

		expect(name.length).toBeLessThanOrEqual(63);
		expect(name).toMatch(/^[a-z0-9-]+$/);
	});

	it('gives the same name for the same run id and a different name for another one', () => {
		expect(tenantName(RUN_ID)).toBe(tenantName(RUN_ID));
		expect(tenantName(`${RUN_ID}-a`)).not.toBe(tenantName(`${RUN_ID}-b`));
	});
});

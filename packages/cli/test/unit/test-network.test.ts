import nock from 'nock';

it('refuses unmocked external requests in the unit worker', async () => {
	await expect(fetch('https://unmocked.invalid/unit')).rejects.toThrow(/Disallowed net connect/);
});

it('can still use a mocked response', async () => {
	nock('https://mocked.invalid').get('/unit').reply(200, 'offline');
	const response = await fetch('https://mocked.invalid/unit');
	expect(await response.text()).toBe('offline');
});

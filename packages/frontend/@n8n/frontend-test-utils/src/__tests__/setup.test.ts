describe('unit test network', () => {
	it('blocks an external fetch even after the test removes a stub', async () => {
		vi.stubGlobal('fetch', async () => Response.json({ ready: true }));
		try {
			const response = await fetch('https://unmocked.invalid/test');
			expect(await response.json()).toEqual({ ready: true });
		} finally {
			vi.unstubAllGlobals();
		}
		await expect(fetch('https://unmocked.invalid/test')).rejects.toThrow(/Disallowed net connect/);
	});
});

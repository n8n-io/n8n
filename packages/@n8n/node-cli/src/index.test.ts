const loaded = vi.hoisted(() => ({ n8nWorkflow: false }));

vi.mock('n8n-workflow', async (importOriginal) => {
	loaded.n8nWorkflow = true;
	return await importOriginal();
});

describe('commands', () => {
	it('does not load n8n-workflow when the CLI starts', async () => {
		await import('./index.js');

		expect(loaded.n8nWorkflow).toBe(false);
	});
});

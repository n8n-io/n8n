import { describe, expect, test } from 'vitest';

import { attach, processHandles } from './sut';

test('stops only the selected process when names share a prefix', async () => {
	const running = new Set(['worker-10', 'worker-1']);
	const [worker] = processHandles({
		processUrls: [{ name: 'worker-1', role: 'worker', url: 'http://localhost:5678' }],
		containers: [...running].map((name) => ({
			getName: () => `/${name}`,
			stop: async () => running.delete(name),
		})),
	});

	await worker.stop();
	expect([...running]).toEqual(['worker-10']);
});

describe('attach', () => {
	test('reads the endpoints from the environment', () => {
		const sut = attach({
			N8N_BASE_URL: 'http://localhost:5678',
			N8N_EDITOR_URL: 'http://localhost:8080',
		});

		expect(sut).toMatchObject({
			ownership: 'attached',
			url: 'http://localhost:5678',
			editorUrl: 'http://localhost:8080',
			internalUrl: 'http://localhost:5678',
			mainUrls: [],
			processes: [{ role: 'main', name: 'main', url: 'http://localhost:5678' }],
		});
		expect(sut.stack).toBeUndefined();
	});

	test('requires a backend URL', () => {
		expect(() => attach({})).toThrow('N8N_BASE_URL is required');
	});

	test('denies a reset without a grant', async () => {
		const sut = attach({ N8N_BASE_URL: 'http://localhost:5678' });

		await expect(sut.reset()).rejects.toThrow('Reset is not permitted on this environment');
	});

	test('names a missing service', () => {
		const sut = attach({ N8N_BASE_URL: 'http://localhost:5678' });

		expect(() => sut.services.mailpit).toThrow(
			'Service "mailpit" is not available on an attached environment',
		);
	});

	test('never stops the instance', async () => {
		const sut = attach({ N8N_BASE_URL: 'http://localhost:5678' });

		await expect(sut.stop()).resolves.toBeUndefined();
	});
});

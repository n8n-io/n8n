import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, expect, test, vi } from 'vitest';

import { collectBackendCoverage } from './backend-v8-coverage';
import { BACKEND_BOOT_DIR, BACKEND_BY_SPEC_DIR } from '../coverage-options';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('@playwright/test', () => ({
	request: { newContext: async () => ({ post, [Symbol.asyncDispose]: async () => {} }) },
}));
vi.mock('../coverage-options', async (importOriginal) => {
	const original = await importOriginal<typeof import('../coverage-options')>();
	const { mkdtempSync } = await import('node:fs');
	const { tmpdir } = await import('node:os');
	const dir = mkdtempSync(join(tmpdir(), 'backend-coverage-'));
	return { ...original, BACKEND_BY_SPEC_DIR: dir, BACKEND_BOOT_DIR: join(dir, '_boot') };
});

const specDir = join(BACKEND_BY_SPEC_DIR, 'schedule');
function raws(dir: string) {
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((f) => f.endsWith('.json'))
		.sort()
		.map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as unknown);
}
function reply(data: object, status = 200) {
	post.mockResolvedValueOnce({ status: () => status, json: async () => ({ data }) });
}
beforeEach(() => {
	post.mockReset();
	rmSync(BACKEND_BY_SPEC_DIR, { recursive: true, force: true });
});
afterAll(() => rmSync(BACKEND_BY_SPEC_DIR, { recursive: true, force: true }));

test('does not attribute the first window of an unexpected new process to the test', async () => {
	reply({ success: true });
	reply({ success: true, boot: true, result: ['mixed'] });
	await collectBackendCoverage('http://localhost', 'schedule', 'case1', async () => {});
	expect(raws(specDir)).toEqual([]);
	expect(raws(BACKEND_BOOT_DIR)).toEqual([{ result: ['mixed'] }]);
});

test.each([
	[200, false],
	[503, true],
] as const)(
	'runs the test without collecting a stale window after start returns %i and success=%s',
	async (status, success) => {
		reply({ success }, status);
		reply({ success: true, boot: false, result: ['stale'] });
		let ran = false;
		await collectBackendCoverage('http://localhost', 'schedule', 'case1', async () => {
			ran = true;
		});
		expect(ran).toBe(true);
		expect(raws(specDir)).toEqual([]);
	},
);

test('keeps both test windows and separates both process starts across a restart', async () => {
	reply({ success: true, boot: ['cold'] });
	reply({ success: true, boot: false, result: ['activate'] });
	reply({ success: true, boot: ['reboot'] });
	reply({ success: true, boot: false, result: ['verify'] });
	await collectBackendCoverage('http://localhost', 'schedule', 'case1', async (coverage) => {
		await coverage?.beforeRestart();
		await coverage?.afterRestart();
	});
	expect(raws(specDir)).toEqual([{ result: ['activate'] }, { result: ['verify'] }]);
	expect(raws(BACKEND_BOOT_DIR)).toEqual([{ result: ['cold'] }, { result: ['reboot'] }]);
});

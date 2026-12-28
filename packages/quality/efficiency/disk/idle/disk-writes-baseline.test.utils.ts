import { setTimeout as sleep } from 'node:timers/promises';
import type { N8NStack } from 'n8n-playwright/containers';
import { test, expect } from 'n8n-playwright/containers';
import { attachMetric } from 'n8n-playwright/metrics';

const SETTLE_MS = 30_000;
const WINDOW_MS = 60_000;

async function readWriteCounters(container: N8NStack['containers'][number]) {
	const { exitCode, output } = await container.exec(['cat', '/sys/fs/cgroup/io.stat']);
	expect(exitCode).toBe(0);
	expect(output).toMatch(/\bwios=\d+/);
	expect(output).toMatch(/\bwbytes=\d+/);

	const sum = (field: string) =>
		[...output.matchAll(new RegExp(`\\b${field}=(\\d+)`, 'g'))].reduce(
			(total, [, value]) => total + Number(value),
			0,
		);
	return { operations: sum('wios'), bytes: sum('wbytes') };
}

export function runDiskWritesBaseline({
	name,
	owner,
	maxWritesPerSecond,
}: {
	name: string;
	owner: string;
	maxWritesPerSecond: number;
}) {
	test.describe(
		`Idle Disk Writes · ${name}`,
		{ annotation: [{ type: 'owner', description: owner }] },
		() => {
			test(`Idle baseline · ${name}`, async ({ n8nContainer }, testInfo) => {
				const [main] = n8nContainer.findContainers(/-n8n(-main-1)?$/);
				await sleep(SETTLE_MS);
				const before = await readWriteCounters(main);
				await sleep(WINDOW_MS);
				const after = await readWriteCounters(main);
				expect(after.operations).toBeGreaterThanOrEqual(before.operations);
				expect(after.bytes).toBeGreaterThanOrEqual(before.bytes);

				const seconds = WINDOW_MS / 1000;
				const writesPerSecond = (after.operations - before.operations) / seconds;
				const kibPerSecond = (after.bytes - before.bytes) / 1024 / seconds;

				await attachMetric(
					testInfo,
					`${name}-disk-writes-per-second-baseline`,
					writesPerSecond,
					'ops/s',
				);
				await attachMetric(
					testInfo,
					`${name}-disk-write-kib-per-second-baseline`,
					kibPerSecond,
					'KiB/s',
				);

				console.log(
					`[${name.toUpperCase()} IDLE] Disk writes: ${writesPerSecond.toFixed(2)} ops/s | ` +
						`${kibPerSecond.toFixed(1)} KiB/s`,
				);

				expect(writesPerSecond).toBeLessThanOrEqual(maxWritesPerSecond);
			});
		},
	);
}

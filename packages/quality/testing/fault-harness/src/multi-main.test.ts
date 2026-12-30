import { currentLeader, leadershipEvents } from './multi-main';
import { finishedAt, logs, type Container } from './process';
import type { HarnessStack } from './stack';

vi.mock('./process', async (importOriginal) => ({
	...(await importOriginal<typeof import('./process')>()),
	finishedAt: vi.fn(),
	logs: vi.fn(),
}));

const T0 = Date.parse('2026-12-24T10:00:00.000Z');

interface Main {
	name: string;
	ledAt?: number;
	exitedAt?: number;
}

const harnessWith = (mains: Main[]): HarnessStack => {
	const byId = (container: Container) => mains.find(({ name }) => name === container.getId());
	vi.mocked(finishedAt).mockImplementation(async (container) => byId(container)?.exitedAt);
	vi.mocked(logs).mockImplementation(async (container) => {
		const ledAt = byId(container)?.ledAt;
		return ledAt === undefined
			? ''
			: `[fault-harness] ${new Date(ledAt).toISOString()} pid=1 hit leader-takeover {}\n`;
	});
	const containers = mains.map(({ name }) => ({
		name,
		role: 'main',
		container: { getId: () => name },
	}));
	return { n8nContainers: () => containers } as unknown as HarnessStack;
};

describe('leadershipEvents', () => {
	it('ends the term of a leader that exited', async () => {
		const harness = harnessWith([
			{ name: 'main', ledAt: T0, exitedAt: T0 + 500 },
			{ name: 'main-2', ledAt: T0 + 4000 },
		]);

		expect(await leadershipEvents(harness)).toEqual([
			{ instance: 'main', at: T0, role: 'leader' },
			{ instance: 'main', at: T0 + 500, role: 'follower' },
			{ instance: 'main-2', at: T0 + 4000, role: 'leader' },
		]);
	});
});

describe('currentLeader', () => {
	it('finds a main that leads again after an exit', async () => {
		const harness = harnessWith([
			{ name: 'main', ledAt: T0 + 4000, exitedAt: T0 + 500 },
			{ name: 'main-2' },
		]);

		const { leader, followers } = await currentLeader(harness);

		expect([leader.name, ...followers.map(({ name }) => name)]).toEqual(['main', 'main-2']);
	});
});

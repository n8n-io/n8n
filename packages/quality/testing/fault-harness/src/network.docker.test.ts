import { network } from './network';
import type { Container } from './process';
import { HarnessStack, stopAllStacks } from './stack';

const CONNECT = `const net = require('net');
const [host, port] = process.argv.slice(1);
const started = Date.now();
const socket = net.connect(Number(port), host);
socket.on('connect', () => { console.log(Date.now() - started); process.exit(0); });
socket.on('error', () => { console.log('error'); process.exit(0); });
setTimeout(() => { console.log('timeout'); process.exit(0); }, 2000);`;

async function connectMs(container: Container, host = 'postgres', port = 5432) {
	const { output } = await container.exec(['node', '-e', CONNECT, host, String(port)]);
	return output.trim().split('\n').at(-1);
}

afterEach(async () => await stopAllStacks());

describe('network faults', () => {
	it('delays, cuts and restores only the link from main to Postgres', async () => {
		const harness = await HarnessStack.start({
			name: 'network',
			workers: 1,
			runners: 'internal',
			scale: 1,
		});
		const main = harness.main();
		const postgres = harness.container(/-postgres$/);
		expect(Number(await connectMs(main))).toBeLessThan(200);

		await network.delay(main, postgres, 400);
		expect(Number(await connectMs(main))).toBeGreaterThanOrEqual(400);

		await network.cut(main, postgres);
		expect(await connectMs(main)).toBe('timeout');
		expect(Number(await connectMs(main, 'redis', 6379))).toBeLessThan(200);

		await network.restore(main);
		expect(Number(await connectMs(main))).toBeLessThan(200);
	});
});

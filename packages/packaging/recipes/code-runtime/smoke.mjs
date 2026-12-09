/** Starts each runtime of the mounted volume as the code daemon does. */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

const REGISTRY_PATH = '/mnt/code-runtime/runtimes.json';
const CONTROL_FD = 3;
const READY_MESSAGE = '{"type":"ready"}';
const RUN_TIMEOUT_MS = 30_000;

/** The task folder does not exist, so the runtime answers with an error and the test needs no task input. */
const START_MESSAGE = { type: 'start', taskId: 'smoke', dir: '/work/no-task' };

/** Returns a function that gives the next line, or `undefined` after the stream ends. */
function createLineReader(stream) {
	const lines = createInterface({ input: stream })[Symbol.asyncIterator]();
	return async () => (await lines.next()).value;
}

/** Returns `undefined` for a line that is not a JSON object. */
function taskIdOf(line) {
	try {
		return JSON.parse(line).taskId;
	} catch {
		return undefined;
	}
}

async function checkReady(nextMessage) {
	const message = await nextMessage();
	if (message !== READY_MESSAGE) {
		throw new Error('The runtime did not send the ready message', { cause: message });
	}
}

async function checkAnswer(control, nextMessage) {
	control.write(`${JSON.stringify(START_MESSAGE)}\n`);
	const message = await nextMessage();
	if (taskIdOf(message) !== START_MESSAGE.taskId) {
		throw new Error('The runtime did not answer the start message', { cause: message });
	}
}

/** A runtime must send the ready message, answer a start message, then stop when its control socket closes. */
async function checkRuntime([executable, ...args]) {
	const runtime = spawn(executable, args, {
		stdio: ['ignore', 'inherit', 'inherit', 'pipe'],
		timeout: RUN_TIMEOUT_MS,
	});
	const exit = once(runtime, 'exit');
	const control = runtime.stdio[CONTROL_FD];
	const nextMessage = createLineReader(control);
	try {
		await checkReady(nextMessage);
		await checkAnswer(control, nextMessage);
	} finally {
		control.end();
	}
	const [exitCode] = await exit;
	if (exitCode !== 0) {
		throw new Error('The runtime did not stop when its control socket closed', {
			cause: exitCode,
		});
	}
}

const registry = JSON.parse(await readFile(REGISTRY_PATH, 'utf8'));
for (const { command } of Object.values(registry)) {
	await checkRuntime(command);
}

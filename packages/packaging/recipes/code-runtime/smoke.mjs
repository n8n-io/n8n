/** Starts each runtime of the mounted volume as the code daemon does. */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual } from 'node:util';

const REGISTRY_PATH = '/mnt/code-runtime/runtimes.json';
const CONTROL_FD = 3;
const READY_MESSAGE = '{"type":"ready"}';
const RUN_TIMEOUT_MS = 30_000;

const TASK_ID = 'smoke';
const TASK_INPUT_PATH = join(import.meta.dirname, 'smoke-task.json');
/** The result of the code in the task input. */
const EXPECTED_RESULT = [{ json: { sum: 3 } }];

/** Returns a function that gives the next line, or `undefined` after the stream ends. */
function createLineReader(stream) {
	const lines = createInterface({ input: stream })[Symbol.asyncIterator]();
	return async () => (await lines.next()).value;
}

/** Returns an empty object for a line that is not a JSON object. */
function parseMessage(line) {
	try {
		return JSON.parse(line) ?? {};
	} catch {
		return {};
	}
}

/** Writes a task folder as the code daemon does, and returns its path. */
async function writeTaskDirectory() {
	const directory = await mkdtemp(join(process.cwd(), 'task-'));
	await mkdir(join(directory, 'in'));
	await mkdir(join(directory, 'out'));
	await copyFile(TASK_INPUT_PATH, join(directory, 'in', 'task.json'));
	return directory;
}

async function checkReady(nextMessage) {
	const message = await nextMessage();
	if (message !== READY_MESSAGE) {
		throw new Error('The runtime did not send the ready message', { cause: message });
	}
}

async function checkTask(control, nextMessage) {
	const directory = await writeTaskDirectory();
	control.write(`${JSON.stringify({ type: 'start', taskId: TASK_ID, dir: directory })}\n`);
	const message = await nextMessage();
	const { type, taskId } = parseMessage(message);
	if (type !== 'done' || taskId !== TASK_ID) {
		throw new Error('The runtime did not complete the task', { cause: message });
	}
	const resultFile = await readFile(join(directory, 'out', 'result.json'), 'utf8');
	const { status, result } = parseMessage(resultFile);
	if (status !== 'success' || !isDeepStrictEqual(result, EXPECTED_RESULT)) {
		throw new Error('The task gave a wrong result', { cause: resultFile });
	}
}

/** A runtime must send the ready message, run a task with the right result, then stop when its control socket closes. */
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
		await checkTask(control, nextMessage);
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

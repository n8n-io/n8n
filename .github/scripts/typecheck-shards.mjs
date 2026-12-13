import { readFileSync } from 'node:fs';

const cached = (task) => task.cache?.status === 'HIT';
const filters = (tasks) => tasks.map((task) => `--filter=${task.package}`).join(' ');

// The editor needs the runner's memory to itself. Alternate the similarly sized
// Vue module checks, starting on the other runner so a single module never waits for the editor.
export function typecheckShards(tasks) {
	const checks = tasks.filter(
		(task) => task.task === 'typecheck' && task.command !== '<NONEXISTENT>',
	);
	const editor = checks.find((task) => task.package === 'n8n-editor-ui');
	const main = [];
	const afterEditor = [];
	let moduleCount = 0;
	for (const task of checks) {
		if (task === editor) continue;
		const isModule = /^packages\/modules\/[^/]+\/frontend$/.test(task.directory);
		if (isModule) moduleCount++;
		const onEditor =
			task.directory.startsWith('packages/frontend/') || (isModule && moduleCount % 2 === 0);
		const target = editor && onEditor ? afterEditor : main;
		target.push(task);
	}

	// A hit only changes scheduling. Turbo still checks every result on the runner.
	// Keep the editor alone even if its cache entry disappears after planning.
	if (editor && (cached(editor) || main.every(cached))) {
		afterEditor.push(...main);
		main.length = 0;
	}

	const shards = [];
	if (main.length) shards.push({ filters: filters(main) });
	if (editor) {
		const shard = { filters: '--filter=n8n-editor-ui' };
		if (afterEditor.length) shard.afterEditor = filters(afterEditor);
		shards.push(shard);
	}
	if (!shards.length) return [{ name: 'Typecheck (No affected packages)' }];
	return shards.map((shard, index) => ({
		name: shards.length === 1 ? 'Typecheck' : `Typecheck (${index + 1}/${shards.length})`,
		...shard,
	}));
}

if (import.meta.main) {
	const { tasks } = JSON.parse(readFileSync(0, 'utf8'));
	console.log(`shards=${JSON.stringify(typecheckShards(tasks))}`);
}

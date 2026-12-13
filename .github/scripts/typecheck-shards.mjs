import { readFileSync } from 'node:fs';

// The editor needs the runner's memory to itself. Alternate the similarly sized
// Vue module checks, starting on Main so a single module never waits for the editor.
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
		target.push(`--filter=${task.package}`);
	}

	const shards = [];
	if (main.length) shards.push({ name: 'Main', filters: main.join(' ') });
	if (editor) {
		const shard = { name: 'Editor', filters: '--filter=n8n-editor-ui' };
		if (afterEditor.length) shard.afterEditor = afterEditor.join(' ');
		shards.push(shard);
	}
	return shards.length ? shards : [{ name: 'No affected packages' }];
}

if (import.meta.main) {
	const { tasks } = JSON.parse(readFileSync(0, 'utf8'));
	console.log(`shards=${JSON.stringify(typecheckShards(tasks))}`);
}

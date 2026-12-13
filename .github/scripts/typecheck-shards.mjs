import { readFileSync } from 'node:fs';

// The editor needs the runner's memory to itself. Once it finishes, use that
// runner for the shared frontend packages. Feature modules stay on Main.
export function typecheckShards(tasks) {
	const checks = tasks.filter(
		(task) => task.task === 'typecheck' && task.command !== '<NONEXISTENT>',
	);
	const editor = checks.find((task) => task.package === 'n8n-editor-ui');
	const main = [];
	const shared = [];
	for (const task of checks) {
		if (task === editor) continue;
		const target = editor && task.directory.startsWith('packages/frontend/') ? shared : main;
		target.push(`--filter=${task.package}`);
	}

	const shards = [];
	if (main.length) shards.push({ name: 'Main', filters: main.join(' ') });
	if (editor) {
		const shard = { name: 'Editor', filters: '--filter=n8n-editor-ui' };
		if (shared.length) shard.shared = shared.join(' ');
		shards.push(shard);
	}
	return shards.length ? shards : [{ name: 'No affected packages' }];
}

if (import.meta.main) {
	const { tasks } = JSON.parse(readFileSync(0, 'utf8'));
	console.log(`shards=${JSON.stringify(typecheckShards(tasks))}`);
}

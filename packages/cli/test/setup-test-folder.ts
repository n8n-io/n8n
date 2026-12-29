import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

process.env.N8N_ENCRYPTION_KEY = 'test_key';

const baseDir = join(tmpdir(), 'n8n-tests/');
mkdirSync(baseDir, { recursive: true });

const testDir = mkdtempSync(baseDir);
mkdirSync(join(testDir, '.n8n'));
process.env.N8N_USER_FOLDER = testDir;
process.env.N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS = 'true';

writeFileSync(
	join(testDir, '.n8n/config'),
	JSON.stringify({ encryptionKey: 'test_key', instanceId: '123' }),
	{
		encoding: 'utf-8',
		mode: 0o600,
	},
);

const remove = (target: string) => {
	try {
		rmSync(target, { recursive: true, force: true });
	} catch {
		// Windows locks a file that is still open. Cleanup must not fail a test.
	}
};

const worker = globalThis as typeof globalThis & { n8nTestFolders?: Set<string> };
if (!worker.n8nTestFolders) {
	const folders = new Set<string>();
	worker.n8nTestFolders = folders;
	// A background thread of a test file can still use its folder, so keep it until the exit.
	process.once('exit', () => folders.forEach(remove));
}
worker.n8nTestFolders.add(testDir);

// Setup hooks run last, after the test file closed its database.
afterAll(() => {
	for (const end of ['', '-wal', '-shm']) remove(join(testDir, `.n8n/database.sqlite${end}`));
});

// This is needed to ensure that `process.env` overrides in tests
// are set before any of the config classes are instantiated.
// TODO: delete this after we are done migrating everything to config classes
import '@/config';

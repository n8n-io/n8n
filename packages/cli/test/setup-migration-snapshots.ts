/**
 * Vitest global setup for the migration tests. The test files of one run share
 * snapshots of the database, so each file replays only the migrations that no
 * earlier file ran. Set N8N_TEST_DISABLE_MIGRATION_SNAPSHOTS=1 to opt out.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function setup() {
	if (process.env.N8N_TEST_DISABLE_MIGRATION_SNAPSHOTS === '1') return;
	const dir = mkdtempSync(join(tmpdir(), 'n8n-migration-snapshots-'));
	process.env.N8N_TEST_MIGRATION_SNAPSHOT_DIR = dir;
	return () => rmSync(dir, { recursive: true, force: true });
}

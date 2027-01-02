import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import 'reflect-metadata';
import { Tournament } from '@n8n/tournament';
import { Expression } from 'n8n-workflow';

Expression.registerLegacyEvaluator(Tournament);

const originalUserFolder = process.env.N8N_USER_FOLDER;
const testUserFolder = mkdtempSync(join(tmpdir(), 'n8n-core-test-'));

process.env.N8N_USER_FOLDER = testUserFolder;

const removeTestUserFolder = () => rmSync(testUserFolder, { recursive: true, force: true });

afterAll(() => {
	if (originalUserFolder === undefined) {
		delete process.env.N8N_USER_FOLDER;
	} else {
		process.env.N8N_USER_FOLDER = originalUserFolder;
	}

	removeTestUserFolder();
	process.off('exit', removeTestUserFolder);
});

// Best-effort cleanup for runs interrupted before afterAll executes (SIGINT/worker kill).
process.on('exit', removeTestUserFolder);

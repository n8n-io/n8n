#!/usr/bin/env zx

import path from 'path';
import { fs } from 'zx';

/**
 * Creates the needed directories so the permissions get set correctly.
 */
export function setup({ runDir }) {
	const neededDirs = [
		'n8n-engine-api',
		'n8n-engine-orchestrator',
		'n8n-engine-step-worker1',
		'n8n-engine-step-worker2',
		'n8n-main',
		'postgres',
		'storage',
	];

	for (const dir of neededDirs) {
		fs.ensureDirSync(path.join(runDir, dir));
	}
}

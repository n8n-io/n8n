import { runDiskWritesBaseline } from './disk-writes-baseline.test.utils';
import { test } from 'n8n-playwright/containers';

test.use({
	capability: {
		env: {
			N8N_DISABLED_MODULES: 'execution-ledger',
		},
	},
});

runDiskWritesBaseline({
	name: 'idle-no-execution-ledger',
	owner: 'Core Application',
	maxWritesPerSecond: 1.3,
});

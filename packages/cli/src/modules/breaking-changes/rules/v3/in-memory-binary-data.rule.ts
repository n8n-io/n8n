import { BreakingChangeRule } from '@n8n/decorators';

import { NOT_AFFECTED_INSTANCE } from '../../detection-report';
import type {
	BreakingChangeRuleMetadata,
	IBreakingChangeInstanceRule,
	InstanceDetectionReport,
} from '../../types';
import { BreakingChangeCategory } from '../../types';

@BreakingChangeRule({ version: 'v3' })
export class InMemoryBinaryDataRule implements IBreakingChangeInstanceRule {
	id: string = 'in-memory-binary-data-v3';

	getMetadata(): BreakingChangeRuleMetadata {
		return {
			version: 'v3',
			title: 'In-memory binary data storage is removed',
			description:
				'The in-memory binary data storage mode (`default`) is removed. Before you update, set N8N_DEFAULT_BINARY_DATA_MODE to `filesystem`, `s3` or `database`.',
			category: BreakingChangeCategory.infrastructure,
			impact: 'behaviorChanges',
		};
	}

	async detect(): Promise<InstanceDetectionReport> {
		// read the env var directly - `default` is no longer a valid config value,
		// so `BinaryDataConfig.mode` can never hold it
		if (process.env.N8N_DEFAULT_BINARY_DATA_MODE !== 'default') {
			return { isAffected: false, instanceIssues: [], recommendations: [] };
		}

		return {
			isAffected: true,
			instanceIssues: [
				{
					title: 'Binary data is stored in memory',
					description:
						'This instance stores binary data in memory (`default` mode), which is removed in the new version.',
					level: 'warning',
				},
			],
			recommendations: [
				{
					action: 'Switch to `database` mode',
					description:
						'Set N8N_DEFAULT_BINARY_DATA_MODE=database before updating. A separate engine process cannot use this mode.',
				},
				{
					action: 'Switch to `filesystem` mode',
					description:
						'Set N8N_DEFAULT_BINARY_DATA_MODE=filesystem before updating, and make sure the disk has enough capacity. In queue mode or multi-main mode, every n8n process must read and write the same shared directory.',
				},
				{
					action: 'Switch to `s3` mode',
					description:
						'Set N8N_DEFAULT_BINARY_DATA_MODE=s3 before updating. This mode needs a license that includes it and an S3 bucket configuration.',
				},
			],
		};
	}
}

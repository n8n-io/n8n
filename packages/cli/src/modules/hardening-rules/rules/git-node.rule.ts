import { Service } from '@n8n/di';

import type { HardeningRuleInfo } from '../hardening-rule.types';
import { NodeHardeningRule } from './node-hardening-rule';

@Service()
export class GitNodeRule extends NodeHardeningRule {
	readonly nodeType = 'n8n-nodes-base.git';

	getMetadata(): HardeningRuleInfo {
		return {
			id: 'git-node-risk',
			description:
				'The Git node is deprecated because it can run arbitrary code on the host. It will be removed in the next major release.',
		};
	}
}

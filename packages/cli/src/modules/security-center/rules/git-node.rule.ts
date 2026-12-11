import { Service } from '@n8n/di';

import type { SecurityRuleInfo } from '../security-rule.types';
import { NodeSecurityRule } from './node-security-rule';

@Service()
export class GitNodeRule extends NodeSecurityRule {
	readonly nodeType = 'n8n-nodes-base.git';

	getMetadata(): SecurityRuleInfo {
		return {
			id: 'git-node-risk',
			description:
				'The Git node is deprecated because it can run arbitrary code on the host. It will be removed in the next major release.',
		};
	}
}

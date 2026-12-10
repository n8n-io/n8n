import { Service } from '@n8n/di';

import type { SecurityRuleInfo } from '../security-rule.types';
import { NodeSecurityRule } from './node-security-rule';

@Service()
export class GitNodeRule extends NodeSecurityRule {
	readonly nodeType = 'n8n-nodes-base.git';

	getMetadata(): SecurityRuleInfo {
		return {
			id: 'git-node-risk',
			title: 'Git node',
			description:
				'Git node is risky and may be used to fetch and run any arbitrary code in the host system. It will be disabled in the next major release, consider disabling it today.',
			severity: 'high',
			showBanner: true,
			bannerText:
				'Your instance uses the risky Git node, which may be used to fetch and run any arbitrary code in the host system. It will be disabled in the next major release, consider disabling it today.',
		};
	}
}

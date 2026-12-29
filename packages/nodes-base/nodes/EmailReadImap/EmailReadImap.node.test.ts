import { EmailReadImap } from './EmailReadImap.node';

describe('EmailReadImap', () => {
	it('shows the email trigger icon in every version', () => {
		const node = new EmailReadImap();

		for (const version of Object.values(node.nodeVersions)) {
			expect(version.description.icon).toBe('node:email-trigger');
		}
	});
});

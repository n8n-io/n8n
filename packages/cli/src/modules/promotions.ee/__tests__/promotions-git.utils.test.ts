import {
	buildPromotionBranchName,
	buildPromotionCaPathConfig,
	checkoutBranchName,
} from '../promotions-git.utils';

describe('promotions-git.utils', () => {
	describe('buildPromotionBranchName', () => {
		it('uses an ISO timestamp that is valid in a Git ref', () => {
			const branchName = buildPromotionBranchName(new Date('2026-09-01T10:15:30.123Z'));

			expect(branchName).toBe('n8n-promotion/2026-09-01T10-15-30-123Z');
		});
	});

	describe('buildPromotionCaPathConfig', () => {
		const originalEnv = process.env;

		beforeEach(() => {
			process.env = { ...originalEnv };
			delete process.env.GIT_SSL_CAPATH;
			delete process.env.SSL_CERT_DIR;
		});

		afterEach(() => {
			process.env = originalEnv;
		});

		it('trusts the custom certificates of the n8n process through SSL_CERT_DIR', () => {
			process.env.SSL_CERT_DIR = '/opt/custom-certificates';

			expect(buildPromotionCaPathConfig()).toEqual(['http.sslCAPath=/opt/custom-certificates']);
		});

		it('leaves the CA path to GIT_SSL_CAPATH when it is set', () => {
			process.env.GIT_SSL_CAPATH = '/certs';
			process.env.SSL_CERT_DIR = '/opt/custom-certificates';

			expect(buildPromotionCaPathConfig()).toEqual([]);
		});

		it('adds nothing without SSL_CERT_DIR', () => {
			expect(buildPromotionCaPathConfig()).toEqual([]);
		});
	});

	describe('checkoutBranchName', () => {
		it('reads the branch an Apply config imports from', () => {
			const branch = checkoutBranchName({
				direction: 'apply',
				settings: { schemaVersion: 1, branchName: 'dev' },
			});

			expect(branch).toBe('dev');
		});

		it('reads the base branch a Promote config starts from', () => {
			const branch = checkoutBranchName({
				direction: 'promote',
				settings: {
					schemaVersion: 1,
					baseBranchName: 'staging',
					// The branch a promotion creates is never the checkout branch.
					createBranchOnPromotion: true,
				},
			});

			expect(branch).toBe('staging');
		});
	});
});

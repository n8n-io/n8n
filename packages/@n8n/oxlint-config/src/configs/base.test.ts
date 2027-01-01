import assert from 'node:assert/strict';
import { beforeEach, it } from 'node:test';

// Node.js runs a module once for each URL, so each test imports with its own query.
const importBase = async (query: string) => await import(`./base.js?${query}`);

beforeEach(() => {
	delete process.env.OXLINT_TSGOLINT_PATH;
	delete process.env.TSRS_LINT_RUN_EXTERNAL_CODE;
});

it('lets Oxlint find `tsrs-lint`, and allows `tsrs-lint` to start Vize', async () => {
	await importBase('default');

	assert.equal(process.env.OXLINT_TSGOLINT_PATH, undefined);
	assert.equal(process.env.TSRS_LINT_RUN_EXTERNAL_CODE, '1');
});

it('keeps a value that is already set', async () => {
	process.env.TSRS_LINT_RUN_EXTERNAL_CODE = '0';
	await importBase('preset');

	assert.equal(process.env.TSRS_LINT_RUN_EXTERNAL_CODE, '0');
});

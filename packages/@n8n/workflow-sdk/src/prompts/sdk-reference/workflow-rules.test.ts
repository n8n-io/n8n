import { WORKFLOW_RULES } from './workflow-rules';

describe('WORKFLOW_RULES', () => {
	it('forbids synthesized credential ids and requires exact ids from availableCredentials', () => {
		expect(WORKFLOW_RULES).toContain('creds:');
		expect(WORKFLOW_RULES).toContain('availableCredentials');
		expect(WORKFLOW_RULES).toContain('list_credentials');
		expect(WORKFLOW_RULES).toContain('exact ID');
		expect(WORKFLOW_RULES).toMatch(/Never invent IDs/i);
		expect(WORKFLOW_RULES).toContain('mock-*');
	});

	it('guards against alwaysOutputData misuse and combining it with continueErrorOutput', () => {
		expect(WORKFLOW_RULES).toMatch(/do NOT add `alwaysOutputData: true` by default/i);
		expect(WORKFLOW_RULES).toMatch(/do NOT put an IF gate before `splitInBatches` or `filter`/i);
		expect(WORKFLOW_RULES).toMatch(/NEVER combine it with `onError: 'continueErrorOutput'`/i);
	});

	it('connects duplicate item-flow symptoms to executeOnce', () => {
		expect(WORKFLOW_RULES).toContain('`executeOnce: true`');
		expect(WORKFLOW_RULES).toContain('multi-item sources');
		expect(WORKFLOW_RULES).toContain('summary notifications');
		expect(WORKFLOW_RULES).toContain('shared-context fetches');
		expect(WORKFLOW_RULES).toContain('N×M multiplication');
	});

	it('requires raw HTTP body parameters for XML and SOAP payloads', () => {
		expect(WORKFLOW_RULES).toContain('XML/SOAP');
		expect(WORKFLOW_RULES).toContain('`sendBody: true`');
		expect(WORKFLOW_RULES).toContain("`contentType: 'raw'`");
		expect(WORKFLOW_RULES).toContain('`rawContentType`');
		expect(WORKFLOW_RULES).toContain('Never put XML/SOAP in `jsonBody`');
		expect(WORKFLOW_RULES).toContain("`specifyBody: 'json'`");
	});

	it('requires action nodes after predicate-only routing', () => {
		expect(WORKFLOW_RULES).toContain('Filters/IFs only route');
		expect(WORKFLOW_RULES).toContain('wire requested side-effect nodes on the matching branch');
	});

	it('requires a mark-as-handled or Data Table deduplication step when a polling trigger feeds a create/write action', () => {
		expect(WORKFLOW_RULES).toMatch(/Polling triggers.*feeding create\/write actions/i);
		expect(WORKFLOW_RULES).toContain('prevent duplicates');
		expect(WORKFLOW_RULES).toContain('mark handled AFTER create succeeds');
		expect(WORKFLOW_RULES).toContain('check seen IDs in a Data Table before create');
		expect(WORKFLOW_RULES).toContain('insert only AFTER create succeeds');
	});
});

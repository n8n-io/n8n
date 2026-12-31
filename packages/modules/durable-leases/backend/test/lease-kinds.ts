import type { LeaseKeyFields } from '@n8n/leases';

declare module '@n8n/leases' {
	interface LeaseKeys {
		'test-kind': Pick<LeaseKeyFields, 'workflowId'>;
		'other-kind': Pick<LeaseKeyFields, 'workflowId'>;
		'kind-a': Pick<LeaseKeyFields, 'workflowId'>;
		'kind-b': Pick<LeaseKeyFields, 'workflowId'>;
		chaos: Pick<LeaseKeyFields, 'workflowId'>;
	}
}

import { Logger } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { Memoized } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { ICredentialTestFunctions, IWorkflowExecuteAdditionalData } from 'n8n-workflow';

import { proxyRequestToAxios } from './utils/request-helpers/legacy-request-adapter'; // This bypasses the index barrel on purpose
import { getSSHTunnelFunctions } from './utils/ssh-tunnel-helper-functions';

export class CredentialTestContext implements ICredentialTestFunctions {
	readonly helpers: ICredentialTestFunctions['helpers'];

	// `additionalData` carries the SSRF bridge so credential tests that issue
	// requests honour the same egress policy as regular node execution.
	constructor(additionalData?: IWorkflowExecuteAdditionalData) {
		this.helpers = {
			...getSSHTunnelFunctions(),
			request: async (uriOrObject: string | object, options?: object) => {
				// oxlint-disable-next-line typescript/no-deprecated
				return await proxyRequestToAxios(
					undefined,
					additionalData,
					undefined,
					uriOrObject,
					options,
				);
			},
			getSecureEgressFilter: (useDefaultSsrfPolicy) =>
				Container.get(OutboundHttp).egressFilter(useDefaultSsrfPolicy),
		};
	}

	@Memoized
	get logger() {
		return Container.get(Logger);
	}
}

export type ExecutionKindV2 = 'workflow_v1' | 'workflow_v2' | 'agent_run';

export type StepKindV2 = 'graph' | 'spawned' | 'recorded';

export type TrustSourceV2 = 'cp-sts' | 'local' | 'external-broker';

export type AuthMethodV2 =
	| 'session-cookie'
	| 'api-key'
	| 'oauth'
	| 'internal-sts'
	| 'webhook-secret'
	| 'anonymous';

export interface PrincipalRefV2 {
	readonly id: string;
	readonly type: 'person' | 'service' | 'agent';
	readonly email?: string;
}

export interface RedactionPolicyRefV2 {
	readonly policy: 'none' | 'non-manual' | 'all';
	readonly enforcedByLicense: boolean;
}

export interface ExecutionSecurityContextV2 {
	readonly actor: PrincipalRefV2;
	readonly onBehalfOf?: PrincipalRefV2;
	readonly authMethod: AuthMethodV2;
	readonly projectId: string;
	readonly redactionFloor: RedactionPolicyRefV2;
	readonly trustSource: TrustSourceV2;
}

export interface BlobRefV2 {
	readonly uri: string;
	readonly sha256: string;
	readonly bytes: number;
	readonly contentType: string;
	readonly expiresAt: string;
	readonly redacted: true;
}

export type BoundedPayloadV2<T = Record<string, unknown>> =
	| {
			readonly kind: 'inline';
			readonly value: T;
			readonly bytes: number;
			readonly redacted: true;
	  }
	| {
			readonly kind: 'blob_ref';
			readonly ref: BlobRefV2;
	  };

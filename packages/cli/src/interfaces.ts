import type { ExecutionRunBy } from '@n8n/api-types';
import type {
	ICredentialsBase,
	IExecutionBase,
	IExecutionDb,
	ITagBase,
	IWorkflowDb,
} from '@n8n/db';
import type { AssignableGlobalRole } from '@n8n/permissions';
import type { IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { Application, Response } from 'express';
import type {
	ExecutionError,
	ICredentialDataDecryptedObject,
	ICredentialsDecrypted,
	IExecuteResponsePromiseData,
	IRun,
	ITelemetryTrackProperties,
	IWorkflowBase,
	CredentialLoadingDetails,
	WorkflowExecuteMode,
	ExecutionStatus,
	ExecutionSummary,
	IWorkflowExecutionDataProcess,
	IExecutionContext,
	WorkflowExecutionCaller,
	WorkflowExecutionSource,
	ExecutionStorageLocation,
} from 'n8n-workflow';
import type PCancelable from 'p-cancelable';

import type { ActiveWorkflowManager } from '@/active-workflow-manager';
import type { ExternalHooks } from '@/external-hooks';
import type { LicenseRenewalHealth } from '@/license';

export interface ICredentialsTypeData {
	[key: string]: CredentialLoadingDetails;
}

export interface ICredentialsOverwrite {
	[key: string]: ICredentialDataDecryptedObject;
}

/** Client fields of one managed OAuth app, with the version that identifies it. */
export type ManagedVersionEntry = ICredentialDataDecryptedObject & { version: number };

/**
 * How a credential relates to the managed app of its type.
 * - `managed`: the overwrite supplies the client of the credential.
 * - `missing-app`: the credential is bound to a version that no app has any more. It needs a reconnect.
 * - `not-managed`: no overwrite applies, because there is none or the credential has its own client.
 */
export type ManagedAuthState = 'managed' | 'missing-app' | 'not-managed';

/** An overwrite payload after parsing: the base entries and the newer app of each type in a rollout. */
export interface ParsedCredentialsOverwrites {
	entries: ICredentialsOverwrite;
	/** Version of the base entry, for types that state one. A missing type means version 1. */
	entryVersions: Record<string, number>;
	versions: Record<string, ManagedVersionEntry>;
	/** Parts of the payload that the parser skipped, each with the reason. */
	problems: string[];
}

// ----------------------------------
//               tags
// ----------------------------------

export interface ITagToImport extends ITagBase {
	createdAt?: string;
	updatedAt?: string;
}

// ----------------------------------
//            workflows
// ----------------------------------

export interface IWorkflowResponse extends IWorkflowBase {
	id: string;
}

export interface IWorkflowVersionMetadata {
	versionMetadata?: {
		name: string | null;
		description: string | null;
	} | null;
}

export interface IWorkflowToImport
	extends Omit<
			IWorkflowBase,
			'staticData' | 'pinData' | 'createdAt' | 'updatedAt' | 'activeVersion'
		>,
		IWorkflowVersionMetadata {
	owner?:
		| {
				type: 'personal';
				/** Null when the owner has no email, for example a service account. */
				personalEmail: string | null;
		  }
		| {
				type: 'team';
				teamId: string;
				teamName: string;
		  };
	parentFolderId: string | null;
}

export type IWorkflowWithVersionMetadata = IWorkflowDb & IWorkflowVersionMetadata;

// ----------------------------------
//            credentials
// ----------------------------------

export type ICredentialsDecryptedDb = ICredentialsBase & ICredentialsDecrypted;

export type ICredentialsDecryptedResponse = ICredentialsDecryptedDb;

export type SaveExecutionDataType = 'all' | 'none';

/** Payload for updating an execution. */
export type UpdateExecutionPayload = Omit<IExecutionDb, 'id' | 'createdAt' | 'storedAt'>;

// Flatted data to save memory when saving in database or transferring
// via REST API
export interface IExecutionFlatted extends IExecutionBase {
	data: string;
	workflowData: IWorkflowBase;
}

export interface IExecutionFlattedResponse extends IExecutionFlatted {
	id: string;
	retryOf?: string;
	/** See {@link IExecutionResponse.dataTooLargeToDisplay}. When true, `data` is empty. */
	dataTooLargeToDisplay?: boolean;
	/**
	 * Who started this execution. `null` when no account started it. The controller
	 * always sets it, so a missing value means a response from another endpoint.
	 */
	runBy?: ExecutionRunBy | null;
	/** The account that started this execution. The controller replaces it with `runBy`. */
	startedById?: string | null;
}

export interface IExecutionsListResponse {
	count: number;
	results: ExecutionSummary[];
	estimated: boolean;
}

export interface ExecutionStopResult {
	finished?: boolean;
	mode: WorkflowExecuteMode;
	startedAt: Date;
	stoppedAt?: Date;
	status: ExecutionStatus;
}

export interface IExecutionsCurrentSummary {
	id: string;
	retryOf?: string;
	startedAt: Date;
	mode: WorkflowExecuteMode;
	workflowId: string;
	status: ExecutionStatus;
}

/**
 * An already-persisted execution a process wants to take over, plus the status it must
 * still be in for the claim to succeed. The status travels with the id so the takeover
 * is a compare-and-swap: if the row moved on, another process already claimed it.
 */
export interface ResumableExecution {
	executionId: string;
	/** `waiting` for a row being resumed, `new` for one enqueued before a restart. */
	expectedStatus: Extract<ExecutionStatus, 'new' | 'waiting'>;
	/** Store recorded on the row. A resume keeps writing there, whatever the configured mode. */
	storedAt?: ExecutionStorageLocation;
	/** Set for an engine v2 execution, which has no row to take over. */
	engineResume?: EngineV2ResumeRequest;
}

/** What the control plane forwards to the data plane to end a wait. */
export interface EngineV2ResumeRequest {
	/** The waiting step that `locateResume` named. */
	stepId: string;
	/**
	 * The resume token from the request. The control plane does not read it
	 * (ADR-20260904-a-derived-token-authorizes-a-resume-request, decision 7).
	 */
	token: string;
}

export interface IExecutingWorkflowData {
	executionData: IWorkflowExecutionDataProcess;
	startedAt: Date;
	/** This promise rejects when the execution is stopped. When the execution finishes (successfully or not), the promise resolves. */
	postExecutePromise: IDeferredPromise<IRun | undefined>;
	/** True once `postExecutePromise` has settled, so the run has stopped writing execution data. */
	postExecuteSettled?: boolean;
	/** HTTPResponse needed for streaming responses */
	httpResponse?: Response;
	responsePromise?: IDeferredPromise<IExecuteResponsePromiseData>;
	workflowExecution?: PCancelable<IRun>;
	status: ExecutionStatus;
	isQueueJob?: boolean;
}

export interface IActiveDirectorySettings {
	enabled: boolean;
}

export interface IPackageVersions {
	cli: string;
}

export interface IWorkflowErrorData {
	[key: string]: any;
	execution?: {
		id?: string;
		url?: string;
		retryOf?: string;
		error: ExecutionError;
		/** Absent when the failed run has no failed node. */
		lastNodeExecuted?: string;
		mode: WorkflowExecuteMode;
		executionContext?: IExecutionContext;
	};
	trigger?: {
		error: ExecutionError;
		mode: WorkflowExecuteMode;
	};
	workflow: {
		id?: string;
		name: string;
	};
}

export interface IWorkflowStatisticsDataLoaded {
	dataLoaded: boolean;
}

// ----------------------------------
//               telemetry
// ----------------------------------

export interface IExecutionTrackProperties extends ITelemetryTrackProperties {
	workflow_id: string;
	success: boolean;
	error_node_type?: string;
	is_manual: boolean;
	crashed?: boolean;
	used_end_user_credentials?: boolean;
	/** Number of nodes that attempted to resolve an end-user credential (regardless of success). */
	end_user_credentials_attempted_count?: number;
	/** Number of nodes that successfully resolved an end-user credential. */
	end_user_credentials_resolved_count?: number;
	/** Effective resolver id the execution ran with (workflow override or seeded system resolver). */
	credential_resolver_id?: string;
	execution_source?: WorkflowExecutionSource;
	mock_data_sources?: string;
	/** Number of credentials the run uses only through the acting user's own access. */
	personal_credentials_count?: number;
	/** Mode that started the run, for example `webhook`. Absent when the run has no run data. */
	execution_mode?: WorkflowExecuteMode;
	/** Recorded trigger type. Absent when the execution starts without a trigger or has no record. */
	trigger_node_type?: string;
	/**
	 * The agent, parent workflow, public API call or Instance AI that started the run. Absent when
	 * none did.
	 */
	execution_caller?: WorkflowExecutionCaller;
}

// ----------------------------------
//               license
// ----------------------------------

export interface ILicenseReadResponse {
	usage: {
		activeWorkflowTriggers: {
			limit: number;
			value: number;
			warningThreshold: number;
		};
		workflowsHavingEvaluations: {
			limit: number;
			value: number;
		};
	};
	license: {
		planId: string;
		planName: string;
	} & LicenseRenewalHealth;
}

export interface ILicensePostResponse extends ILicenseReadResponse {
	managementToken: string;
}

export interface Invitation {
	email: string;
	role: AssignableGlobalRole;
}

export interface N8nApp {
	app: Application;
	restEndpoint: string;
	externalHooks: ExternalHooks;
	activeWorkflowManager: ActiveWorkflowManager;
}

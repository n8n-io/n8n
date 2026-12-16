import type { SerializedCredentialData } from '@n8n/api-types';
import { UnexpectedError } from '@n8n/errors';
import isEqual from 'lodash/isEqual';
import type { ICredentialDataDecryptedObject, INodeProperties } from 'n8n-workflow';

import {
	findDisplayControllers,
	isConfirmedControllerValue,
} from './credential-display-controllers';
import {
	findOmittedFields,
	isShareableCredentialData,
	isShareablePlainValue,
	keepShareableCredentialData,
} from './credential-shareable-values';
import type { CredentialExportPolicy } from '../../n8n-packages.types';

/** What a credential file holds besides its identity, as one policy decides it. */
export type CredentialFileShape = {
	data?: SerializedCredentialData;
	/** Names of the fields that stay on the source. Only the policies with settings write it. */
	omittedFields?: string[];
	/** Only for `expression-values-only`, which writes no `omittedFields`. */
	dataIsComplete?: boolean;
};

type ShapeInput = {
	credentialId: string;
	/** The expressions that the policy selected. */
	expressionData: SerializedCredentialData | undefined;
	/** Not set under `no-values`, which never decrypts. */
	decryptedData: ICredentialDataDecryptedObject | undefined;
	/** Not set when this instance does not know the credential type. */
	properties: INodeProperties[] | undefined;
};

/**
 * An imported expression in a hidden field is lost when the destination shows another field set.
 * Adds the plain values that decide which fields show, so the destination shows the same ones.
 * A secret never qualifies, and an unknown credential type adds nothing.
 */
function withDisplayControllers({
	expressionData,
	decryptedData,
	properties,
}: ShapeInput): SerializedCredentialData | undefined {
	if (expressionData === undefined || decryptedData === undefined) return expressionData;
	if (properties === undefined) return expressionData;

	const exported: SerializedCredentialData = { ...expressionData };
	for (const name of findDisplayControllers(properties, Object.keys(expressionData))) {
		const value = decryptedData[name];
		if (name in exported || !isConfirmedControllerValue(properties, name, value)) continue;
		exported[name] = value;
	}
	return exported;
}

/**
 * Adds the settings and the allowed domains list to the exported expressions. A secret never
 * qualifies, and an unknown credential type adds nothing.
 */
function withSettings({
	expressionData,
	decryptedData,
	properties,
}: ShapeInput): SerializedCredentialData | undefined {
	if (decryptedData === undefined || properties === undefined) return expressionData;

	const exported: SerializedCredentialData = { ...expressionData };
	for (const [name, value] of Object.entries(decryptedData)) {
		if (name in exported || !isShareablePlainValue(properties, decryptedData, name, value)) {
			continue;
		}
		exported[name] = value;
	}
	return Object.keys(exported).length > 0 ? exported : undefined;
}

/**
 * Re-checks the finished data with the rule that the package readers apply, so a value that a
 * reader would drop never gets into Git. A value in Git cannot be taken back. It covers the
 * expression values and any later change to the selection above.
 */
function assertShareable({ credentialId, properties }: ShapeInput, data: SerializedCredentialData) {
	if (isShareableCredentialData(data, properties)) return;

	const { dropped, cleaned } = keepShareableCredentialData(data, properties);
	throw new UnexpectedError(
		`Credential "${credentialId}" has values that cannot travel in a package: ${[...dropped, ...cleaned].join(', ')}`,
	);
}

const SHAPES: Record<CredentialExportPolicy, (input: ShapeInput) => CredentialFileShape> = {
	// Keeps the file shape that older readers accept: no settings and no `omittedFields`.
	'expression-values-only': (input) => {
		const data = withDisplayControllers(input);
		return data === undefined ? {} : { data, dataIsComplete: isEqual(data, input.decryptedData) };
	},
	'expressions-and-settings': (input) => {
		const data = withSettings(input);
		if (data !== undefined) assertShareable(input, data);
		return {
			data,
			...(input.decryptedData !== undefined
				? { omittedFields: findOmittedFields(input.decryptedData, data, input.properties) }
				: {}),
		};
	},
	'no-values': () => ({}),
};

/** Decides what a credential file holds besides its identity. */
export function shapeCredentialFile(
	policy: CredentialExportPolicy,
	input: ShapeInput,
): CredentialFileShape {
	return SHAPES[policy](input);
}

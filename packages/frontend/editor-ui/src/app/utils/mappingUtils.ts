import { isResourceLocatorValue, BINARY_MODE_COMBINED } from 'n8n-workflow';
import type {
	INodeProperties,
	NodeParameterValueType,
	WorkflowSettingsBinaryMode,
} from 'n8n-workflow';
import { isExpression } from './expressions';

const validJsIdNameRegex = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;

function isValidJsIdentifierName(name: string | number): boolean {
	return validJsIdNameRegex.test(name.toString());
}

export function generatePath(root: string, path: Array<string | number>): string {
	return path.reduce((accu: string, part: string | number) => {
		if (typeof part === 'number') {
			return `${accu}[${part}]`;
		}

		if (!isValidJsIdentifierName(part)) {
			return `${accu}['${escapeMappingString(part)}']`;
		}

		return `${accu}.${part}`;
	}, root);
}

export function escapeMappingString(str: string): string {
	// Escape backslashes first, so the ones added for quotes are not escaped again
	return str.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function getMappedExpression({
	nodeName,
	distanceFromActive,
	path,
	binaryMode,
}: {
	nodeName: string;
	distanceFromActive: number;
	path: Array<string | number> | string;
	binaryMode?: WorkflowSettingsBinaryMode;
}) {
	const root = getNodeParentExpression({ nodeName, distanceFromActive, binaryMode });

	if (typeof path === 'string') {
		return `{{ ${root}${path} }}`;
	}

	return `{{ ${generatePath(root, path)} }}`;
}

export function getNodeParentExpression({
	nodeName,
	distanceFromActive,
	binaryMode,
}: {
	nodeName: string;
	distanceFromActive: number;
	binaryMode?: WorkflowSettingsBinaryMode;
}) {
	const path = binaryMode === BINARY_MODE_COMBINED ? ['item'] : ['item', 'json'];
	const immidiateParent = binaryMode === BINARY_MODE_COMBINED ? '$item' : '$json';

	return distanceFromActive === 1
		? immidiateParent
		: generatePath(`$('${escapeMappingString(nodeName)}')`, path);
}

const unquote = (str: string) => {
	if (str.startsWith('"') && str.endsWith('"')) {
		return str.slice(1, -1).replace(/\\"/g, '"');
	}

	// Only single-quoted keys come from escapeMappingString, so only they have escaped backslashes
	if (str.startsWith("'") && str.endsWith("'")) {
		return str.slice(1, -1).replace(/\\(['\\])/g, '$1');
	}

	return str;
};

export function propertyNameFromExpression(expression: string, forceBracketAccess = false): string {
	const propPath = expression
		.replace(/^{{\s*|\s*}}$/g, '')
		.replace(/^(\$\(.*\)\.item\.json|\$json|\$node\[.*\]\.json)\.?(.*)/, '$2');

	// Only a path that is one bracket segment, such as "['a b']", can be unwrapped.
	// "['a b'].c" is nested and must stay as it is.
	const isSingleBracketAccess =
		propPath.startsWith('[') && propPath.endsWith(']') && !propPath.slice(1).includes('[');
	if (isSingleBracketAccess && !forceBracketAccess) {
		// "['Key with spaces']" -> "Key with spaces"
		return unquote(propPath.slice(1, -1));
	}

	return propPath;
}

export function getFixedMappingPrefix(
	parameter: INodeProperties,
	value: NodeParameterValueType,
): string {
	if (parameter.requiresDataPath === 'single') return '';
	if (parameter.requiresDataPath === 'multiple') {
		if (typeof value === 'string' && (value.trim() === '=' || value.trim() === '')) return '';
		return `${value}, `;
	}

	if (!value || value === '=' || typeof value === 'object') return '';
	return ['string', 'json'].includes(parameter.type) ? `${value} ` : '';
}

export function getMappedResult(
	parameter: INodeProperties,
	newParamValue: string,
	prevParamValue: NodeParameterValueType,
): string {
	const prevValue =
		parameter.type === 'resourceLocator' && isResourceLocatorValue(prevParamValue)
			? prevParamValue.value
			: prevParamValue;

	if (parameter.requiresDataPath) {
		const propertyName = propertyNameFromExpression(
			newParamValue,
			parameter.requiresDataPath === 'multiple',
		);
		return getFixedMappingPrefix(parameter, prevValue) + propertyName;
	}

	if (isExpression(prevValue) && prevValue.length > 1) {
		return `${prevValue} ${newParamValue}`;
	}

	return `=${getFixedMappingPrefix(parameter, prevValue)}${newParamValue}`;
}

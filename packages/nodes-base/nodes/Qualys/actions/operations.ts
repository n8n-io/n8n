export type Operation = {
	endpoint: string;
	/** Dotted path to the records in the parsed XML response. */
	recordPath: string;
	/** Dotted path to the ID set that replaces the records when Detail Level is None. */
	idSetPath?: string;
	/** Node property that holds the Additional Fields of the operation. */
	optionsProperty: string;
	/** Whether the endpoint accepts `truncation_limit`. */
	truncatable: boolean;
};

/** The API versions are the ones that Qualys marks as active. */
export const OPERATIONS: Record<string, Operation> = {
	listDetections: {
		endpoint: '/api/5.0/fo/asset/host/vm/detection/',
		recordPath: 'HOST_LIST_VM_DETECTION_OUTPUT.RESPONSE.HOST_LIST.HOST',
		optionsProperty: 'detectionOptions',
		truncatable: true,
	},
	listHosts: {
		endpoint: '/api/5.0/fo/asset/host/',
		recordPath: 'HOST_LIST_OUTPUT.RESPONSE.HOST_LIST.HOST',
		idSetPath: 'HOST_LIST_OUTPUT.RESPONSE.ID_SET',
		optionsProperty: 'hostOptions',
		truncatable: true,
	},
	listScans: {
		endpoint: '/api/2.0/fo/scan/',
		recordPath: 'SCAN_LIST_OUTPUT.RESPONSE.SCAN_LIST.SCAN',
		optionsProperty: 'scanOptions',
		truncatable: false,
	},
};

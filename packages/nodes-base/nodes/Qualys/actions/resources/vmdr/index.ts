/**
 * VMDR endpoints.
 *
 * The Qualys platform API: detections, hosts and scans.
 *
 * Everything here is data: which endpoint an operation calls, how its response
 * is shaped and which UI parameters it shows. The router reads these fields
 * rather than branching on the resource name, so adding an endpoint is an entry
 * in this table and nothing else.
 */
import { list, type ResourceDefinition } from '../definition';

export const vmdrResource: ResourceDefinition = {
	name: 'VMDR',
	description: 'Vulnerability Management, Detection and Response: detections, hosts and scans',
	operations: {
		listDetections: list({
			name: 'List Detections',
			action: 'List vulnerability detections',
			description: 'Per-host detections with Qualys Detection Scores',
			plane: 'fo',
			endpoint: '/api/5.0/fo/asset/host/vm/detection/',
			xml: true,
			apiAction: 'list',
			recordPath: 'HOST_LIST_VM_DETECTION_OUTPUT.RESPONSE.HOST_LIST.HOST',
			optionsProperty: 'detectionOptions',
			truncatable: true,
		}),
		listHosts: list({
			name: 'List Hosts',
			action: 'List scanned hosts',
			description: 'Scanned hosts with TruRisk scores',
			plane: 'fo',
			endpoint: '/api/5.0/fo/asset/host/',
			xml: true,
			apiAction: 'list',
			recordPath: 'HOST_LIST_OUTPUT.RESPONSE.HOST_LIST.HOST',
			optionsProperty: 'hostOptions',
			truncatable: true,
		}),
		listScans: list({
			name: 'List Scans',
			action: 'List scans',
			description: 'Scan history and status',
			plane: 'fo',
			endpoint: '/api/2.0/fo/scan/',
			xml: true,
			apiAction: 'list',
			recordPath: 'SCAN_LIST_OUTPUT.RESPONSE.SCAN_LIST.SCAN',
			optionsProperty: 'scanOptions',
		}),
	},
};

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * The client's contract with the backend, pinned from the outside.
 *
 * About 40 test files mock `@/lib/api-client` by method name, and every page
 * builds on the paths and bodies below. Splitting the 2900-line client (types,
 * transport, domain methods) must change none of it: not a method name, not a
 * trailing slash — `/api/personnel` without one answers 307 and a redirected
 * POST loses its body (docs/BACKEND.md) — and not the transport's retry, toast and
 * session-expiry rules. Every row states what goes over the wire.
 */

vi.mock('@/lib/env', () => ({
  getApiUrl: () => 'http://test-backend',
}))

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() }),
)
vi.mock('sonner', () => ({ toast }))

import { apiClient, ApiError, getRestReachable, NetworkError, onRestReachableChange } from './api-client'
import { claimOutageVoice } from './api/http'

const BASE = 'http://test-backend'

// The class's own plumbing. TypeScript `private` is not private at runtime, so
// these show up on the prototype; they are free to move.
const INTERNAL = new Set(['feldQuery', 'getBackoffDelay', 'getBaseUrl', 'request', 'sleep', 'uploadPhotoFile'])

function json(body: unknown = {}, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  })
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn(async () => json())
  vi.stubGlobal('fetch', fetchMock)
  toast.error.mockClear()
  toast.dismiss.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

interface Sent {
  method: string
  path: string
  body: unknown
  init: RequestInit
}

function sent(index = -1): Sent {
  const calls = fetchMock.mock.calls
  const [url, init = {}] = calls.at(index) as [string, RequestInit | undefined]
  const raw = init.body
  let body: unknown = undefined
  if (typeof raw === 'string') body = JSON.parse(raw)
  else if (raw instanceof FormData) body = Object.fromEntries([...raw.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : v.name]))
  return { method: init.method ?? 'GET', path: url.startsWith(BASE) ? url.slice(BASE.length) : url, body, init }
}

describe('apiClient — the method names callers (and their mocks) rely on', () => {
  it('keeps every public method, and adds none silently', () => {
    const names = Object.getOwnPropertyNames(Object.getPrototypeOf(apiClient))
      .filter((name) => name !== 'constructor' && !INTERNAL.has(name))
      .sort()
    expect(names).toEqual([
    'addStopsToGroup', 'answerKpFrontLink', 'answerNewAddress', 'appendJournal', 'applyRapportMaterialDecisions', 'archiveEvent',
    'archiveMaterialResource', 'archiveVehicle', 'assignGroupResource', 'assignRekoPersonnel',
    'assignResource', 'assignSpecialFunction', 'attachEmergencyToEvent', 'bulkAttachEmergencies',
    'checkInByPoster', 'checkInGuest', 'checkInPersonnel', 'checkInPersonnelForEvent', 'checkOutAllPersonnel', 'checkOutPersonnel',
    'checkOutPersonnelForEvent', 'claimFeldPerson', 'claimSetup', 'clearKpFrontRadio',
    'collectMaterial', 'correctAttendanceTimes', 'correctAttendanceTimesOfMany', 'correctJournal',
    'createAuftragTemplate', 'createClosure', 'createDemoSandbox', 'createEvent', 'createFeldIncident', 'createIncident',
    'createIncidentGroup', 'createIntakeAlarm', 'createMaterialGroup', 'createMaterialResource',
    'createPersonnel', 'createRekoReportAsEditor', 'createUser', 'createVehicle', 'deleteAuftragTemplate',
    'deleteEvent', 'deleteFeldPhoto', 'deleteIncident', 'deleteIncidentGroup', 'deleteMaterialGroup',
    'deleteMaterialResource', 'deletePersonnel', 'deleteRapportPhoto', 'deleteRekoPhoto',
    'deleteRekoPhotoAsEditor', 'deleteReportLogo', 'deleteUser', 'deleteVehicle', 'detachEmergency', 'dismissDuplicate', 'dismissNotification',
    'downloadImportTemplate', 'endStationDevice', 'executeDiveraSync', 'executeExcelImport', 'exportAllData', 'exportEventAudit',
    'exportEventEinsaetze', 'exportEventLageblatt', 'exportEventReport', 'feldPhotoUrl', 'feldReportArrived',
    'feldReportComplete', 'feldReportPickup', 'feldSendMessage', 'generateAlarmLink', 'generateCheckInLink',
    'generateFeldLink', 'generateRekoLink', 'generateTrainingEmergency', 'generateViewerLink',
    'getAlarmWebhookSecret', 'getAllMaterials', 'getAllPersonnel', 'getAllSettings', 'getAssignmentsByEvent',
    'getAuditLogs', 'getAuftragTemplates', 'getAvailableRekoPersonnel', 'getBoardIncidents', 'getCheckInList', 'getCheckInPoster', 'getCheckInPosterState', 'getClosures',
    'getDemoStatus', 'getDeployment', 'getDiveraEmergencies', 'getDiveraGroups',
    'getDiveraMembers', 'getDiveraPollingStatus', 'getDiveraSyncPreview', 'getDuplicateCandidates',
    'getEmergencyTemplates', 'getEvent', 'getEventCheckInList', 'getEventCheckInStats',
    'getEventDiveraResponses', 'getEventFigures', 'getEventPersonnelActivity', 'getEventRekoSummaries',
    'getEventRestliste', 'getEventSpecialFunctions', 'getEvents', 'getFeldAccess',
    'getFeldAssignments', 'getFeldContext', 'getFeldDuplicateCandidates', 'getFeldMaterial',
    'getFeldRapport', 'getFieldRequests', 'getGpsSimulations',
    'getIncident', 'getIncidentGroups', 'getIncidentParticipants',
    'getIncidentRapport', 'getIncidentRekoReports', 'getIncidentTimeline',
    'getIntakeContext', 'getIntegrations', 'getJournal', 'getKpFrontPreview', 'getMapLayerData', 'getMapLayers',
    'getMaterialGroups', 'getNotificationSettings', 'getNotifications', 'getOpenPendenzen',
    'getPlannedAssignments', 'getPrintJob', 'getPrinterStatus', 'getRapportMaterialReturn',
    'getRegie', 'getRekoForm', 'getReportLogoUrl', 'getRosterSnapshot', 'getSetupStatus', 'getStandby',
    'getStandbyConflicts', 'getStationDevices',
    'getSyncVersion', 'getTakeableAlarms', 'getTelemetry', 'getTraccarStatus', 'getTrainingLocations',
    'getUsers', 'getVehiclePositions', 'getVehicleStatuses', 'getVehicleTrails',
    'getVehicles', 'getViewerData', 'getWeather', 'handOverToKpFront', 'logoutFeld', 'manualDispatch',
    'markKpFrontRadio', 'markRekoArrived', 'markStationDevice',
    'mergeIncidentInto', 'mergeReport', 'mintFeldRekoLink',
    'planResource', 'previewExcelImport', 'promotePlanned', 'queueAbhollistePrint', 'queueAssignmentPrint', 'queueBoardPrint',
    'queueQRCodePrint', 'queueTestPrint', 'recordGroupAnnouncement', 'regenerateFeldCode',
    'removeClosure', 'removePlanned', 'removeStopFromGroup', 'reorderAuftragTemplates', 'reorderGroupStops',
    'reorderIncidentGroups', 'reorderIncidents', 'reorderRekoAssignments', 'replaceCheckInPoster', 'resetInstallId', 'resetUserPassword', 'resolveStandbyConflict', 'restoreIncident',
    'restoreMaterialResource', 'restoreVehicle', 'revokeFeldDevices', 'revokeShareLinks', 'rotateAlarmWebhookSecret', 'runRegieStep',
    'saveFeldRapport', 'saveIncidentRapport', 'saveRekoDraft', 'sendDiveraMessage', 'sendDiveraTestAlarm',
    'sendIncidentDiveraAlarm', 'sendKpFieldMessage', 'setAttendancePlan', 'setAutogen', 'setFeldAttendance', 'setFeldAttendancePlan',
    'setFieldRequestStatus',
    'setIncidentFieldReport', 'setPlannedDismissed', 'setRegie', 'setRegieHold', 'setRekoArrived', 'setTelemetryConsent', 'simulateCheckin',
    'simulateEscalation', 'simulateFieldArrived', 'simulateFieldMessage',
    'simulateFieldReport', 'simulatePickup', 'simulateRapport', 'simulateRapportsBulk',
    'simulateReinforcement', 'simulateVehicleBreakdown',
    'stopGpsSimulation', 'stopSimulatedCheckin', 'submitRekoReport', 'takeBackEvent', 'takeOverEvent', 'tickOffPendenz', 'transferAssignments',
    'transferRekoAssignments', 'transferToAuftrag',
    'unarchiveEvent', 'unassignGroupResource', 'unassignRekoPersonnel', 'unassignResource',
    'unassignSpecialFunction', 'undoCollectMaterial', 'undoTransferToAuftrag', 'unlockFeld', 'unlockFeldWithSession', 'unmergeIncident', 'updateAssignment',
    'updateAuftragTemplate', 'updateClosureText', 'updateEvent', 'updateFeldReport', 'updateGroupAssignment', 'updateIncident',
    'updateIncidentGroup', 'updateIncidentStatus', 'updateMaterialCategorySortOrder', 'updateMaterialGroup',
    'updateMaterialResource', 'updateNotificationSettings', 'updatePersonnel', 'updatePersonnelCategorySortOrder', 'updateRekoReport',
    'updateSetting', 'updateUser', 'updateVehicle', 'uploadFeldPhoto',
    'uploadRapportPhoto', 'uploadRekoPhoto', 'uploadRekoPhotoAsEditor', 'uploadReportLogo',
    'weatherRadarFrameUrl',
    ])
  })
})

// [method name, call, expected method, expected path + query, expected JSON body]
// A payload the client passes through untouched is typed `as never`: the row
// asserts the pass-through, not the schema.
type Row = [string, () => Promise<unknown>, string, string, unknown?]

/** An empty attendance record: the Appell's guard for somebody who never came and has no plan. */
const REC = { stints: [], planned_from: null, planned_until: null }

const rows: Row[] = [
  // Settings / events
  ['getAllSettings', () => apiClient.getAllSettings(), 'GET', '/api/settings/'],
  ['updateSetting', () => apiClient.updateSetting('home_city', 'Oberwil'), 'PATCH', '/api/settings/home_city', { value: 'Oberwil' }],
  // The server's maximum in one request – its default page of 100 is too short for the list.
  ['getEvents', () => apiClient.getEvents(), 'GET', '/api/events/?limit=500'],
  ['getEvents(archived)', () => apiClient.getEvents(true), 'GET', '/api/events/?limit=500&include_archived=true'],
  ['archiveEvent', () => apiClient.archiveEvent('e1', { checkoutAttendees: true }), 'POST', '/api/events/e1/archive?checkout_attendees=true'],
  ['archiveEvent', () => apiClient.archiveEvent('e1', { checkoutAttendees: true, revision: 'r1' }), 'POST', '/api/events/e1/archive?checkout_attendees=true&revision=r1'],
  ['unassignSpecialFunction', () => apiClient.unassignSpecialFunction('e1', { personnel_id: 'p1', function_type: 'driver' }), 'DELETE', '/api/events/e1/special-functions/', { personnel_id: 'p1', function_type: 'driver' }],
  // Incidents
  ['getBoardIncidents', () => apiClient.getBoardIncidents('e 1'), 'GET', '/api/incidents/board?event_id=e%201'],
  ['updateIncident', () => apiClient.updateIncident('i1', { priority: 'high' }, '2026-09-23T08:00:00+00:00'), 'PATCH', '/api/incidents/i1?expected_updated_at=2026-09-23T08%3A00%3A00%2B00%3A00', { priority: 'high' }],
  ['reorderIncidents', () => apiClient.reorderIncidents('e1', ['a', 'b']), 'POST', '/api/incidents/reorder', { event_id: 'e1', ordered_ids: ['a', 'b'] }],
  ['updateIncidentStatus', () => apiClient.updateIncidentStatus('i1', 'incoming', 'enroute', 'Funk'), 'POST', '/api/incidents/i1/status', { from_status: 'incoming', to_status: 'enroute', notes: 'Funk' }],
  ['transferAssignments', () => apiClient.transferAssignments('i1', 'i2'), 'POST', '/api/incidents/i1/transfer', { target_incident_id: 'i2' }],
  ['updateAssignment', () => apiClient.updateAssignment('i1', 'a1', { driver_stay: true }), 'PATCH', '/api/incidents/i1/assignments/a1', { driver_stay: true }],
  ['getSyncVersion', () => apiClient.getSyncVersion('e 1'), 'GET', '/api/incidents/sync-version?event_id=e%201'],
  ['setRekoArrived(now)', () => apiClient.setRekoArrived('i1'), 'POST', '/api/incidents/i1/reko-arrived', {}],
  ['setRekoArrived(clear)', () => apiClient.setRekoArrived('i1', null), 'POST', '/api/incidents/i1/reko-arrived', { arrived_at: null }],
  ['getKpFrontPreview', () => apiClient.getKpFrontPreview('i1'), 'GET', '/api/incidents/i1/kp-front'],
  ['getMapLayers', () => apiClient.getMapLayers(), 'GET', '/api/map-layers/'],
  ['getMapLayerData', () => apiClient.getMapLayerData('a b'), 'GET', '/api/map-layers/a%20b/data'],
  ['handOverToKpFront', () => apiClient.handOverToKpFront('i1', 'fp'), 'POST', '/api/incidents/i1/kp-front', { fingerprint: 'fp' }],
  ['markKpFrontRadio', () => apiClient.markKpFrontRadio('i1', 'fp'), 'POST', '/api/incidents/i1/kp-front/radio', { fingerprint: 'fp' }],
  ['clearKpFrontRadio', () => apiClient.clearKpFrontRadio('i1'), 'DELETE', '/api/incidents/i1/kp-front/radio'],
  // Verlauf
  ['getJournal', () => apiClient.getJournal('e1', 7), 'GET', '/api/events/e1/journal?since_seq=7'],
  ['appendJournal', () => apiClient.appendJournal('e1', { client_id: 'c1', text: 'x', incident_id: 'i1' }), 'POST', '/api/events/e1/journal', { client_id: 'c1', text: 'x', incident_id: 'i1' }],
  ['correctJournal', () => apiClient.correctJournal('e1', 'j1', { client_id: 'c2', text: 'y' }), 'POST', '/api/events/e1/journal/j1/corrections', { client_id: 'c2', text: 'y' }],
  ['tickOffPendenz', () => apiClient.tickOffPendenz('e1', 'j1', 'c3'), 'POST', '/api/events/e1/journal/j1/done', { client_id: 'c3' }],
  // Aufträge
  ['getIncidentGroups', () => apiClient.getIncidentGroups('e 1'), 'GET', '/api/incident-groups/?event_id=e%201'],
  ['reorderIncidentGroups', () => apiClient.reorderIncidentGroups('e1', ['g2', 'g1']), 'POST', '/api/incident-groups/reorder', { event_id: 'e1', ordered_ids: ['g2', 'g1'] }],
  ['reorderGroupStops', () => apiClient.reorderGroupStops('g1', ['i2', 'i1']), 'POST', '/api/incident-groups/g1/stops/reorder', { ordered_ids: ['i2', 'i1'] }],
  ['addStopsToGroup', () => apiClient.addStopsToGroup('g1', ['i1']), 'POST', '/api/incident-groups/g1/stops', { incident_ids: ['i1'] }],
  ['removeStopFromGroup', () => apiClient.removeStopFromGroup('g1', 'i1'), 'DELETE', '/api/incident-groups/g1/stops/i1'],
  ['transferToAuftrag', () => apiClient.transferToAuftrag('g1', 'i1'), 'POST', '/api/incident-groups/g1/transfer', { incident_id: 'i1' }],
  ['undoTransferToAuftrag', () => apiClient.undoTransferToAuftrag('g1', 'i1', { group_assignment_ids: ['ga1'], released_assignment_ids: ['a1'] }), 'POST', '/api/incident-groups/g1/transfer/undo', { incident_id: 'i1', group_assignment_ids: ['ga1'], released_assignment_ids: ['a1'] }],
  ['assignGroupResource', () => apiClient.assignGroupResource('g1', { resource_type: 'vehicle', resource_id: 'v1' } as never), 'POST', '/api/incident-groups/g1/assign', { resource_type: 'vehicle', resource_id: 'v1' }],
  ['unassignGroupResource', () => apiClient.unassignGroupResource('g1', 'a1'), 'POST', '/api/incident-groups/g1/unassign/a1'],
  ['reorderAuftragTemplates', () => apiClient.reorderAuftragTemplates(['t1', 't2']), 'POST', '/api/auftrag-templates/reorder', { template_ids: ['t1', 't2'] }],
  // Resources — the trailing slash on the collections is load-bearing.
  ['getAllPersonnel', () => apiClient.getAllPersonnel({ checked_in_only: true, event_id: 'e1' }), 'GET', '/api/personnel/?checked_in_only=true&event_id=e1'],
  ['createPersonnel', () => apiClient.createPersonnel({ name: 'Muster' } as never), 'POST', '/api/personnel/', { name: 'Muster' }],
  ['getVehicles(archived)', () => apiClient.getVehicles({ includeArchived: true }), 'GET', '/api/vehicles/?include_archived=true'],
  ['deleteVehicle(permanent)', () => apiClient.deleteVehicle('v1', { permanent: true }), 'DELETE', '/api/vehicles/v1?permanent=true'],
  ['getVehicleStatuses', () => apiClient.getVehicleStatuses('e 1'), 'GET', '/api/vehicles/status?event_id=e%201'],
  ['updateMaterialResource', () => apiClient.updateMaterialResource('m1', { out_of_service: true }), 'PUT', '/api/materials/m1', { out_of_service: true }],
  ['assignResource', () => apiClient.assignResource('i1', { resource_type: 'personnel', resource_id: 'p1' } as never), 'POST', '/api/incidents/i1/assign', { resource_type: 'personnel', resource_id: 'p1' }],
  ['unassignResource', () => apiClient.unassignResource('i1', 'a1'), 'POST', '/api/incidents/i1/unassign/a1'],
  ['collectMaterial', () => apiClient.collectMaterial('i1', 'a1'), 'POST', '/api/incidents/i1/material-collected/a1'],
  ['undoCollectMaterial', () => apiClient.undoCollectMaterial('i1', 'a1', '2026-11-24T08:00:00.123456Z'), 'DELETE', '/api/incidents/i1/material-collected/a1?released_at=2026-11-24T08%3A00%3A00.123456Z'],
  ['getAssignmentsByEvent', () => apiClient.getAssignmentsByEvent('e1'), 'GET', '/api/assignments/by-event/e1'],
  // Sperrungen on the Lagekarte
  ['getClosures', () => apiClient.getClosures('e 1'), 'GET', '/api/closures/?event_id=e%201'],
  ['createClosure', () => apiClient.createClosure({ event_id: 'e1', latitude: 47.5, longitude: 7.5, text: 'Baum' }), 'POST', '/api/closures/', { event_id: 'e1', latitude: 47.5, longitude: 7.5, text: 'Baum' }],
  ['updateClosureText', () => apiClient.updateClosureText('c1', 'Ast'), 'PATCH', '/api/closures/c1', { text: 'Ast' }],
  ['removeClosure', () => apiClient.removeClosure('c1'), 'DELETE', '/api/closures/c1'],
  // Check-in
  ['generateCheckInLink', () => apiClient.generateCheckInLink('e1'), 'POST', '/api/personnel/check-in/generate-link?event_id=e1'],
  ['getCheckInList', () => apiClient.getCheckInList('t/1', true), 'GET', '/api/personnel/check-in/list?token=t%2F1&checked_in_only=true'],
  ['checkOutPersonnelForEvent', () => apiClient.checkOutPersonnelForEvent('p1', 'e1'), 'POST', '/api/personnel/check-in/p1/out?event_id=e1'],
  ['checkOutPersonnelForEvent(onlyIfFree)', () => apiClient.checkOutPersonnelForEvent('p1', 'e1', { onlyIfFree: true }), 'POST', '/api/personnel/check-in/p1/out?event_id=e1&only_if_free=true'],
  ['checkInPersonnelForEvent(resume)', () => apiClient.checkInPersonnelForEvent('p1', 'e1', { resume: '2026-11-24T18:00:00+01:00' }), 'POST', '/api/personnel/check-in/p1/in?event_id=e1&resume=2026-11-24T18%3A00%3A00%2B01%3A00'],
  ['checkOutAllPersonnel', () => apiClient.checkOutAllPersonnel('e1'), 'POST', '/api/personnel/check-in/event/e1/out-all'],
  ['setAttendancePlan(board)', () => apiClient.setAttendancePlan('p1', { eventId: 'e1' }, { planned_until: null }), 'PUT', '/api/personnel/check-in/p1/plan?event_id=e1', { planned_until: null }],
  ['correctAttendanceTimes', () => apiClient.correctAttendanceTimes('p1', 'e1', { ...REC, expected: REC }), 'PUT', '/api/personnel/check-in/p1/times?event_id=e1', { ...REC, expected: REC }],
  ['checkInPersonnelForEvent(expected)', () => apiClient.checkInPersonnelForEvent('p1', 'e1', { fromStart: true, expected: REC }), 'POST', '/api/personnel/check-in/p1/in?event_id=e1&from_start=true', { expected: REC }],
  ['checkOutPersonnelForEvent(expected)', () => apiClient.checkOutPersonnelForEvent('p1', 'e1', { expected: REC }), 'POST', '/api/personnel/check-in/p1/out?event_id=e1', { expected: REC }],
  ['correctAttendanceTimesOfMany', () => apiClient.correctAttendanceTimesOfMany('e1', [{ personnel_id: 'p1', ...REC, expected: REC }]), 'PUT', '/api/personnel/check-in/event/e1/times', { people: [{ personnel_id: 'p1', ...REC, expected: REC }] }],
  ['createPersonnel(checkIn)', () => apiClient.createPersonnel({ name: 'Gast', guest_event_id: 'e1' } as never, { checkIn: true }), 'POST', '/api/personnel/?check_in=true', { name: 'Gast', guest_event_id: 'e1' }],
  ['setAttendancePlan(link)', () => apiClient.setAttendancePlan('p1', { token: 't/1' }, { planned_from: '2026-11-19T19:00:00.000Z' }), 'PUT', '/api/personnel/check-in/p1/plan?token=t%2F1', { planned_from: '2026-11-19T19:00:00.000Z' }],
  // Reko
  ['unassignRekoPersonnel(row)', () => apiClient.unassignRekoPersonnel('i1', 'p1', 'a1'), 'DELETE', '/api/reko/incidents/i1/unassign-reko/p1?assignment_id=a1'],
  ['generateRekoLink', () => apiClient.generateRekoLink('i1', 'p1'), 'POST', '/api/reko/generate-link?incident_id=i1&personnel_id=p1'],
  ['getRekoForm', () => apiClient.getRekoForm('i1', 'tok', 'p1'), 'GET', '/api/reko/form?incident_id=i1&token=tok&personnel_id=p1'],
  ['submitRekoReport', () => apiClient.submitRekoReport('i1', 'tok', { is_relevant: true }), 'POST', '/api/reko/?submit=true', { is_relevant: true, incident_id: 'i1', token: 'tok' }],
  ['saveRekoDraft', () => apiClient.saveRekoDraft('i1', 'tok', { is_relevant: true }), 'POST', '/api/reko/?submit=false', { is_relevant: true, incident_id: 'i1', token: 'tok' }],
  ['updateRekoReport', () => apiClient.updateRekoReport('r1', { summary_text: 'x' }, { submit: true, token: 'tok' }), 'PATCH', '/api/reko/r1?submit=true', { summary_text: 'x' }],
  ['deleteRekoPhoto', () => apiClient.deleteRekoPhoto('i1', 'tok', 'a.jpg'), 'DELETE', '/api/reko/i1/photos/a.jpg'],
  // Audit
  ['getAuditLogs', () => apiClient.getAuditLogs({ resource_type: 'incident', limit: 100 }), 'GET', '/api/audit?resource_type=incident&limit=100'],
  ['getAuditLogs(none)', () => apiClient.getAuditLogs(), 'GET', '/api/audit'],
  // Feld — the token is always URL-encoded, and so is the personnel id in `feldQuery`.
  ['claimFeldPerson', () => apiClient.claimFeldPerson('t/x', 'p1'), 'POST', '/api/feld/claim?token=t%2Fx', { personnel_id: 'p1' }],
  ['createFeldIncident', () => apiClient.createFeldIncident('p1', 't', { title: 'Keller' } as never), 'POST', '/api/feld/incidents?token=t&personnel_id=p1', { title: 'Keller' }],
  ['setFeldAttendance', () => apiClient.setFeldAttendance('p1', 't', false), 'POST', '/api/feld/attendance/p1?token=t&present=false'],
  ['setFeldAttendancePlan', () => apiClient.setFeldAttendancePlan('p1', 't', { planned_until: '2026-11-19T21:00:00.000Z' }), 'PUT', '/api/feld/attendance/p1/plan?token=t', { planned_until: '2026-11-19T21:00:00.000Z' }],
  ['getFeldAssignments', () => apiClient.getFeldAssignments('p1', 't/x'), 'GET', '/api/feld/assignments/p1?token=t%2Fx'],
  ['feldReportArrived', () => apiClient.feldReportArrived('i1', 'p 1', 't/x'), 'POST', '/api/feld/incidents/i1/arrived?token=t%2Fx&personnel_id=p%201'],
  ['feldReportPickup', () => apiClient.feldReportPickup('i1', 'p1', 't', true), 'POST', '/api/feld/incidents/i1/pickup?token=t&personnel_id=p1', { needed: true, note: null }],
  ['saveFeldRapport', () => apiClient.saveFeldRapport('i1', 'p1', 't', { summary: 'ok' } as never), 'PUT', '/api/feld/incidents/i1/rapport?token=t&personnel_id=p1', { summary: 'ok' }],
  ['deleteFeldPhoto', () => apiClient.deleteFeldPhoto('i1', 'p1', 't', 'a b.jpg'), 'DELETE', '/api/feld/incidents/i1/photos/a%20b.jpg?token=t&personnel_id=p1'],
  // Duplicate reports (R2)
  ['getDuplicateCandidates', () => apiClient.getDuplicateCandidates({ eventId: 'e1', lat: 47.5, lng: 7.5, address: ' Hauptstr. 6 ' }), 'GET', '/api/incidents/duplicate-candidates?event_id=e1&lat=47.5000000&lng=7.5000000&address=Hauptstr.+6'],
  ['getFeldDuplicateCandidates', () => apiClient.getFeldDuplicateCandidates('p1', 't/x', { lat: 47.5, lng: 7.5 }), 'GET', '/api/feld/duplicates?lat=47.5000000&lng=7.5000000&token=t%2Fx&personnel_id=p1'],
  ['mergeReport', () => apiClient.mergeReport('i1', { title: 'Keller' } as never), 'POST', '/api/incidents/merge-report', { target_id: 'i1', incident: { title: 'Keller' } }],
  ['mergeIncidentInto', () => apiClient.mergeIncidentInto('i2', 'i1'), 'POST', '/api/incidents/i2/merge', { target_id: 'i1' }],
  ['unmergeIncident', () => apiClient.unmergeIncident('i2'), 'POST', '/api/incidents/i2/unmerge'],
  ['answerNewAddress', () => apiClient.answerNewAddress('i2', { address: 'Teststrasse 82', rev: 'r1' }, true), 'POST', '/api/incidents/i2/new-address', { address: 'Teststrasse 82', rev: 'r1', take: true }],
  ['answerKpFrontLink', () => apiClient.answerKpFrontLink('i2', { front_id: 'f1', action: 'connect' }), 'POST', '/api/incidents/i2/kp-front/link', { front_id: 'f1', action: 'connect' }],
  ['dismissDuplicate', () => apiClient.dismissDuplicate('i2'), 'POST', '/api/incidents/i2/not-duplicate'],
  ['transferAssignments(undo)', () => apiClient.transferAssignments('i2', 'i1', ['a1']), 'POST', '/api/incidents/i2/transfer', { target_incident_id: 'i1', assignment_ids: ['a1'] }],
  ['transferAssignments(exclusive)', () => apiClient.transferAssignments('i1', 'i2', ['a1'], { exclusive: true }), 'POST', '/api/incidents/i1/transfer', { target_incident_id: 'i2', assignment_ids: ['a1'], exclusive: true }],
  ['attachEmergencyToEvent(merge)', () => apiClient.attachEmergencyToEvent('d1', 'e1', 'i1'), 'POST', '/api/divera/emergencies/d1/attach', { event_id: 'e1', merge_into_incident_id: 'i1' }],
  ['detachEmergency', () => apiClient.detachEmergency('d1', 'i1', 'e1'), 'POST', '/api/divera/emergencies/d1/detach', { incident_id: 'i1', event_id: 'e1' }],
  ['setIncidentFieldReport', () => apiClient.setIncidentFieldReport('i1', { kind: 'arrived' } as never), 'POST', '/api/incidents/i1/field-report', { kind: 'arrived' }],
  // Übungs-Steuerung «Regie»
  ['getRegie', () => apiClient.getRegie('e1'), 'GET', '/api/training/events/e1/regie'],
  ['setRegie', () => apiClient.setRegie('e1', { tempo: 'sturm' }), 'PUT', '/api/training/events/e1/regie', { tempo: 'sturm' }],
  ['setRegieHold', () => apiClient.setRegieHold('e1', 'i1', true), 'PUT', '/api/training/events/e1/regie/hold/i1', { held: true }],
  ['runRegieStep', () => apiClient.runRegieStep('e1', 'i1', 'reko_arrived'), 'POST', '/api/training/events/e1/regie/step/i1', { key: 'reko_arrived' }],
  ['runRegieStep(Lage entscheidet)', () => apiClient.runRegieStep('e1', 'i1', 'field_complete', null), 'POST', '/api/training/events/e1/regie/step/i1', { key: 'field_complete', pickup_needed: null }],
  // Print / users / setup
  ['queueBoardPrint', () => apiClient.queueBoardPrint('e1', { include_incidents: true }), 'POST', '/api/print/board/', { event_id: 'e1', include_incidents: true }],
  ['resetUserPassword', () => apiClient.resetUserPassword('u1', 'geheim'), 'POST', '/api/users/u1/reset-password', { new_password: 'geheim' }],
  ['deleteUser(permanent)', () => apiClient.deleteUser('u1', true), 'DELETE', '/api/users/u1?permanent=true'],
  ['createDemoSandbox', () => apiClient.createDemoSandbox(), 'POST', '/api/demo/sandbox'],
  ['claimSetup', () => apiClient.claimSetup({ username: 'admin' } as never), 'POST', '/api/setup', { username: 'admin' }],
  // Fehlerberichte: the consent state, its answer, a fresh install id
  ['getTelemetry', () => apiClient.getTelemetry(), 'GET', '/api/diag/telemetry'],
  ['setTelemetryConsent', () => apiClient.setTelemetryConsent('errors'), 'PUT', '/api/diag/telemetry/consent', { consent: 'errors' }],
  ['resetInstallId', () => apiClient.resetInstallId(), 'POST', '/api/diag/telemetry/install-id'],
]

describe('apiClient — what each method sends', () => {
  it.each(rows)('%s', async (_name, call, method, path, body) => {
    await call()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const request = sent()
    expect(request.method).toBe(method)
    expect(request.path).toBe(path)
    expect(request.body).toEqual(body)
    // Every call carries the session cookie and a timeout.
    expect(request.init.credentials).toBe('include')
    expect(request.init.signal).toBeInstanceOf(AbortSignal)
    expect((request.init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
  })

  it('board edits are keepalive, so a PATCH flushed on pagehide outlives the tab', async () => {
    await apiClient.updateIncident('i1', { priority: 'low' })
    expect(sent().path).toBe('/api/incidents/i1')
    expect(sent().init.keepalive).toBe(true)
  })

  it('the Reko token travels as a header, never in the body', async () => {
    await apiClient.updateRekoReport('r1', {}, { token: 'tok' })
    expect(sent().path).toBe('/api/reko/r1?submit=false')
    expect((sent().init.headers as Record<string, string>)['X-Reko-Token']).toBe('tok')
    await apiClient.deleteRekoPhoto('i1', 'tok', 'a.jpg')
    expect((sent().init.headers as Record<string, string>)['X-Reko-Token']).toBe('tok')
  })

  it('the Feld-Code goes to /unlock as JSON, outside the retrying transport', async () => {
    await apiClient.unlockFeld('t/x', '1234')
    const request = sent()
    expect(request.method).toBe('POST')
    expect(request.path).toBe('/api/feld/unlock?token=t%2Fx')
    // The phone's own id rides along, so wrong codes count per phone as well as per address.
    expect(request.body).toEqual({ code: '1234', device: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    expect(request.init.credentials).toBe('include')
  })

  // «Neu» while a phone waited at the door: a code of another length comes back with the length.
  it('a Feld-Code of another length rejects with the length, not as wrong', async () => {
    fetchMock.mockImplementation(async () =>
      json({ detail: { error: 'code_length', code_length: 6, message: 'x' } }, { status: 409 }),
    )
    await expect(apiClient.unlockFeld('t', '4829')).rejects.toMatchObject({ failure: { kind: 'length', codeLength: 6 } })
  })

  it('the Excel preview posts the file and the mode as multipart', async () => {
    await apiClient.previewExcelImport(new File(['x'], 'roster.xlsx'), 'append')
    const request = sent()
    expect(request.method).toBe('POST')
    expect(request.path).toBe('/api/admin/import/preview')
    expect(request.body).toEqual({ file: 'roster.xlsx', mode: 'append' })
  })

  it('URL builders fetch nothing and name the same paths', () => {
    expect(apiClient.getReportLogoUrl()).toBe(`${BASE}/api/settings/branding/logo`)
    expect(apiClient.getReportLogoUrl(7)).toBe(`${BASE}/api/settings/branding/logo?v=7`)
    expect(apiClient.feldPhotoUrl('i1', 'p1', 't/x', 'a b.jpg')).toBe(
      `${BASE}/api/feld/incidents/i1/photos/a%20b.jpg?token=t%2Fx&personnel_id=p1`,
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

})

describe('apiClient — the transport rules every method inherits', () => {
  it('retries a GET three times on a 5xx, then throws the server detail', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(async () => json({ detail: 'kaputt' }, { status: 503 }))
    const promise = apiClient.getAllSettings()
    const assertion = expect(promise).rejects.toMatchObject({ status: 503, message: 'kaputt' })
    await vi.runAllTimersAsync()
    await assertion
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(toast.error).toHaveBeenCalledTimes(1)
    // Its time is up. The mocked toast never closes by itself, and while «kaputt» counts as on
    // screen the next failure with that text stays silent – also a second run of this test.
    toast.error.mock.calls[0][1].onAutoClose()
  })

  // A 502 from the proxy says nothing about whether the backend committed (review F07).
  it('never retries a mutation, not even on a 502', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(async () => json({}, { status: 502 }))
    const promise = apiClient.reorderIncidents('e1', [])
    const assertion = expect(promise).rejects.toBeInstanceOf(ApiError)
    await vi.runAllTimersAsync()
    await assertion
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('does not retry a 4xx', async () => {
    fetchMock.mockImplementation(async () => json({ detail: 'weg' }, { status: 404 }))
    await expect(apiClient.getIncident('i1')).rejects.toMatchObject({ status: 404, message: 'weg' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a 409 is the caller\'s to explain: no generic toast', async () => {
    fetchMock.mockImplementation(async () => json({ detail: 'veraltet' }, { status: 409 }))
    await expect(apiClient.updateIncident('i1', {})).rejects.toMatchObject({ status: 409, isConflict: true })
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a 401 announces the expired session instead of toasting', async () => {
    const dispatch = vi.spyOn(window, 'dispatchEvent')
    fetchMock.mockImplementation(async () => json({ detail: 'nope' }, { status: 401 }))
    await expect(apiClient.getUsers()).rejects.toMatchObject({ status: 401 })
    expect(dispatch.mock.calls.some(([event]) => event.type === 'kp:session-expired')).toBe(true)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a 401 of an ended access token renews the login and sends the write again, once', async () => {
    const dispatch = vi.spyOn(window, 'dispatchEvent')
    const user = { id: 'u1', username: 'kp', role: 'editor' }
    fetchMock
      .mockResolvedValueOnce(json({}, { status: 401 }))
      .mockResolvedValueOnce(json(user))
      .mockResolvedValueOnce(json({ id: 'i1' }))
    await expect(apiClient.updateIncident('i1', {})).resolves.toEqual({ id: 'i1' })
    expect(fetchMock.mock.calls.map(([url]) => String(url).replace(/^.*\/api/, '/api'))).toEqual([
      '/api/incidents/i1', '/api/auth/refresh', '/api/incidents/i1',
    ])
    expect(dispatch.mock.calls.some(([event]) => event.type === 'kp:session-expired')).toBe(false)
  })

  it('a 401 whose renewal gets no answer is an outage, not the end of the login', async () => {
    const dispatch = vi.spyOn(window, 'dispatchEvent')
    fetchMock
      .mockResolvedValueOnce(json({}, { status: 401 }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(apiClient.updateIncident('i1', {})).rejects.toBeInstanceOf(NetworkError)
    expect(dispatch.mock.calls.some(([event]) => event.type === 'kp:session-expired')).toBe(false)
  })

  it('a rejected share credential leaves the editor session alone', async () => {
    const dispatch = vi.spyOn(window, 'dispatchEvent')
    fetchMock.mockImplementation(async () => json({ detail: 'expired' }, { status: 401 }))
    await expect(apiClient.getViewerData('expired')).rejects.toMatchObject({ status: 401 })
    expect(dispatch.mock.calls.some(([event]) => event.type === 'kp:session-expired')).toBe(false)
  })

  it('skipToast keeps a failure quiet', async () => {
    fetchMock.mockImplementation(async () => json({ detail: 'x' }, { status: 400 }))
    await expect(apiClient.rotateAlarmWebhookSecret()).rejects.toBeInstanceOf(ApiError)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a bodyless route resolves on 204; a route that promises a body refuses an answer without one', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await expect(apiClient.deleteIncident('i1')).resolves.toBeUndefined()
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await expect(apiClient.getIncident('i1')).rejects.toBeInstanceOf(ApiError)
    fetchMock.mockResolvedValueOnce(new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } }))
    await expect(apiClient.getIncident('i1')).rejects.toBeInstanceOf(ApiError)
  })

  it("the bell's lost answer stays the bell's: no board-wide outage, no toast", async () => {
    await apiClient.getAllSettings() // reachable
    fetchMock.mockImplementation(async () => {
      throw new TypeError('Load failed')
    })
    await expect(apiClient.getNotificationSettings()).rejects.toBeInstanceOf(NetworkError)
    expect(getRestReachable()).toBe(true)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('an outage raises ONE persistent toast and flips reachability; the next answer clears both', async () => {
    vi.useFakeTimers()
    const seen: boolean[] = []
    const unsubscribe = onRestReachableChange((reachable) => seen.push(reachable))
    fetchMock.mockImplementation(async () => {
      throw new TypeError('Failed to fetch')
    })
    const first = expect(apiClient.getAllSettings()).rejects.toBeInstanceOf(NetworkError)
    const second = expect(apiClient.getAllSettings()).rejects.toBeInstanceOf(NetworkError)
    await vi.runAllTimersAsync()
    await first
    await second
    expect(getRestReachable()).toBe(false)
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error.mock.calls[0][1]).toMatchObject({ id: 'api-connection-lost', duration: Infinity })

    fetchMock.mockImplementation(async () => json())
    await apiClient.getAllSettings()
    expect(getRestReachable()).toBe(true)
    expect(toast.dismiss).toHaveBeenCalledWith('api-connection-lost')
    expect(seen).toEqual([false, true])
    unsubscribe()
  })

  // Sweep 22.12.2026: a restart of the server stacked nine «API Fehler – 502 Bad Gateway».
  it('a server with a fault raises one toast in words, never the proxy\'s page or its code', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(async () => new Response('<html>502 Bad Gateway</html>', { status: 502, statusText: 'Bad Gateway' }))
    const failures = [1, 2, 3].map(() => apiClient.getAllSettings().catch((error: unknown) => error))
    await vi.runAllTimersAsync()
    for (const error of await Promise.all(failures)) {
      expect(error).toBeInstanceOf(ApiError)
      expect((error as ApiError).message).not.toMatch(/502|Gateway/)
    }
    expect(toast.error).toHaveBeenCalledOnce()
    const [title] = toast.error.mock.calls[0]
    expect(title).not.toMatch(/502|Gateway/)

    // A write is said for itself: a page that takes over for its reads does not take it down.
    const write = expect(apiClient.deleteEvent('e1')).rejects.toBeInstanceOf(ApiError)
    await vi.runAllTimersAsync()
    await write
    expect(toast.error).toHaveBeenLastCalledWith(title, { id: `api-write-failed:${title}` })
    const release = claimOutageVoice({ reads: true })
    expect(toast.dismiss).toHaveBeenCalledWith(`api-read-failed:${title}`)
    expect(toast.dismiss).not.toHaveBeenCalledWith(`api-write-failed:${title}`)
    release()
  })

  // UX-DESKTOP-11: the page head already says it – a red sticky toast on top was a second voice.
  it('stays quiet while the page head holds the outage, and a claim takes a raised toast down', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(async () => {
      throw new TypeError('Failed to fetch')
    })
    const outage = expect(apiClient.getAllSettings()).rejects.toBeInstanceOf(NetworkError)
    await vi.runAllTimersAsync()
    await outage
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error.mock.calls[0][0]).toBe('Server nicht erreichbar – angezeigt wird der letzte Stand')

    const release = claimOutageVoice({ reads: false })
    expect(toast.dismiss).toHaveBeenCalledWith('api-connection-lost')
    const again = expect(apiClient.getAllSettings()).rejects.toBeInstanceOf(NetworkError)
    await vi.runAllTimersAsync()
    await again
    expect(toast.error).toHaveBeenCalledTimes(1)

    release()
    fetchMock.mockImplementation(async () => json())
    await apiClient.getAllSettings()
  })
  it('says one message once for all the reads that fail with it, and none while the page says that nothing was loaded', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(async () => json({ detail: 'Datenbank nicht erreichbar' }, { status: 500 }))
    const failAll = async () => {
      const reads = [apiClient.getAllSettings(), apiClient.getAllPersonnel(), apiClient.getVehicles()].map((read) => expect(read).rejects.toBeInstanceOf(ApiError))
      await vi.runAllTimersAsync()
      await Promise.all(reads)
    }
    await failAll()
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Das hat nicht geklappt', expect.objectContaining({ id: 'api-read-failed:Datenbank nicht erreichbar' }))
    // its time is up: the next failure may speak again
    toast.error.mock.calls[0][1].onAutoClose()

    // an old board on screen: a read can still fail for a reason of its own
    toast.error.mockClear()
    const releaseOld = claimOutageVoice({ reads: false })
    expect(toast.dismiss).not.toHaveBeenCalled()
    await failAll()
    expect(toast.error).toHaveBeenCalledOnce()
    releaseOld()

    toast.error.mockClear()
    const release = claimOutageVoice({ reads: true })
    expect(toast.dismiss).toHaveBeenCalledWith('api-read-failed:Datenbank nicht erreichbar')
    await failAll()
    expect(toast.error).not.toHaveBeenCalled()
    release()
  })
})

import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH4_ENDPOINTS = {
  'R26-F16': R26_ENDPOINTS['R26-F16'],
  'R26-F17': R26_ENDPOINTS['R26-F17'],
  'R26-F18': R26_ENDPOINTS['R26-F18'],
  'R26-F19': R26_ENDPOINTS['R26-F19'],
  'R26-F20': R26_ENDPOINTS['R26-F20'],
} as const;
export {
  R26ApiError as R26Batch4ApiError,
  createR26Record as createR26Batch4Record,
  deleteR26Record as deleteR26Batch4Record,
  fetchR26SseSnapshot as fetchR26Batch4SseSnapshot,
  listR26Records as listR26Batch4Records,
  toggleR26DegradedMode as toggleR26Batch4DegradedMode,
  updateR26Record as updateR26Batch4Record,
} from './r26Client';

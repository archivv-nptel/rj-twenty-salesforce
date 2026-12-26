import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH7_ENDPOINTS = {
  'R26-F31': R26_ENDPOINTS['R26-F31'],
  'R26-F32': R26_ENDPOINTS['R26-F32'],
  'R26-F33': R26_ENDPOINTS['R26-F33'],
  'R26-F34': R26_ENDPOINTS['R26-F34'],
  'R26-F35': R26_ENDPOINTS['R26-F35'],
} as const;
export {
  R26ApiError as R26Batch7ApiError,
  createR26Record as createR26Batch7Record,
  deleteR26Record as deleteR26Batch7Record,
  fetchR26SseSnapshot as fetchR26Batch7SseSnapshot,
  listR26Records as listR26Batch7Records,
  toggleR26DegradedMode as toggleR26Batch7DegradedMode,
  updateR26Record as updateR26Batch7Record,
} from './r26Client';

import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH15_ENDPOINTS = {
  'R26-F71': R26_ENDPOINTS['R26-F71'],
  'R26-F72': R26_ENDPOINTS['R26-F72'],
  'R26-F73': R26_ENDPOINTS['R26-F73'],
  'R26-F74': R26_ENDPOINTS['R26-F74'],
  'R26-F75': R26_ENDPOINTS['R26-F75'],
} as const;
export {
  R26ApiError as R26Batch15ApiError,
  createR26Record as createR26Batch15Record,
  deleteR26Record as deleteR26Batch15Record,
  fetchR26SseSnapshot as fetchR26Batch15SseSnapshot,
  listR26Records as listR26Batch15Records,
  toggleR26DegradedMode as toggleR26Batch15DegradedMode,
  updateR26Record as updateR26Batch15Record,
} from './r26Client';

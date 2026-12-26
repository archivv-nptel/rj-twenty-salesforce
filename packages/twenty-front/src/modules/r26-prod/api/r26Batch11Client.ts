import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH11_ENDPOINTS = {
  'R26-F51': R26_ENDPOINTS['R26-F51'],
  'R26-F52': R26_ENDPOINTS['R26-F52'],
  'R26-F53': R26_ENDPOINTS['R26-F53'],
  'R26-F54': R26_ENDPOINTS['R26-F54'],
  'R26-F55': R26_ENDPOINTS['R26-F55'],
} as const;
export {
  R26ApiError as R26Batch11ApiError,
  createR26Record as createR26Batch11Record,
  deleteR26Record as deleteR26Batch11Record,
  fetchR26SseSnapshot as fetchR26Batch11SseSnapshot,
  listR26Records as listR26Batch11Records,
  toggleR26DegradedMode as toggleR26Batch11DegradedMode,
  updateR26Record as updateR26Batch11Record,
} from './r26Client';

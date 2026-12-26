import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH9_ENDPOINTS = {
  'R26-F41': R26_ENDPOINTS['R26-F41'],
  'R26-F42': R26_ENDPOINTS['R26-F42'],
  'R26-F43': R26_ENDPOINTS['R26-F43'],
  'R26-F44': R26_ENDPOINTS['R26-F44'],
  'R26-F45': R26_ENDPOINTS['R26-F45'],
} as const;
export {
  R26ApiError as R26Batch9ApiError,
  createR26Record as createR26Batch9Record,
  deleteR26Record as deleteR26Batch9Record,
  fetchR26SseSnapshot as fetchR26Batch9SseSnapshot,
  listR26Records as listR26Batch9Records,
  toggleR26DegradedMode as toggleR26Batch9DegradedMode,
  updateR26Record as updateR26Batch9Record,
} from './r26Client';

import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH6_ENDPOINTS = {
  'R26-F26': R26_ENDPOINTS['R26-F26'],
  'R26-F27': R26_ENDPOINTS['R26-F27'],
  'R26-F28': R26_ENDPOINTS['R26-F28'],
  'R26-F29': R26_ENDPOINTS['R26-F29'],
  'R26-F30': R26_ENDPOINTS['R26-F30'],
} as const;
export {
  R26ApiError as R26Batch6ApiError,
  createR26Record as createR26Batch6Record,
  deleteR26Record as deleteR26Batch6Record,
  fetchR26SseSnapshot as fetchR26Batch6SseSnapshot,
  listR26Records as listR26Batch6Records,
  toggleR26DegradedMode as toggleR26Batch6DegradedMode,
  updateR26Record as updateR26Batch6Record,
} from './r26Client';

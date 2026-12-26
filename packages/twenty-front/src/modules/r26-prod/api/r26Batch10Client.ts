import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH10_ENDPOINTS = {
  'R26-F46': R26_ENDPOINTS['R26-F46'],
  'R26-F47': R26_ENDPOINTS['R26-F47'],
  'R26-F48': R26_ENDPOINTS['R26-F48'],
  'R26-F49': R26_ENDPOINTS['R26-F49'],
  'R26-F50': R26_ENDPOINTS['R26-F50'],
} as const;
export {
  R26ApiError as R26Batch10ApiError,
  createR26Record as createR26Batch10Record,
  deleteR26Record as deleteR26Batch10Record,
  fetchR26SseSnapshot as fetchR26Batch10SseSnapshot,
  listR26Records as listR26Batch10Records,
  toggleR26DegradedMode as toggleR26Batch10DegradedMode,
  updateR26Record as updateR26Batch10Record,
} from './r26Client';

import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH13_ENDPOINTS = {
  'R26-F61': R26_ENDPOINTS['R26-F61'],
  'R26-F62': R26_ENDPOINTS['R26-F62'],
  'R26-F63': R26_ENDPOINTS['R26-F63'],
  'R26-F64': R26_ENDPOINTS['R26-F64'],
  'R26-F65': R26_ENDPOINTS['R26-F65'],
} as const;
export {
  R26ApiError as R26Batch13ApiError,
  createR26Record as createR26Batch13Record,
  deleteR26Record as deleteR26Batch13Record,
  fetchR26SseSnapshot as fetchR26Batch13SseSnapshot,
  listR26Records as listR26Batch13Records,
  toggleR26DegradedMode as toggleR26Batch13DegradedMode,
  updateR26Record as updateR26Batch13Record,
} from './r26Client';

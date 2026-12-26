import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH5_ENDPOINTS = {
  'R26-F21': R26_ENDPOINTS['R26-F21'],
  'R26-F22': R26_ENDPOINTS['R26-F22'],
  'R26-F23': R26_ENDPOINTS['R26-F23'],
  'R26-F24': R26_ENDPOINTS['R26-F24'],
  'R26-F25': R26_ENDPOINTS['R26-F25'],
} as const;
export {
  R26ApiError as R26Batch5ApiError,
  createR26Record as createR26Batch5Record,
  deleteR26Record as deleteR26Batch5Record,
  fetchR26SseSnapshot as fetchR26Batch5SseSnapshot,
  listR26Records as listR26Batch5Records,
  toggleR26DegradedMode as toggleR26Batch5DegradedMode,
  updateR26Record as updateR26Batch5Record,
} from './r26Client';

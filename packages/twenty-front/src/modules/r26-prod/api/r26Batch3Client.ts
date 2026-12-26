import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH3_ENDPOINTS = {
  'R26-F11': R26_ENDPOINTS['R26-F11'],
  'R26-F12': R26_ENDPOINTS['R26-F12'],
  'R26-F13': R26_ENDPOINTS['R26-F13'],
  'R26-F14': R26_ENDPOINTS['R26-F14'],
  'R26-F15': R26_ENDPOINTS['R26-F15'],
} as const;
export {
  R26ApiError as R26Batch3ApiError,
  createR26Record as createR26Batch3Record,
  deleteR26Record as deleteR26Batch3Record,
  fetchR26SseSnapshot as fetchR26Batch3SseSnapshot,
  listR26Records as listR26Batch3Records,
  toggleR26DegradedMode as toggleR26Batch3DegradedMode,
  updateR26Record as updateR26Batch3Record,
} from './r26Client';

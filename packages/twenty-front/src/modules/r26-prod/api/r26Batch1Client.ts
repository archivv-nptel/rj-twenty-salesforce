import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH1_ENDPOINTS = {
  'R26-F01': R26_ENDPOINTS['R26-F01'].primary,
  'R26-F02': R26_ENDPOINTS['R26-F02'].primary,
  'R26-F03': R26_ENDPOINTS['R26-F03'].primary,
  'R26-F04': R26_ENDPOINTS['R26-F04'].primary,
  'R26-F05': R26_ENDPOINTS['R26-F05'].primary,
} as const;
export {
  R26ApiError,
  createR26Record,
  deleteR26Record,
  fetchR26SseSnapshot,
  listR26Records,
  toggleR26DegradedMode,
  updateR26Record,
} from './r26Client';

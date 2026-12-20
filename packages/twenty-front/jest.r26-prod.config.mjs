import baseConfig from './jest.config.mjs';

const r26ProdJestConfig = {
  ...baseConfig,
  testEnvironment: 'node',
  setupFilesAfterEnv: [],
  testMatch: ['<rootDir>/src/modules/r26-prod/**/*.test.tsx'],
};

export default r26ProdJestConfig;

import baseConfig from './jest.config.mjs';

const r26ProdJestConfig = {
  ...baseConfig,
  testEnvironment: 'node',
  setupFilesAfterEnv: [
    '<rootDir>/src/modules/r26-prod/testing/activateEnglish.ts',
  ],
  testMatch: ['<rootDir>/src/modules/r26-prod/**/*.test.tsx'],
};

export default r26ProdJestConfig;

import eslintConfigPrettier from 'eslint-config-prettier';

export default [
  {
    files: ['src/**/*.ts'],
  },
  eslintConfigPrettier,
  {
    ignores: ['dist/**', 'node_modules/**'],
  },
];
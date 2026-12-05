import parser from '@typescript-eslint/parser';
import hooks from 'eslint-plugin-react-hooks';
export default [{
  files: ['src/**/*.{ts,tsx}'],
  ignores: ['src/__tests__/**'],
  languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true }, sourceType: 'module' } },
  plugins: { 'react-hooks': hooks },
  rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'error' },
}];

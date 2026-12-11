import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';

/**
 * Flat ESLint config for the Next.js app (Next 16 removed `next lint`;
 * run `npm run lint --workspace=@lms/web`, which calls the eslint CLI).
 * Errors fail CI. Style and React Compiler advisories are warnings so the
 * gate stays green on existing code while still showing them.
 */
const eslintConfig = [
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      // React Compiler advisories (eslint-plugin-react-hooks v7). Existing
      // code predates them; keep them visible without failing the gate.
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/immutability': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    ignores: ['.next/**', 'node_modules/**', 'next-env.d.ts', 'public/**'],
  },
];

export default eslintConfig;

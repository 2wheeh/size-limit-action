import { defineConfig } from 'vite-plus';

export default defineConfig({
  pack: {
    entry: ['src/index.ts'],
    format: ['esm'],
    platform: 'node',
    target: 'node24',
    outDir: 'dist',
    clean: true,
    dts: false,
    sourcemap: false,
    deps: {
      alwaysBundle: [/.*/],
      onlyBundle: false,
    },
    outputOptions: {
      entryFileNames: 'index.js',
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
    },
    ignorePatterns: ['dist/**'],
  },
  fmt: {
    singleQuote: true,
    semi: true,
    ignorePatterns: ['dist/**', 'pnpm-lock.yaml'],
  },
});

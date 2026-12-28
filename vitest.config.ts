import * as path from 'path';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  // Extension-host code runs against a small fake, so no VS Code is needed for unit tests.
  resolve: { alias: { vscode: path.resolve(__dirname, 'test/unit/fakes/vscode.ts') } },
  test: { include: ['test/unit/**/*.test.ts'], testTimeout: 15000 },
});

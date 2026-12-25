import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint();

describe('engine import boundary', () => {
  it.each([
    ['assets/scripts/core/probe.ts', "import 'cc';", 'no-restricted-imports'],
    [
      'assets/scripts/application/probe.ts',
      "export * from 'cc/env';",
      'no-restricted-imports',
    ],
    [
      'assets/scripts/core/probe.ts',
      "void import('cc');",
      'no-restricted-syntax',
    ],
    [
      'assets/scripts/core/probe.ts',
      "void import('cc/env');",
      'no-restricted-syntax',
    ],
    [
      'assets/scripts/core/probe.ts',
      "export type Engine = import('cc').Component;",
      'no-restricted-syntax',
    ],
  ])('rejects %s containing %s', async (filePath, source, ruleId) => {
    const results = await eslint.lintText(source, { filePath });
    expect(results).toHaveLength(1);
    expect(results[0]?.messages).toEqual([
      expect.objectContaining({ ruleId, severity: 2 }),
    ]);
  });

  it('allows a Creator import in the adapter', async () => {
    const results = await eslint.lintText("import 'cc';", {
      filePath: 'assets/scripts/adapters/probe.ts',
    });
    expect(results).toHaveLength(1);
    expect(results[0]?.messages).toEqual([]);
  });
});

describe('script layer import boundaries', () => {
  it.each([
    [
      'assets/scripts/core/probe.ts',
      "import '../application/probe';",
      'core',
      'application',
    ],
    [
      'assets/scripts/core/domain/probe.ts',
      "export * from '../../presentation/probe';",
      'core',
      'presentation',
    ],
    [
      'assets/scripts/core/probe.ts',
      "export type { Model } from '../adapters/probe';",
      'core',
      'adapters',
    ],
    [
      'assets/scripts/application/probe.ts',
      "void import('../presentation/probe');",
      'application',
      'presentation',
    ],
    [
      'assets/scripts/application/probe.ts',
      'void import(`../adapters/probe`);',
      'application',
      'adapters',
    ],
    [
      'assets/scripts/application/probe.ts',
      "export type Model = import('../adapters/probe').Model;",
      'application',
      'adapters',
    ],
    [
      'assets/scripts/core/probe.ts',
      "import type { Model } from 'db://assets/scripts/application/probe'; export type { Model };",
      'core',
      'application',
    ],
  ])('rejects %s containing %s', async (filePath, source, from, to) => {
    const results = await eslint.lintText(source, { filePath });
    expect(results).toHaveLength(1);
    expect(results[0]?.messages).toEqual([
      expect.objectContaining({
        ruleId: 'architecture/layer-imports',
        severity: 2,
        message: `Keep ${to} imports out of ${from}.`,
      }),
    ]);
  });

  it.each([
    ['assets/scripts/core/probe.ts', "import './application';"],
    ['assets/scripts/core/probe.ts', "import './presentation';"],
    ['assets/scripts/core/nested/probe.ts', "import '../adapters/probe';"],
    ['assets/scripts/core/probe.ts', "import '../application-tools/probe';"],
    ['assets/scripts/application/probe.ts', "import '../core/probe';"],
    ['assets/scripts/adapters/probe.ts', "import '../application/probe';"],
    ['assets/scripts/presentation/probe.ts', "import '../application/probe';"],
  ])('allows %s containing %s', async (filePath, source) => {
    const results = await eslint.lintText(source, { filePath });
    expect(results).toHaveLength(1);
    expect(results[0]?.messages).toEqual([]);
  });
});

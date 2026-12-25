import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import { dirname, relative, resolve, sep } from 'node:path';
import tseslint from 'typescript-eslint';

const assetsDirectory = resolve(import.meta.dirname, 'assets');
const scriptsDirectory = resolve(assetsDirectory, 'scripts');

const layerImports = {
  meta: {
    schema: [],
    messages: {
      forbidden: 'Keep {{targetLayer}} imports out of {{importingLayer}}.',
    },
  },
  create(context) {
    const importingLayer = relative(scriptsDirectory, context.filename).split(
      sep,
    )[0];
    const forbiddenLayers =
      importingLayer === 'core'
        ? ['adapters', 'presentation', 'application']
        : ['adapters', 'presentation'];

    function checkSource(source) {
      const specifier =
        source?.type === 'TemplateLiteral' && source.expressions.length === 0
          ? source.quasis[0].value.cooked
          : source?.value;
      if (typeof specifier !== 'string') return;

      let target;
      if (specifier.startsWith('db://assets/')) {
        target = resolve(
          assetsDirectory,
          specifier.slice('db://assets/'.length),
        );
      } else if (/^\.\.?($|\/)/.test(specifier)) {
        target = resolve(dirname(context.filename), specifier);
      } else {
        return;
      }

      const targetLayer = relative(scriptsDirectory, target).split(sep)[0];
      if (forbiddenLayers.includes(targetLayer)) {
        context.report({
          node: source,
          messageId: 'forbidden',
          data: { importingLayer, targetLayer },
        });
      }
    }

    function checkImport(node) {
      checkSource(node.source);
    }

    return {
      ImportDeclaration: checkImport,
      ImportExpression: checkImport,
      ExportAllDeclaration: checkImport,
      ExportNamedDeclaration: checkImport,
      TSImportType: checkImport,
      TSExternalModuleReference(node) {
        checkSource(node.expression);
      },
    };
  },
};

export default defineConfig(
  {
    ignores: [
      '.xingai/',
      'library/',
      'temp/',
      'local/',
      'build/',
      'profiles/',
      'coverage/',
      'native/',
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['assets/scripts/{core,application}/**/*.ts'],
    plugins: { architecture: { rules: { 'layer-imports': layerImports } } },
    rules: {
      'architecture/layer-imports': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'cc',
              message: 'Keep Cocos imports in adapters and presentation.',
            },
          ],
          patterns: [
            {
              group: ['cc/**', '@cocos/**'],
              message: 'Keep Cocos imports in adapters and presentation.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            ':matches(ImportExpression, TSImportType)[source.value=/^(cc$|cc\\x2f|@cocos\\x2f)/]',
          message: 'Keep Cocos imports in adapters and presentation.',
        },
      ],
    },
  },
);

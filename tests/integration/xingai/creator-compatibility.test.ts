import * as ts from 'typescript';
import { expect, it } from 'vitest';

// Creator 3.8.8's release transform assumes arrays for spread. A spread Set
// yielded a single bogus unit slot, and a Map iterator broke board setup.
// Use Array.from for iterables. Keep this check runnable without Creator.
it('uses array operands for Xingai spreads in the Creator export', () => {
  const files = ts.sys.readDirectory('assets/scripts', ['.ts']);
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    types: [],
  });
  const types = program.getTypeChecker();
  const unsafe: string[] = [];
  const array = (type: ts.Type): boolean =>
    type.isUnion()
      ? type.types.every(array)
      : types.isArrayType(type) || types.isTupleType(type);
  const scripts = files.filter((file) => file.includes('/xingai/'));
  expect(scripts.length).toBeGreaterThan(0);
  for (const file of scripts) {
    const source = program.getSourceFile(file)!;
    function visit(node: ts.Node): void {
      if (ts.isSpreadElement(node)) {
        const type = types.getTypeAtLocation(node.expression);
        if (!array(type)) {
          const line =
            source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          unsafe.push(
            `${file}:${line} ${node.getText()} (${types.typeToString(type)})`,
          );
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  expect(unsafe).toEqual([]);
});

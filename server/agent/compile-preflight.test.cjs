'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { repairProjectImports } = require('./compile-preflight');

// In runner images the template dependencies live in /app, while this test lives in /agent.
const projectRequire = createRequire(path.join(process.cwd(), 'package.json'));
const ts = projectRequire('typescript');
const typescriptDirectory = path.dirname(projectRequire.resolve('typescript/package.json'));

function fixture(t, files, overrides = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bump-import-preflight-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = {
    compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', jsx: 'preserve',
      noEmit: true, strict: true, noUnusedLocals: true, noUnusedParameters: true,
      verbatimModuleSyntax: true, noUncheckedSideEffectImports: true,
      skipLibCheck: true, types: [], paths: { '@/*': ['./src/*'] },
      ...overrides.compilerOptions,
    },
    include: ['src'],
    ...Object.fromEntries(Object.entries(overrides).filter(([key]) => key !== 'compilerOptions')),
  };
  const entries = {
    'package.json': JSON.stringify({ type: 'module' }),
    'tsconfig.app.json': JSON.stringify(config, null, 2),
    ...files,
  };
  for (const [file, content] of Object.entries(entries)) {
    const destination = path.join(root, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, content);
  }
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  fs.symlinkSync(typescriptDirectory, path.join(root, 'node_modules', 'typescript'), 'dir');
  return {
    root,
    read: file => fs.readFileSync(path.join(root, file), 'utf8'),
    diagnostics() {
      const configPath = path.join(root, 'tsconfig.app.json');
      const read = ts.readConfigFile(configPath, ts.sys.readFile);
      const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, root, undefined, configPath);
      const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
      return [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
    },
  };
}

function assertCompiles(project) {
  assert.deepEqual(project.diagnostics().map(d => `${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`), []);
}

const components = {
  'src/components/ui/badge.tsx': 'export function Badge() { return null; }\n',
  'src/components/ui/progress.tsx': 'export function Progress() { return null; }\n',
};

test('native account settings require auth restoration before the router across component boundaries', t => {
  const provider = 'src/integrations/bump-auth/AuthProvider.tsx';
  const files = {
    [provider]: 'export function AuthProvider({children}) { return children; }',
    'src/auth.ts': "export { AuthProvider as Session } from './integrations/bump-auth/AuthProvider';",
    'src/App.tsx': "import {Session} from './auth'; export default function App() { return <Session><Home /></Session>; }",
    'src/main.tsx': "import {HashRouter as Router} from 'react-router-dom'; import App from './App'; root.render(<Router><App /></Router>);",
  };
  const { root } = fixture(t, files);
  const verify = () => require('./auth-router-order').verifyAuthRouterOrder(root, Object.keys(files));
  assert.throws(verify, /AuthProvider outside HashRouter/);
  const fastBuild = spawnSync(process.execPath, [path.join(__dirname, 'verify-project-build.js'), '--no-repair'], { cwd: root, encoding: 'utf8' });
  assert.equal(fastBuild.status, 1);
  assert.match(fastBuild.stderr, /AuthProvider outside HashRouter/);
  fs.writeFileSync(path.join(root, 'src/App.tsx'), "import * as Routing from 'react-router-dom'; export default () => <Routing.HashRouter><Home /></Routing.HashRouter>;");
  fs.writeFileSync(path.join(root, 'src/main.tsx'), "import App from './App'; import {Session} from './auth'; root.render(<Session><App /></Session>);");
  assert.doesNotThrow(verify);
  fs.writeFileSync(path.join(root, 'src/App.tsx'), "import * as Routing from 'react-router-dom'; import {Session} from './auth'; export default () => <Routing.HashRouter><Session><Home /></Session></Routing.HashRouter>;");
  assert.throws(verify, /AuthProvider outside HashRouter/);
  fs.writeFileSync(path.join(root, 'src/App.tsx'), "import {HashRouter} from 'react-router-dom'; import {AuthProvider} from 'other-auth'; export default () => <HashRouter><AuthProvider /></HashRouter>;");
  assert.doesNotThrow(verify);
});

test('repairs the reported UI paths and unused icons, then passes unchanged strict TypeScript checks', t => {
  const file = 'src/pages/SetDetailPage.tsx';
  const project = fixture(t, {
    ...components,
    'src/icons.ts': 'export const Sparkles = 1; export const CheckCircle2 = 2; export function Star() { return null; }',
    [file]: `import { Badge } from '../ui/badge';
import { Progress } from '../ui/progress';
import { Sparkles, CheckCircle2, Star } from '../icons';
export function SetDetailPage() { return <><Badge /><Progress /><Star /></>; }
`,
  });
  const configBefore = project.read('tsconfig.app.json');
  assert(project.diagnostics().some(d => d.code === 2307));
  assert(project.diagnostics().some(d => d.code === 6133));
  const result = repairProjectImports(project.root);
  assert.deepEqual(result.changedFiles, [file]);
  assert.equal(result.repairs.length, 3);
  assert.match(project.read(file), /from '\.\.\/components\/ui\/badge'/);
  assert.match(project.read(file), /from '\.\.\/components\/ui\/progress'/);
  assert.doesNotMatch(project.read(file), /Sparkles|CheckCircle2/);
  assertCompiles(project);
  assert.equal(project.read('tsconfig.app.json'), configBefore);
  assert.deepEqual(repairProjectImports(project.root), { repairs: [], changedFiles: [] });
});

test('honors aliases and falls back to a verified relative canonical path for a different @ mapping', t => {
  const project = fixture(t, {
    ...components,
    'src/pages/A.tsx': `import { Badge } from '@/ui/badge'; export const A = <Badge />;`,
  });
  repairProjectImports(project.root);
  assert.match(project.read('src/pages/A.tsx'), /@\/components\/ui\/badge/);
  assertCompiles(project);

  const customAlias = fixture(t, {
    ...components,
    'src/pages/A.tsx': `import { Badge } from '@/ui/badge'; export const A = <Badge />;`,
  }, { compilerOptions: { paths: { '@/*': ['./src/custom/*'] } } });
  repairProjectImports(customAlias.root);
  assert.match(customAlias.read('src/pages/A.tsx'), /\.\.\/components\/ui\/badge/);
  assertCompiles(customAlias);

  const redirectedAlias = fixture(t, {
    ...components,
    'src/pages/A.tsx': `import { Badge } from '@/ui/badge'; export const A = <Badge />;`,
  }, { compilerOptions: { paths: { '@/components/ui/badge': ['./src/components/ui/progress.tsx'] } } });
  repairProjectImports(redirectedAlias.root);
  assert.match(redirectedAlias.read('src/pages/A.tsx'), /\.\.\/components\/ui\/badge/);
  assertCompiles(redirectedAlias);
});

test('leaves valid custom UI paths, package imports and side-effect imports unchanged', t => {
  const file = 'src/pages/A.tsx';
  const source = `import { Badge } from '../ui/badge';
import { Progress } from '@/components/ui/progress';
import { external } from 'custom-library';
import '../effects';
export const A = <><Badge /><Progress /></>;
export const value = external;
`;
  const project = fixture(t, {
    ...components,
    'src/ui/badge.tsx': 'export function Badge() { return null; }',
    'src/effects.ts': 'export {};',
    'node_modules/custom-library/package.json': '{"name":"custom-library","types":"index.d.ts"}',
    'node_modules/custom-library/index.d.ts': 'export declare const external: number;',
    [file]: source,
  });
  assert.deepEqual(repairProjectImports(project.root), { repairs: [], changedFiles: [] });
  assert.equal(project.read(file), source);
  assertCompiles(project);
});

test('does not invent missing components or hide unrelated module, export and type errors', t => {
  const file = 'src/pages/Broken.ts';
  const source = `import type { Missing } from '../missing-module';
import { Badge } from '../ui/badge';
import { IncorrectExport } from '../real-module';
export const broken: number = 'not a number';
export const value = Badge;
`;
  const project = fixture(t, { [file]: source, 'src/real-module.ts': 'export const ActualExport = 1;' });
  const before = project.diagnostics().map(d => d.code).sort();
  assert(before.includes(2307));
  assert(before.includes(2305));
  assert(before.includes(2322));
  assert.deepEqual(repairProjectImports(project.root), { repairs: [], changedFiles: [] });
  assert.equal(project.read(file), source);
  assert.deepEqual(project.diagnostics().map(d => d.code).sort(), before);
});

test('preserves module side effects when removing every value binding and deletes a whole type-only import', t => {
  const project = fixture(t, {
    'src/effects.ts': `export const Unused = 1; export const Another = 2; export default 3; export interface Model { value: number }`,
    'src/page.ts': `import { Unused, Another } from './effects';
import UnusedDefault from './effects';
import * as UnusedNamespace from './effects';
import type { Model } from './effects';
export const page = 1;
`,
  });
  const result = repairProjectImports(project.root);
  assert.equal(result.repairs.length, 4);
  const source = project.read('src/page.ts');
  assert.doesNotMatch(source, /Unused|Another|Model|import type/);
  const parsed = ts.createSourceFile('page.ts', source, ts.ScriptTarget.Latest, true);
  const imports = parsed.statements.filter(ts.isImportDeclaration);
  assert.equal(imports.length, 3);
  assert(imports.every(statement => !statement.importClause && statement.moduleSpecifier.text === './effects'));
  assertCompiles(project);
});

test('preserves used JSX, default, namespace and type aliases and understands shadowed names', t => {
  const project = fixture(t, {
    ...components,
    'src/model.ts': 'export interface Model { value: number } export const unused = 1; export const shadowed = 2; export default 3;',
    'src/page.tsx': `import DefaultValue, { type Model as LocalModel, unused, shadowed } from './model';
import * as ModelNamespace from './model';
import { Badge as Label } from './components/ui/badge';
export const value: LocalModel = { value: DefaultValue + ModelNamespace.default };
export const page = <Label />;
export function local(shadowed: number) { return shadowed; }
`,
  });
  repairProjectImports(project.root);
  const source = project.read('src/page.tsx');
  assert.match(source, /import DefaultValue, \{ type Model as LocalModel \}/);
  assert.match(source, /import \* as ModelNamespace/);
  assert.match(source, /Badge as Label/);
  assert.doesNotMatch(source, /\bunused\b/);
  assert.equal(source.match(/\bshadowed\b/g).length, 2);
  assertCompiles(project);
});

test('never removes unused parameters, variables, functions or type declarations', t => {
  const file = 'src/page.ts';
  const source = `const unusedVariable = 1;
function unusedFunction() { return 2; }
interface UnusedInterface { value: number }
export function page(unusedParameter: number) { return 3; }
`;
  const project = fixture(t, { [file]: source });
  assert(project.diagnostics().some(d => d.code === 6133));
  assert.deepEqual(repairProjectImports(project.root), { repairs: [], changedFiles: [] });
  assert.equal(project.read(file), source);
  assert(project.diagnostics().some(d => d.code === 6133));
});

test('respects config exclusions and never edits maintained Supabase sources or dependencies', t => {
  const unused = `import { Value } from './value'; export const page = 1;`;
  const project = fixture(t, {
    ...components,
    'src/page.ts': 'export const app = 1;',
    'src/excluded/page.ts': unused,
    'src/excluded/value.ts': 'export const Value = 1;',
    'src/integrations/supabase/page.ts': unused,
    'src/integrations/supabase/value.ts': 'export const Value = 1;',
    'node_modules/custom-library/page.ts': unused,
  }, { exclude: ['src/excluded'] });
  assert.deepEqual(repairProjectImports(project.root), { repairs: [], changedFiles: [] });
  for (const file of ['src/excluded/page.ts', 'src/integrations/supabase/page.ts', 'node_modules/custom-library/page.ts']) {
    assert.equal(project.read(file), unused);
  }
});

test('rejects source symlink escapes and UI targets that resolve through symlinks', t => {
  const outside = fixture(t, {
    'src/components/ui/badge.tsx': components['src/components/ui/badge.tsx'],
    'src/page.tsx': `import { Badge } from '../ui/badge'; export const app = <Badge />;`,
  });
  const project = fixture(t, {
    'src/pages/A.tsx': `import { Badge } from '../ui/badge'; export const app = <Badge />;`,
    'src/components/ui/placeholder.ts': 'export {};',
  });
  fs.symlinkSync(path.join(outside.root, 'src', 'page.tsx'), path.join(project.root, 'src', 'escape.tsx'));
  fs.symlinkSync(path.join(outside.root, 'src', 'components', 'ui', 'badge.tsx'), path.join(project.root, 'src', 'components', 'ui', 'badge.tsx'));
  const outsideBefore = outside.read('src/page.tsx');
  const insideBefore = project.read('src/pages/A.tsx');
  assert.deepEqual(repairProjectImports(project.root), { repairs: [], changedFiles: [] });
  assert.equal(outside.read('src/page.tsx'), outsideBefore);
  assert.equal(project.read('src/pages/A.tsx'), insideBefore);
  assert(project.diagnostics().some(d => d.code === 2307));
});

test('the runner build command repairs imports before compilation and still fails on real type errors', t => {
  const project = fixture(t, {
    ...components,
    'package.json': JSON.stringify({ type: 'module', scripts: {
      build: 'node ./node_modules/typescript/bin/tsc --project tsconfig.app.json --pretty false',
    } }),
    'src/icons.ts': 'export const Sparkles = 1; export const CheckCircle2 = 2;',
    'src/pages/SetDetailPage.tsx': `import { Badge } from '../ui/badge';
import { Progress } from '../ui/progress';
import { Sparkles, CheckCircle2 } from '../icons';
export const page = <><Badge /><Progress /></>;
`,
  });
  const configBefore = project.read('tsconfig.app.json');
  const build = () => spawnSync(process.execPath, [path.join(__dirname, 'verify-project-build.js')], {
    cwd: project.root, encoding: 'utf8', timeout: 30000,
  });
  const repaired = build();
  assert.equal(repaired.status, 0, repaired.stdout + repaired.stderr);
  assert.match(repaired.stdout, /Corrected UI import/);
  assert.match(repaired.stdout, /Removed unused import Sparkles, CheckCircle2/);
  assert.equal(project.read('tsconfig.app.json'), configBefore);
  fs.writeFileSync(path.join(project.root, 'src', 'broken.ts'), 'export const broken: number = "wrong type";');
  const failed = build();
  assert.notEqual(failed.status, 0);
  assert.match(failed.stdout + failed.stderr, /TS2322/);
  assert.equal(project.read('tsconfig.app.json'), configBefore);
});

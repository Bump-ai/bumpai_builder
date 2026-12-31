'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const UNUSED_IMPORT_CODES = new Set([6133, 6192, 6196]);

function within(directory, file) {
  const relative = path.relative(directory, file);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Repair only mechanically verifiable import mistakes; the normal strict build must still run. */
function repairProjectImports(projectRoot) {
  const root = fs.realpathSync(projectRoot);
  const src = path.join(root, 'src');
  const protectedDirectory = path.join(src, 'integrations', 'supabase');
  const ts = createRequire(path.join(root, 'package.json'))('typescript');
  const configPath = ['tsconfig.app.json', 'tsconfig.json']
    .map(name => path.join(root, name)).find(file => fs.existsSync(file));
  if (!configPath) throw new Error('Import preflight requires a project TypeScript configuration.');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root, undefined, configPath);
  if (parsed.errors.length) {
    throw new Error(parsed.errors.map(error => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('\n'));
  }

  const result = { repairs: [], changedFiles: [] };
  const changedFiles = new Set();
  const relativePath = file => path.relative(root, file).split(path.sep).join('/');
  const safeFile = file => {
    const absolute = path.resolve(file);
    if (!within(src, absolute) || within(protectedDirectory.toLowerCase(), absolute.toLowerCase())) return false;
    if (!/\.[cm]?[jt]sx?$/.test(absolute) || /\.d\.[cm]?ts$/.test(absolute)) return false;
    try {
      const stat = fs.lstatSync(absolute);
      return stat.isFile() && stat.nlink === 1 && fs.realpathSync(absolute) === absolute;
    } catch {
      return false;
    }
  };
  const createProgram = () => ts.createProgram({
    rootNames: parsed.fileNames,
    options: parsed.options,
    projectReferences: parsed.projectReferences,
  });
  const resolve = (specifier, containingFile) =>
    ts.resolveModuleName(specifier, containingFile, parsed.options, ts.sys).resolvedModule;

  function save(sourceFile, edits, repairs) {
    if (!edits.length || !safeFile(sourceFile.fileName)) return;
    // Recheck the inode and content before writing: never follow a generated symlink or overwrite concurrent edits.
    const before = fs.lstatSync(sourceFile.fileName);
    const fd = fs.openSync(sourceFile.fileName, fs.constants.O_RDWR | fs.constants.O_NOFOLLOW);
    try {
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.nlink !== 1 || before.ino !== opened.ino || before.dev !== opened.dev ||
          !safeFile(sourceFile.fileName) || fs.readFileSync(fd, 'utf8') !== sourceFile.text) {
        throw new Error(`Source changed during import preflight: ${relativePath(sourceFile.fileName)}`);
      }
      let text = sourceFile.text;
      for (const edit of edits.sort((a, b) => b.start - a.start)) {
        text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
      }
      const bytes = Buffer.from(text);
      let offset = 0;
      while (offset < bytes.length) offset += fs.writeSync(fd, bytes, offset, bytes.length - offset, offset);
      fs.ftruncateSync(fd, bytes.length);
      const file = relativePath(sourceFile.fileName);
      changedFiles.add(file);
      result.repairs.push(...repairs.map(message => ({ path: file, message })));
    } finally {
      fs.closeSync(fd);
    }
  }

  let program = createProgram();
  for (const source of program.getSourceFiles()) {
    if (!safeFile(source.fileName)) continue;
    const edits = [];
    const repairs = [];
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const original = statement.moduleSpecifier.text;
      if (!/^(?:\.{1,2}\/|@\/)/.test(original) || resolve(original, source.fileName)) continue;
      const match = original.match(/(?:^|\/)ui\/([\w-]+(?:\.[cm]?[jt]sx?)?)$/);
      if (!match) continue;
      const canonicalPath = path.join(src, 'components', 'ui', match[1]);
      let relative = path.relative(path.dirname(source.fileName), canonicalPath).split(path.sep).join('/');
      if (!relative.startsWith('.')) relative = `./${relative}`;
      const target = resolve(relative, source.fileName);
      if (!target || !within(path.join(src, 'components', 'ui'), path.resolve(target.resolvedFileName)) ||
          !safeFile(target.resolvedFileName)) continue;
      const candidates = original.startsWith('@/') ? [`@/components/ui/${match[1]}`, relative] : [relative];
      const replacement = candidates.find(candidate => {
        const resolved = resolve(candidate, source.fileName);
        return resolved && path.resolve(resolved.resolvedFileName) === path.resolve(target.resolvedFileName);
      });
      if (!replacement || replacement === original) continue;
      // Change only the string contents, preserving the quote style and the rest of the import.
      edits.push({ start: statement.moduleSpecifier.getStart(source) + 1, end: statement.moduleSpecifier.end - 1, text: replacement });
      repairs.push(`Corrected UI import ${original} → ${replacement}`);
    }
    save(source, edits, repairs);
  }

  // Recreate the program after path repairs so diagnostics and binding positions use the new source.
  program = createProgram();
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  for (const source of program.getSourceFiles()) {
    if (!safeFile(source.fileName) || source.parseDiagnostics.length) continue;
    const diagnostics = program.getSemanticDiagnostics(source);
    const edits = [];
    const repairs = [];
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
      const start = statement.getStart(source);
      const relevant = diagnostics.filter(d => d.start !== undefined && d.start < statement.end && d.start + (d.length || 0) > start);
      // Do not erase unresolved modules, invalid exports, or other genuine errors along with unused imports.
      if (relevant.some(d => !UNUSED_IMPORT_CODES.has(d.code))) continue;
      const unused = name => relevant.some(d => UNUSED_IMPORT_CODES.has(d.code) &&
        d.start <= name.getStart(source) && d.start + (d.length || 0) >= name.end);
      const clause = statement.importClause;
      const removed = [];
      let defaultName = clause.name;
      if (defaultName && unused(defaultName)) {
        removed.push(defaultName.text);
        defaultName = undefined;
      }
      let bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings) && unused(bindings.name)) {
        removed.push(bindings.name.text);
        bindings = undefined;
      } else if (bindings && ts.isNamedImports(bindings)) {
        const kept = bindings.elements.filter(element => {
          if (!unused(element.name)) return true;
          removed.push(element.name.text);
          return false;
        });
        bindings = kept.length ? ts.factory.updateNamedImports(bindings, kept) : undefined;
      }
      if (!removed.length) continue;
      let text = '';
      if (defaultName || bindings || !clause.isTypeOnly) {
        const nextClause = defaultName || bindings
          ? ts.factory.updateImportClause(clause, clause.isTypeOnly, defaultName, bindings)
          : undefined;
        const updated = ts.factory.updateImportDeclaration(statement, statement.modifiers, nextClause,
          statement.moduleSpecifier, statement.attributes);
        ts.setEmitFlags(updated, ts.EmitFlags.NoLeadingComments | ts.EmitFlags.NoTrailingComments);
        text = printer.printNode(ts.EmitHint.Unspecified, updated, source);
      }
      edits.push({ start, end: statement.end, text });
      repairs.push(`Removed unused import ${removed.join(', ')}`);
    }
    save(source, edits, repairs);
  }
  result.changedFiles = [...changedFiles];
  return result;
}

module.exports = { repairProjectImports };

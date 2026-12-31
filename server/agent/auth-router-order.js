'use strict';

const path = require('node:path');
const { createRequire } = require('node:module');

const providerFile = 'src/integrations/bump-auth/AuthProvider.tsx';

function verifyAuthRouterOrder(root, files) {
    if (!files.includes(providerFile)) return;
    const ts = createRequire(path.join(root, 'package.json'))('typescript');
    // Resolve project components and re-exports, without loading library declarations
    // or running a second full typecheck alongside Vite.
    const options = { noLib: true, noResolve: true, allowJs: true, jsx: ts.JsxEmit.Preserve,
        module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
        baseUrl: root, paths: { '@/*': ['src/*'] }, types: [] };
    const sources = files.filter(file => /\.[cm]?[jt]sx?$/.test(file)).map(file => path.resolve(root, file));
    const program = ts.createProgram(sources, options);
    const checker = program.getTypeChecker();
    const provider = program.getSourceFile(path.resolve(root, providerFile));
    const moduleSymbol = checker.getSymbolAtLocation(provider);
    if (!moduleSymbol) return;
    const providerSymbol = checker.getExportsOfModule(moduleSymbol)
        .find(symbol => symbol.name === 'AuthProvider');
    if (!providerSymbol) return;
    const visited = new Set();
    function checkDescendants(node) {
        if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
            const tag = (node.openingElement || node).tagName;
            let symbol = checker.getSymbolAtLocation(tag);
            if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
            if (symbol === providerSymbol) {
                const source = node.getSourceFile();
                const { line } = source.getLineAndCharacterOfPosition(node.getStart());
                throw new Error(path.relative(root, source.fileName) + ':' + (line + 1) +
                    ': Mount the maintained AuthProvider outside HashRouter. Wrap <App /> in AuthProvider at the React root and remove the inner provider so Account settings is restored before routing starts.');
            }
            const component = symbol?.valueDeclaration;
            if (component && !visited.has(component) && (ts.isFunctionDeclaration(component) || ts.isVariableDeclaration(component))) {
                visited.add(component);
                const implementation = component.body || component.initializer;
                if (implementation) checkDescendants(implementation);
            }
        }
        ts.forEachChild(node, checkDescendants);
    }
    for (const source of program.getSourceFiles()) {
        const routers = new Set();
        for (const statement of source.statements) {
            if (!ts.isImportDeclaration(statement) || !['react-router-dom', 'react-router'].includes(statement.moduleSpecifier.text)) continue;
            const bindings = statement.importClause?.namedBindings;
            if (bindings && ts.isNamespaceImport(bindings)) routers.add(bindings.name.text + '.HashRouter');
            else for (const item of bindings?.elements || []) {
                if ((item.propertyName || item.name).text === 'HashRouter') routers.add(item.name.text);
            }
        }
        function findRouter(node) {
            if (ts.isJsxElement(node) && routers.has(node.openingElement.tagName.getText(source))) {
                for (const child of node.children) checkDescendants(child);
            } else ts.forEachChild(node, findRouter);
        }
        if (routers.size) findRouter(source);
    }
}

module.exports = { verifyAuthRouterOrder };

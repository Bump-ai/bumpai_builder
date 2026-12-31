import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDesignQuality } from '../validation/designQuality.js';

test('design review stays quiet for a restrained open composition', () => {
  const report = analyzeDesignQuality([{
    path: 'src/pages/HomePage.tsx',
    content: `
      <main className="space-y-16">
        <section className="grid gap-8 lg:grid-cols-2"><h1>Compare laptops</h1></section>
        <section className="border-t pt-8"><button className="rounded-md bg-primary px-4 py-2">Compare</button></section>
      </main>
    `,
  }]);

  assert.deepEqual(report.warnings, []);
  assert.equal(report.metrics.analyzedFiles, 1);
});

test('design review flags unusually repetitive boxed surfaces and stacked effects', () => {
  const repetitiveBoxes = Array.from(
    { length: 130 },
    (_, index) => `<div className="border rounded-xl shadow-lg">Surface ${index}</div>`,
  ).join('\n');

  const report = analyzeDesignQuality([{
    path: 'src/pages/CatalogPage.tsx',
    content: `<main>${repetitiveBoxes}</main>`,
  }]);

  assert.equal(report.metrics.borderUtilities, 130);
  assert.equal(report.metrics.boxedSurfaces, 130);
  assert.equal(report.metrics.stackedEffects, 130);
  assert.ok(report.warnings.length >= 3);
  assert.match(report.warnings.join('\n'), /unusually dense/i);
});

test('design review excludes reusable UI primitives from project-level density', () => {
  const primitiveBoxes = Array.from(
    { length: 130 },
    () => '<div className="border rounded-xl shadow-lg" />',
  ).join('\n');

  const report = analyzeDesignQuality([{
    path: 'src/components/ui/card.tsx',
    content: primitiveBoxes,
  }]);

  assert.equal(report.metrics.analyzedFiles, 0);
  assert.deepEqual(report.warnings, []);
});

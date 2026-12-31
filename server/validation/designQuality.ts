export interface DesignSourceFile {
  path: string;
  content: string;
}

export interface DesignQualityMetrics {
  analyzedFiles: number;
  structuralElements: number;
  borderUtilities: number;
  roundedUtilities: number;
  boxedSurfaces: number;
  stackedEffects: number;
}

export interface DesignQualityReport {
  metrics: DesignQualityMetrics;
  warnings: string[];
}

const countMatches = (value: string, pattern: RegExp): number => value.match(pattern)?.length ?? 0;

function classExpressions(content: string): string[] {
  return content.match(/className\s*=\s*(?:"[^"]*"|'[^']*'|\{`[^`]*`\})/gs) ?? [];
}

export function analyzeDesignQuality(files: DesignSourceFile[]): DesignQualityReport {
  const appFiles = files.filter(({ path }) => {
    const normalized = path.replace(/\\/g, '/').toLowerCase();
    return !normalized.includes('/components/ui/') && !normalized.endsWith('/builderpreviewbridge.tsx');
  });

  const metrics: DesignQualityMetrics = {
    analyzedFiles: appFiles.length,
    structuralElements: 0,
    borderUtilities: 0,
    roundedUtilities: 0,
    boxedSurfaces: 0,
    stackedEffects: 0,
  };

  for (const { content } of appFiles) {
    metrics.structuralElements += countMatches(content, /<(?:div|section|article|aside|header|footer|main|nav)\b/gi);

    for (const expression of classExpressions(content)) {
      const borderCount = countMatches(expression, /(?:^|[\s"'`])(?:[a-z0-9-]+:)*border(?:-[^\s"'`}]+)?/gi);
      const roundedCount = countMatches(expression, /(?:^|[\s"'`])(?:[a-z0-9-]+:)*rounded(?:-[^\s"'`}]+)?/gi);
      const shadowCount = countMatches(expression, /(?:^|[\s"'`])(?:[a-z0-9-]+:)*shadow(?:-[^\s"'`}]+)?/gi);
      const gradientOrGlassCount = countMatches(expression, /(?:^|[\s"'`])(?:[a-z0-9-]+:)*(?:glass|border-gradient|bg-gradient-to-[^\s"'`}]+)/gi);

      metrics.borderUtilities += borderCount;
      metrics.roundedUtilities += roundedCount;
      if (borderCount > 0 && roundedCount > 0) metrics.boxedSurfaces += 1;
      if (borderCount > 0 && roundedCount > 0 && (shadowCount > 0 || gradientOrGlassCount > 0)) {
        metrics.stackedEffects += 1;
      }
    }
  }

  const warnings: string[] = [];
  const borderDensity = metrics.borderUtilities / Math.max(metrics.structuralElements, 1);

  if (metrics.borderUtilities >= 120 && borderDensity >= 0.75) {
    warnings.push(
      `Border utilities are unusually dense (${metrics.borderUtilities} across ${metrics.structuralElements} structural elements). ` +
      'Use whitespace, typography, alignment, background shifts, or simple dividers for more of the hierarchy.',
    );
  }

  if (metrics.boxedSurfaces >= 45) {
    warnings.push(
      `${metrics.boxedSurfaces} component surfaces combine borders and rounded corners. ` +
      'Review repeated items and nested regions so only meaningful controls or boundaries remain boxed.',
    );
  }

  if (metrics.stackedEffects >= 24) {
    warnings.push(
      `${metrics.stackedEffects} surfaces stack borders, rounded corners, and shadow/gradient effects. ` +
      'Choose one dominant separation technique per region and simplify the rest.',
    );
  }

  return { metrics, warnings };
}

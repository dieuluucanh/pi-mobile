#!/usr/bin/env node
/**
 * Artifact/cache secret scan with explicit JavaScript context classification.
 *
 * The shared export scanner always runs over the complete text first. Its raw
 * findings are retained in the report. A finding is suppressed only when the
 * parsed JavaScript proves a narrow, non-literal code context:
 *   - a credential property initialized by an optional-schema call, a boolean
 *     prefix expression, or a one/two-character minified identifier; or
 *   - a conditional selecting between two known credential header names.
 * Every other finding, parse problem, read problem, truncation, private path,
 * export-looking file, or deployment-secret marker remains unresolved and
 * fails the scan. No matched text or credential value is printed.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { TextDecoder } from 'node:util';
import ts from 'typescript';
import {
  CREDENTIAL_HEADER_NAMES,
  isCredentialName,
  scanExportText,
} from '../packages/core/dist/index.js';

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const JS_EXTENSIONS = new Set(['.js', '.mjs', '.cjs']);
const EXPORT_FILE_PATTERN = /(?:^|\.)(?:map|zip|jsonl|sqlite|sqlite3|env|npmrc)$/i;
const AUXILIARY_PATTERNS = [
  {
    ruleId: 'artifact.private-absolute-path',
    pattern: /[A-Z]:\\Users\\|\/home\//g,
  },
  {
    ruleId: 'artifact.private-root-reference',
    pattern: /\.pi[\\/]|agent[\\/]|fixtures[\\/]security/g,
  },
  {
    ruleId: 'artifact.deployment-secret-name',
    pattern: /GITHUB_TOKEN|DEPLOYMENT_SECRET|HOSTING_CREDENTIAL/g,
  },
];

function relativeName(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}

function unresolved(file, ruleId, reason, finding) {
  return {
    file,
    ruleId,
    reason,
    ...(finding === undefined ? {} : { offset: finding.offset, length: finding.length }),
  };
}

function collectJavaScriptContext(source) {
  const properties = [];
  const conditionals = [];
  const literals = [];
  function walk(node) {
    if (ts.isPropertyAssignment(node)) {
      const property =
        ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : '';
      properties.push({
        start: node.getStart(source),
        end: node.end,
        property,
        initializer: node.initializer,
      });
    }
    if (ts.isConditionalExpression(node)) {
      conditionals.push({
        start: node.getStart(source),
        end: node.end,
        whenTrue: node.whenTrue,
        whenFalse: node.whenFalse,
      });
    }
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node) ||
      ts.isRegularExpressionLiteral(node)
    ) {
      literals.push({ start: node.getStart(source), end: node.end });
    }
    ts.forEachChild(node, walk);
  }
  walk(source);
  return { properties, conditionals, literals };
}

function overlaps(literal, finding) {
  const end = finding.offset + finding.length;
  return literal.start < end && literal.end > finding.offset;
}

function optionalSchemaCall(initializer) {
  return (
    ts.isCallExpression(initializer) &&
    ts.isPropertyAccessExpression(initializer.expression) &&
    initializer.expression.name.text === 'optional'
  );
}

function booleanPrefix(initializer) {
  return (
    ts.isPrefixUnaryExpression(initializer) &&
    initializer.operator === ts.SyntaxKind.ExclamationToken &&
    ts.isNumericLiteral(initializer.operand) &&
    (initializer.operand.text === '0' || initializer.operand.text === '1')
  );
}

function minifiedIdentifier(initializer) {
  return ts.isIdentifier(initializer) && /^[A-Za-z_$][\w$]{0,1}$/.test(initializer.text);
}

function classifyJavaScriptFinding(finding, context) {
  for (const conditional of context.conditionals) {
    const forward =
      finding.offset === conditional.whenTrue.getStart() &&
      finding.offset + finding.length === conditional.whenFalse.end;
    const reverse =
      finding.offset === conditional.whenFalse.getStart() &&
      finding.offset + finding.length === conditional.whenTrue.end;
    if (!forward && !reverse) continue;
    if (!ts.isStringLiteral(conditional.whenTrue) || !ts.isStringLiteral(conditional.whenFalse)) {
      continue;
    }
    const names = [conditional.whenTrue.text, conditional.whenFalse.text].map((value) =>
      value.toLowerCase(),
    );
    if (names.every((value) => CREDENTIAL_HEADER_NAMES.includes(value))) {
      return {
        classification: 'benign-header-name-selection',
        reason: 'conditional-selects-header-names-not-credentials',
      };
    }
  }
  if (context.literals.some((literal) => overlaps(literal, finding))) {
    return { classification: 'unresolved', reason: 'literal-or-regex-context' };
  }
  const property = context.properties.find(
    (entry) =>
      entry.start === finding.offset &&
      isCredentialName(entry.property) &&
      (optionalSchemaCall(entry.initializer) ||
        booleanPrefix(entry.initializer) ||
        minifiedIdentifier(entry.initializer)),
  );
  if (property !== undefined) {
    return {
      classification: 'benign-javascript-code-reference',
      reason: 'non-literal-property-initializer',
    };
  }
  return { classification: 'unresolved', reason: 'unclassified-shared-scanner-finding' };
}

function auxiliaryFindings(file, text) {
  const findings = [];
  for (const { ruleId, pattern } of AUXILIARY_PATTERNS) {
    pattern.lastIndex = 0;
    let match = pattern.exec(text);
    while (match !== null) {
      findings.push(
        unresolved(file, ruleId, 'auxiliary-pattern', {
          offset: match.index,
          length: match[0].length,
        }),
      );
      if (match[0].length === 0) pattern.lastIndex += 1;
      match = pattern.exec(text);
    }
  }
  if (EXPORT_FILE_PATTERN.test(file)) {
    findings.push(unresolved(file, 'artifact.export-or-private-file', 'file-name'));
  }
  return findings;
}

/** Scan one complete UTF-8 text payload without exposing matched content. */
export function scanText(text, file = 'payload.txt') {
  const result = scanExportText({ completeness: 'complete', text });
  if (!result.ok) {
    return {
      file,
      rawFindings: [],
      benign: [],
      unresolved: [unresolved(file, 'scan.input', result.refusal.code)],
      truncated: false,
    };
  }
  const isJavaScript = JS_EXTENSIONS.has(path.extname(file).toLowerCase());
  let context;
  let parseFailed = false;
  if (isJavaScript) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    parseFailed = (source.parseDiagnostics?.length ?? 0) > 0;
    if (!parseFailed) context = collectJavaScriptContext(source);
  }
  const rawFindings = result.findings.map((finding) => {
    if (!isJavaScript || parseFailed) {
      return {
        ...finding,
        file,
        classification: 'unresolved',
        reason: parseFailed ? 'javascript-parse-failed' : 'non-javascript-context',
      };
    }
    return { ...finding, file, ...classifyJavaScriptFinding(finding, context) };
  });
  const benign = rawFindings.filter((finding) => finding.classification !== 'unresolved');
  const unresolvedFindings = rawFindings
    .filter((finding) => finding.classification === 'unresolved')
    .map((finding) => unresolved(file, finding.ruleId, finding.reason, finding));
  if (parseFailed) {
    unresolvedFindings.push(unresolved(file, 'scan.input', 'javascript-parse-failed'));
  }
  if (result.truncated) {
    unresolvedFindings.push(unresolved(file, 'scan.input', 'truncated-finding-set'));
  }
  return {
    file,
    rawFindings,
    benign,
    unresolved: [...unresolvedFindings, ...auxiliaryFindings(file, text)],
    truncated: result.truncated,
  };
}

function combineReports(reports) {
  const files = reports.flatMap((report) => report.files);
  const errors = reports.flatMap((report) => report.errors);
  const unresolved = reports.flatMap((report) => report.unresolved);
  const rawFindingCount = files.reduce((count, file) => count + file.rawFindings.length, 0);
  const benignCount = files.reduce((count, file) => count + file.benign.length, 0);
  return {
    files,
    errors,
    rawFindingCount,
    benignCount,
    unresolved,
    clean: errors.length === 0 && unresolved.length === 0,
  };
}

/** Recursively scan a disposable artifact or cache directory, failing closed. */
export function scanDirectory(root) {
  const absoluteRoot = path.resolve(root);
  const files = [];
  const errors = [];
  let totalBytes = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  function walk(directory) {
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      errors.push({
        file: relativeName(absoluteRoot, directory),
        ruleId: 'artifact.read',
        reason: 'directory-unreadable',
      });
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const name = relativeName(absoluteRoot, absolute);
      let stat;
      try {
        stat = fs.lstatSync(absolute);
      } catch {
        errors.push({ file: name, ruleId: 'artifact.read', reason: 'stat-failed' });
        continue;
      }
      if (stat.isSymbolicLink()) {
        errors.push({ file: name, ruleId: 'artifact.read', reason: 'symbolic-link-refused' });
        continue;
      }
      if (stat.isDirectory()) {
        walk(absolute);
        continue;
      }
      if (!stat.isFile()) {
        errors.push({ file: name, ruleId: 'artifact.read', reason: 'non-regular-file-refused' });
        continue;
      }
      if (stat.size > MAX_FILE_BYTES || totalBytes + stat.size > MAX_TOTAL_BYTES) {
        errors.push({ file: name, ruleId: 'artifact.budget', reason: 'byte-budget-exceeded' });
        continue;
      }
      totalBytes += stat.size;
      let text;
      try {
        text = decoder.decode(fs.readFileSync(absolute));
      } catch {
        errors.push({ file: name, ruleId: 'artifact.encoding', reason: 'strict-utf8-refused' });
        continue;
      }
      files.push(scanText(text, name));
    }
  }
  walk(absoluteRoot);
  return combineReports([{ files, errors, unresolved: files.flatMap((file) => file.unresolved) }]);
}

function parseArguments(argv) {
  const roots = [];
  let dist;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--dist' || argument === '--cache') {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`${argument} requires a directory`);
      if (argument === '--dist') dist = value;
      else roots.push(value);
      index += 1;
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  if (dist !== undefined) roots.unshift(dist);
  if (roots.length === 0) roots.push('apps/web/dist');
  return roots;
}

function main() {
  const reports = parseArguments(process.argv.slice(2)).map((root) => scanDirectory(root));
  const report = combineReports(reports);
  console.log(JSON.stringify(report, null, 2));
  if (!report.clean) process.exitCode = 1;
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}

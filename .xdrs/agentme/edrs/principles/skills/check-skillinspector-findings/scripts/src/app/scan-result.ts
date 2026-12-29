// Reads the JSON of `skillspector scan --format json` and fails when its shape or version differs
// from what this skill was written for, so a tool upgrade never produces a silently wrong report.
import { SKILLSPECTOR_VERSION } from '../shared/constants';

export type IssueSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';

export type ScanIssue = {
  readonly id: string;
  readonly category: string;
  readonly pattern: string;
  readonly severity: IssueSeverity;
  readonly file: string;
  readonly line: number | null;
  readonly explanation: string;
  readonly remediation: string;
  // Raw scanner hints: the text that matched, how sure the scanner is, where it looked and the code around it.
  readonly matched: string;
  readonly confidence: number | null;
  readonly surface: string;
  readonly snippet: string;
  // Only on suppressed issues: the reason recorded in the baseline.
  readonly suppressionReason: string;
};

export type ScanResult = {
  readonly score: number;
  readonly verdict: string;
  readonly recommendation: string;
  readonly coveragePercent: number;
  readonly complete: boolean;
  readonly issues: readonly ScanIssue[];
  readonly suppressed: readonly ScanIssue[];
};

export class ContractError extends Error {
  name = 'ContractError';
}

const SEVERITIES: ReadonlySet<string> = new Set(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']);

const record = (value: unknown, where: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ContractError(`unexpected SkillSpector output: ${where} is missing`);
  }
  return value as Record<string, unknown>;
};

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

const parseIssue = (value: unknown, index: number): ScanIssue => {
  const issue = record(value, `issues[${index}]`);
  const location = issue['location'] === undefined ? {} : record(issue['location'], 'location');
  const severity = text(issue['severity']).toUpperCase();
  if (!SEVERITIES.has(severity) || text(issue['id']) === '') {
    throw new ContractError(
      `unexpected SkillSpector output: issues[${index}] has no id or severity`,
    );
  }
  const line = location['start_line'];
  return {
    id: text(issue['id']),
    category: text(issue['category']),
    pattern: text(issue['pattern']),
    severity: severity as IssueSeverity,
    file: text(location['file']),
    line: typeof line === 'number' ? line : null,
    explanation: text(issue['explanation']),
    remediation: text(issue['remediation']),
    matched: text(issue['finding']),
    confidence: typeof issue['confidence'] === 'number' ? issue['confidence'] : null,
    surface: text(issue['surface']),
    snippet: text(issue['code_snippet']),
    suppressionReason: text(issue['suppression_reason']),
  };
};

const issueList = (value: unknown, where: string): ScanIssue[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value))
    throw new ContractError(`unexpected SkillSpector output: ${where} is not a list`);
  return value.map((item, index) => parseIssue(item, index));
};

export const parseScan = (content: string): ScanResult => {
  const parsed = ((): unknown => {
    try {
      return JSON.parse(content);
    } catch {
      throw new ContractError('unexpected SkillSpector output: not valid JSON');
    }
  })();
  const report = record(parsed, 'the report');
  const metadata = record(report['metadata'], 'metadata');
  const version = text(metadata['skillspector_version']);
  if (version !== SKILLSPECTOR_VERSION) {
    throw new ContractError(
      `SkillSpector ${version === '' ? 'of unknown version' : version} answered, this skill reads ${SKILLSPECTOR_VERSION}`,
    );
  }
  if (metadata['llm_requested'] !== false) {
    throw new ContractError('the scan reported an LLM request; this skill runs static scans only');
  }
  if (report['execution_successful'] !== true) {
    throw new ContractError('the scan did not complete (execution_successful is not true)');
  }
  const risk = record(report['risk_assessment'], 'risk_assessment');
  const completeness = record(report['analysis_completeness'], 'analysis_completeness');
  const { score } = risk;
  const { coverage_percent: coverage } = completeness;
  if (typeof score !== 'number' || typeof coverage !== 'number') {
    throw new ContractError('unexpected SkillSpector output: score or coverage_percent is missing');
  }
  return {
    score,
    verdict: text(risk['severity']),
    recommendation: text(risk['recommendation']),
    coveragePercent: coverage,
    complete: completeness['is_complete'] === true,
    issues: issueList(report['issues'], 'issues'),
    suppressed: issueList(report['suppressed'], 'suppressed'),
  };
};

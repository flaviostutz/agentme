// The opt-in gates of the run: each returns the reasons that make the exit code non-zero.
import { countBySeverity } from './findings';
import type { SkillOutcome } from './scan-skill';

export type Gates = {
  readonly failOnFindings: boolean;
  readonly failOnIncomplete: boolean;
  readonly minCoverage?: number;
};

export const gateReasons = (outcomes: readonly SkillOutcome[], gates: Gates): string[] => [
  ...outcomes
    .filter((outcome) => outcome.failure !== undefined)
    .map((outcome) => `${outcome.name}: scan failed`),
  ...outcomes.flatMap((outcome) => {
    const { scan } = outcome;
    if (scan === undefined) return [];
    const counts = countBySeverity(scan.issues);
    return [
      ...(gates.failOnFindings && counts.critical + counts.high > 0
        ? [`${outcome.name}: ${counts.critical} critical and ${counts.high} high findings`]
        : []),
      ...(gates.failOnIncomplete && !scan.complete
        ? [`${outcome.name}: coverage ${scan.coveragePercent}% is incomplete`]
        : []),
      ...(gates.minCoverage !== undefined && scan.coveragePercent < gates.minCoverage
        ? [`${outcome.name}: coverage ${scan.coveragePercent}% is below ${gates.minCoverage}%`]
        : []),
    ];
  }),
];

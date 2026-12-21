# Examples

Worked examples of the files and tables of an `analyse-cvs` run, all with made-up data. The layouts they follow are in [report-template.md](report-template.md), and the interview chart is in [interview-chart.md](interview-chart.md).

## Source folder and run folder after Phase 11

Ana and Joost are invited, Roger is not.

```text
.tmp/ba-ai-2026/                          (source, never changed)
  Roger Mathias - CV 2026 (1)/
    CV_final_v3.pdf
    letter.docx      (no name inside)
  batch-march/
    ana_silva.pdf
    joost-cv.pdf
  Joost de Vries cover letter.txt

.tmp/analyse-cvs/ba-ai-2026/              (run folder)
  report.md
  ana-silva/                              (invited)
    ana_silva.pdf
    interview-chart.md
  joost-de-vries/                         (invited)
    joost-cv.pdf
    Joost de Vries cover letter.txt
    interview-chart.md
  .work/
    sources/    roger-mathias/ ana-silva/ joost-de-vries/   (copies of every original)
    md/         ana-silva-cv.md joost-de-vries-cv.md ...    (redacted markdown)
```

`letter.docx` inherits Roger Mathias from his folder, the loose cover letter joins Joost, and `batch-march/` is a container whose documents are grouped by the name inside. Roger is not invited, so he has no folder next to the report.

## Candidates table after Phase 10

Weights: AI requirements craft 40, Stakeholder management 35, Domain and risk savvy 25.

| Name | Overall | Base | Credibility | Rationale | AI requirements craft | Stakeholder management | Domain and risk savvy | Scenario notes | Notes |
|---|---|---|---|---|---|---|---|---|---|
| Ana Silva | 8.2 | 7.6 | 8.2 | Strong AI specs plus banking; conflict handling thin; dated, consistent claims | 8.5 | 6.5 | 8.0 | S1 =: specced LLM triage flow at bank (cv p2)<br>S2 -0.5 Stakeholder management: escalated conflicts, no resolution shown (cv p1)<br>S3 = no comparable evidence | + 3y AI BA at bank (cv p1)<br>+ wrote LLM eval criteria (cv p2)<br>- no BPMN mentioned |
| Tom Berg | 5.1 | 5.0 | 6.0 | Solid delivery basics; AI exposure light; one unusual revenue metric to verify | 5.0 | 5.5 | 4.5 | S1 =: shipped 2 releases per quarter (cv p1)<br>S2 = no comparable evidence<br>S3 = no comparable evidence | + ran weekly backlog refinement (cv p1)<br>? claims revenue grew 900% in 3 months; no baseline (cv p2) |
| Lisa Kok | 5.0 | 5.0 | 5.5 | Solid BA basics in insurance; no AI work shown; vague but consistent claims | 4.5 | 5.5 | 5.0 | S1 = no comparable evidence<br>S2 +0.5 Stakeholder management: mediated sales vs compliance dispute (cover-letter)<br>S3 = no comparable evidence | + 4y BA in insurance (cv p1)<br>- no AI project described |
| Carla Reis | 4.7 | 5.2 | 3.2 | Decent AI work as written; the GPT-4 claim is key because it backs the main AI criterion | 6.0 | 4.5 | 4.5 | S1 = no comparable evidence: GPT-4 claim flagged !<br>S2 =: handled vendor pushback (cv p2)<br>S3 = no comparable evidence | ! claims 5 years of GPT-4 in 2026; released March 2023 (cv p1)<br>+ built chatbot FAQ flows (cv p2) |

Ana's S2 adjustment lowers Stakeholder management from 7.0 to 6.5 and Base from 7.8 to 7.6 (7.8 - 0.5 × 35 / 100 = 7.625). Her Overall is 7.6 + (8.2 - 5.5) / 4.5 = 8.2. Tom's raw Overall is 5.11, so he is invited; Lisa's is exactly 5.0, so she is not.

## Dry-run Scenarios for a bank AI BA

```markdown
## Dry-run Scenarios
### S1: Specify an LLM complaint-triage flow (typical delivery)
- Context: The bank wants an LLM to route customer complaints to the right team.
- Challenge: Write requirements and acceptance criteria, including misrouting risks.
- What good looks like: clear intents, an evaluation set, a human fallback, measurable acceptance criteria.
- Aspects: AI requirements craft, Domain and risk savvy
### S2: Compliance blocks the launch (conflict or pressure)
- Context: Two weeks before launch, compliance objects to automated complaint handling.
- Challenge: Keep the product owner and compliance aligned without silently missing the deadline.
- What good looks like: documented trade-offs, an agreed scope cut or control, a clear escalation path.
- Aspects: Stakeholder management, Domain and risk savvy
### S3: Triage accuracy drops in production (failure or ambiguity)
- Context: After launch, misrouted complaints rise and the cause is unclear.
- Challenge: Find what changed and decide what to do while complaints keep arriving.
- What good looks like: evidence-based analysis, a quick mitigation such as a human fallback, updated requirements.
- Aspects: AI requirements craft, Stakeholder management
```

## Interview list

```markdown
## Interview list (Overall > 5.0)
Invited: 2 of 4

### 1. Ana Silva (Overall 8.2, Credibility 8.2)
- Chart: [ana-silva/interview-chart.md](ana-silva/interview-chart.md)

### 2. Tom Berg (Overall 5.1, Credibility 6.0)
- Chart: [tom-berg/interview-chart.md](tom-berg/interview-chart.md)

This list is a recommendation; a human decides who to interview.
```

With nobody above 5.0, the section reads: `Invited: 0 of 4. No candidate scored above 5.0; consider reviewing the criteria or the candidate pool.`

## Redacted converted file

```markdown
# Joost de Vries
[REDACTED] | Amsterdam | EU work permit | Dutch C2, English C1
Born: [REDACTED] · Marital status: [REDACTED]
## Experience
2019-2026 Business Analyst, ExampleBank ...
```

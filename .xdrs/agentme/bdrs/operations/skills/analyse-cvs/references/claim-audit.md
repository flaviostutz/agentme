# Claim audit

Rules for Phase 6 of [SKILL.md](../SKILL.md). Look for claims that are false or strange, not for missing detail: many CVs do not tell the full story.

1. Read all of the candidate's files in `<run>/.work/md/` and list the key claims: titles, dates, employers, achievements, metrics, skills, certificates, and education.
2. Check the claims for:
   - contradictions between documents, including two CV versions;
   - overlapping roles: `!` only when both are stated as full-time, otherwise `?`;
   - technology used before it existed: `!` only when the release date is widely known and clearly exceeded (for example "5 years of GPT-4 experience" in 2026; GPT-4 was released in March 2023), otherwise `?`;
   - titles inflated for the described scope or company size;
   - implausible metrics (for example "grew revenue 900% in 3 months");
   - listed skills never used in any described role;
   - certificates contradicted by the certificate documents;
   - identical, copy-pasted role descriptions.
3. Never count or mention employment gaps, missing detail, modest or non-native writing, protected attributes, or the number of documents sent.
4. Write a Notes item per finding: `!` for a claim that is contradicted or impossible, `?` for one that is strange but plausible. Each is <16 words, has a source reference, and uses neutral factual wording ("claims X; conflicts with Y"), never words such as "lie", "fake", or "dishonest". A date that differs by one digit or one year between documents is `?`.
5. Score Credibility against its anchors. A score of 1.0-3.9 needs 2 or more independent `!` claim findings, or one `!` on a key role claim; otherwise an isolated `!` keeps Credibility at 4.0 or above. Other flags (`! 2 CV versions`, `! embedded instructions to AI detected`, `! revised`) are not claim findings.

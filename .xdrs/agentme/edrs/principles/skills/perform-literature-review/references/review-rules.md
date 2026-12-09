# review.md writing rules

Rules for the `review.md` that each review node writes in `.tmp/perform-literature-review/<root-slug>/<node-slug>/`. It follows the IMRAD structure and section goals of the `write-research` skill (`_core-adr-policy-006`), so a finished review can be handed to `write-research` unchanged.

Rules:

- Edit the file in place, and never leave superseded text beside its replacement. Questions, answers and gate text never enter the file.
- Write sections in this order: Introduction and Methods (Phase 1), Results (Phases 2-4), Discussion, Conclusion, then Abstract last.
- In prose, cite with APA 7 author-year taken from the script output, for example "Silva et al. (2021)" or "(Silva et al., 2021)", followed by the S-id, as in "Silva et al. (2021) [S3]". Tables use S-ids.
- Caps exclude tables and the reference list: quick <2500, standard <4000, deep <5000 words. The IMRAD ratio is Introduction : Methods : Results : Discussion of about 3 : 5 : 6 : 4, as in the write-research skill, and every section stays under its hard cap from `_core-adr-policy-006`. All three are checked on prose without tables by `review-ratio-check`; print the per-section budgets first with `review-ratio-check --preset <preset> --budgets`.
- Budgets (prose words): quick 150 / 350 / 583 / 700 / 466 / 250, standard 180 / 578 / 963 / 1156 / 771 / 350, deep 180 / 665 / 1140 / 1480 / 950 / 380 for Abstract / Introduction / Methods / Results / Discussion / Conclusion.
- Write in the language of the request.
- Tables are pasted verbatim from script output. Never edit a number.

The skeleton to copy into each node's `review.md` is [`.assets/review-template.md`](../.assets/review-template.md). Copy it at Phase 1, then fill sections in the order above.

Example Abstract line for the edge case of a grey-dominant review:

```text
... Evidence base: grey-dominant (4 scholarly, 11 grey sources); confidence is low and findings rely mostly on practitioner reports ...
```

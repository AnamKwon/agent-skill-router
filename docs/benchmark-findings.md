# Skill Router — Benchmark Findings

Evidence behind the "When this helps" guidance in the README. Measured with the
Claude Code CLI (subscription auth, no API key) over isolated per-run
workspaces: a `router_off` arm (every leaf skill exposed flat) and a `router_on`
arm (category routers exposed, leaves read on demand). The harness that
produces these numbers is kept local under `bench/` and is reproducible.

## 1. The router's saving scales with library size

Claude Code already lazy-loads skill **bodies** and keeps only a compact
name + short-description list resident. Each listed skill costs ~10 tokens, so
a flat library's resident context grows ~linearly, while the router's resident
context is constant (only the ~10 category descriptions stay resident; route
tables load on invocation).

Measured first-turn resident context (system + tools + background + skills):

| disk skills | listed | resident tokens | router saving / turn |
| --- | --- | --- | --- |
| 10  | 24  | 13,001 | — |
| 50  | 64  | 13,464 | — |
| 100 | 114 | 13,632 | — |
| 173 | 187 | 14,367 | ~1.2k  (8%) |
| 346 | 360 | 16,662 | ~3.5k  (21%) |
| 692 | 706 | 21,246 | ~8.0k  (38%) |
| router (10 categories) | 24 | 13,211 | constant baseline |

Resident floor ≈ 13k tokens; no truncation of the skill list was observed up to
706 skills.

## 2. At ~173 skills the router is roughly token-neutral per task

On sonnet, 30 labeled tasks, one run each:

- **Resident / turn:** router 14,978 vs flat 16,181 (~8% lower — the recurring win).
- **Total / task:** router ~66k vs flat ~35k. Routing adds a turn (invoke
  router → read leaf → act) that re-reads the cached prefix, so on a single-shot
  task the routing cost exceeds the 8% saving.
- **Leaf-selection accuracy:** flat ~83% vs router ~73% strict / ~80% when a
  routed read of a same-category near-duplicate is credited. Comparable — a
  capable model handles a 173-entry flat list without measurable confusion.

So below a few hundred short-description skills on a lazy-loading host, the
native skill system is enough; the router's benefit is curation/disambiguation,
not tokens.

## 3. Model dependence

The dominant weak-model failure was **no-route** (the model answered without
invoking any router): 8/30 on haiku vs **0/30 on sonnet**. "Router skipped" is a
model-capability ceiling, not a routing-design flaw — the router needs a model
that reliably follows the route → read protocol.

## 4. Router-content improvements kept

Validated case-by-case during the investigation; they matter more as a library
grows and near-duplicate skills multiply:

- **Route by action, not keywords** — cut "wrong-category" abstraction errors
  (e.g. impossible-UI-state mis-routed to boundary/consistency) 8→5 on haiku.
- **Mandatory leaf read** — "the router only points; the method lives in the
  leaf."
- **`cross-cutting-triage` keyword-trap guard** — stops generic "triage a
  PR/ticket/alert queue" tasks being pulled in by the word "triage"; verified
  fixing a PR-triage task that had mis-routed to `cross-cutting-triage`.

## 5. Open question

Whether the router's **selection accuracy** advantage (not just tokens) emerges
at scale — flat selection degrading among many near-duplicate descriptions while
routing holds — needs a large library of genuinely distinct, labeled skills to
test cleanly. Synthetic duplicates have identical descriptions and make labels
ambiguous, so that experiment requires a real large skill set.

Numbers are CLI-reported subscription tokens (haiku for the scaling sweep,
sonnet for the accuracy run); treat them as consistent relative measures, not
billing.

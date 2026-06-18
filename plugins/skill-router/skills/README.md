# Skill Category Routers

Install or expose these router skills when the full leaf-skill set is too large
or too ambiguous for initial discovery. Each router points to the smaller leaf
skill set that should be loaded only after the category matches.

| Category | Focus | Routes |
| --- | --- | --- |
| [Code Change Core](code-change-core/SKILL.md) | Route core code editing and clarity work | `programming-as-theory-building`, `essential-complexity`, `structured-programming`, `stepwise-refinement`, `literate-programming` |
| [Boundary and Modeling](boundary-and-modeling/SKILL.md) | Route domain, contract, and module design | `domain-driven-design`, `information-hiding`, `design-by-contract`, `conways-law`, `design-patterns` |
| [Verification and Reliability](verification-and-reliability/SKILL.md) | Route tests, specs, and safety evidence | `test-driven-development`, `cleanroom-software-engineering`, `abstract-interpretation`, `design-by-contract`, `stepwise-refinement` |
| [Workflow and Operations](workflow-and-operations/SKILL.md) | Route human, tool, and operational work | `activity-theory`, `distributed-cognition`, `cognitive-dimensions`, `situated-action`, `conways-law` |
| [Ambiguity and Learning](ambiguity-and-learning/SKILL.md) | Route incidents, surprises, and framing | `sensemaking`, `reflective-practice`, `double-loop-learning`, `wicked-problems`, `situated-action` |

## Operating Rule

Prefer one category router first. The router selects one leaf skill; the leaf
skill owns the actual workflow. This keeps discovery cheap and prevents
nearby theories from being mixed together before the task is understood.

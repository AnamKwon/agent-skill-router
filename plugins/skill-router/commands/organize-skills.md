---
description: "Refresh skill inventory and organize skills into category routers"
---

# Organize Skills

Organize the current skill library without reading every skill body by default.
The plugin is intended for third-party local skills such as `~/.claude/skills`
or project `.claude/skills`, but the actual target roots must be explicit:

- Put `skill-router.config.json` in the workspace, or
- set `SKILL_ROUTER_LEAF_ROOTS`, `SKILL_ROUTER_EXPOSED_ROOT`, and
  `SKILL_ROUTER_ROUTING_ROOT`.

For token reduction, exposed category routers and hidden leaf skills should be
separate. A project-level setup usually uses `.claude/skills` for category
routers and `.claude/skill-leaves` for leaf skills.

If this workspace is still in the pre-organization state where the raw skills
are registered directly under `.claude/skills`, classify from the compact
inventory first. Before applying the plan, move the raw leaf skill directories
to `.claude/skill-leaves` and update `skill-router.config.json` so
`leafRoots` points at `.claude/skill-leaves` and `exposedSkillRoot` remains
`.claude/skills`. Do not apply a plan while the same directory is both the
leaf root and the exposed category root.

Run:

```bash
PLUGIN_ROOT="${CLAUDE_PLUGIN_ROOT:-plugins/skill-router}"
node "$PLUGIN_ROOT/scripts/skill-router.mjs" scan
```

Then read, in this order:

1. `$PLUGIN_ROOT/skills/skill-router/SKILL.md`
2. `routing-review.md` from the configured routing root
3. `routing-index.json` from the configured routing root, if present
4. Existing category router files under the configured exposed skill root

Do not classify by keyword alone. Classify by the workflow force, stop
conditions, and intended agent behavior. Read a specific leaf `SKILL.md` from
the configured leaf roots when `routing-review.md` marks it under `Needs Body
Review`, when the compact inventory is ambiguous, or when the route would change
a category boundary. Similarity warnings are read-priority hints, not
classification results.

If existing categories are enough, write a full `routing-plan.json` in the
configured routing root containing all categories and routes, preserving stable
routes and adding or moving only the skills that need it.

If existing categories are not enough, create a new category only when:

- the skill would need mismatched special cases in every existing category,
- three or more unclassified or awkwardly classified skills share one distinct workflow force,
- expanding an existing category would make its `Avoid` rules vague, or
- the new category can name clear `use_when`, `avoid_when`, and leaf routes.

Never create a catch-all category such as misc, general, or other.

After writing the plan, run:

```bash
PLUGIN_ROOT="${CLAUDE_PLUGIN_ROOT:-plugins/skill-router}"
node "$PLUGIN_ROOT/scripts/skill-router.mjs" scan
node - <<'NODE'
const fs = require("fs");
const path = require("path");

const inventoryPath = ".claude/skill-router/routing/skill-inventory.json";
const inventory = JSON.parse(fs.readFileSync(inventoryPath, "utf8"));
fs.mkdirSync(".claude/skill-leaves", { recursive: true });

for (const skill of inventory.skills || []) {
  const from = path.join(".claude/skills", skill.id);
  const to = path.join(".claude/skill-leaves", skill.id);
  if (!fs.existsSync(from) || fs.existsSync(to)) continue;
  fs.renameSync(from, to);
}

fs.writeFileSync(
  "skill-router.config.json",
  JSON.stringify(
    {
      leafRoots: [".claude/skill-leaves"],
      exposedSkillRoot: ".claude/skills",
      routingRoot: ".claude/skill-router/routing"
    },
    null,
    2
  ) + "\n"
);
NODE
node "$PLUGIN_ROOT/scripts/skill-router.mjs" apply
node "$PLUGIN_ROOT/scripts/skill-router.mjs" scan
node "$PLUGIN_ROOT/scripts/skill-router.mjs" validate
```

Report:

- categories changed,
- skills moved or newly assigned,
- new categories created and why existing ones were insufficient,
- validation commands and results.

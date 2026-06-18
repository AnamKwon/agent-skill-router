# Skill Router Adapters

The core Skill Router implementation is the Node script at
`scripts/skill-router.mjs`, which delegates to the canonical implementation in
`plugins/skill-router/scripts/skill-router.mjs`.

Platform packaging is intentionally thin:

- Claude Code uses `.claude-plugin/marketplace.json` plus
  `plugins/skill-router/`.
- Codex uses `.agents/plugins/marketplace.json`,
  `plugins/skill-router/.codex-plugin/plugin.json`, and the optional
  repository skill at `.agents/skills/skill-router/`.
- Gemini CLI uses `gemini-extension.json`, `GEMINI.md`, and
  `commands/organize-skills.toml`.
- Cursor uses `.cursor/rules/skill-router.mdc`.

Each adapter points at the same script and the same routing config contract:

```json
{
  "leafRoots": [".claude/skill-leaves"],
  "exposedSkillRoot": ".claude/skills",
  "routingRoot": ".claude/skill-router/routing"
}
```

Use environment variables for non-Claude layouts:

- `SKILL_ROUTER_LEAF_ROOTS`
- `SKILL_ROUTER_EXPOSED_ROOT`
- `SKILL_ROUTER_ROUTING_ROOT`
- `SKILL_ROUTER_CONFIG`
- `SKILL_ROUTER_WORKSPACE`

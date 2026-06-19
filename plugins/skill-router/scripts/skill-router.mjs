#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SIMILARITY_TOP_K = 4;
const BM25_BODY_REVIEW_THRESHOLD = 5;
const TOKEN_OVERLAP_REVIEW_THRESHOLD = 4;
const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "before", "between", "by", "can",
  "for", "from", "in", "into", "is", "it", "must", "need", "needs", "of", "on",
  "or", "that", "the", "their", "this", "to", "use", "uses", "when", "where",
  "with", "without",
]);

function exists(file) {
  return fs.existsSync(file);
}

function readText(file) {
  return fs.readFileSync(file, "utf8");
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
}

function toPosix(value) {
  return value.split(path.sep).join("/");
}

function expandHome(value) {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/")) return path.join(os.homedir(), value.slice(2));
  return value;
}

function findUp(start, names) {
  let current = path.resolve(start);
  while (true) {
    for (const name of names) {
      const candidate = path.join(current, name);
      if (exists(candidate)) return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function defaultWorkspace() {
  if (process.env.SKILL_ROUTER_WORKSPACE) {
    return path.resolve(expandHome(process.env.SKILL_ROUTER_WORKSPACE));
  }
  const marker = findUp(process.cwd(), ["skill-router.config.json", ".claude", ".git"]);
  return marker ? path.dirname(marker) : process.cwd();
}

function resolvePath(value, base) {
  const expanded = expandHome(value);
  return path.resolve(path.isAbsolute(expanded) ? expanded : path.join(base, expanded));
}

function defaultLeafRoots(workspace) {
  return [
    path.join(workspace, ".claude", "skill-leaves"),
    path.join(workspace, ".claude", "skills"),
    path.join(os.homedir(), ".claude", "skill-leaves"),
    path.join(os.homedir(), ".claude", "skills"),
    path.join(PLUGIN_ROOT, "libraries", "external-skills"),
  ];
}

function loadConfig() {
  const workspace = defaultWorkspace();
  const explicitConfig = process.env.SKILL_ROUTER_CONFIG
    ? resolvePath(process.env.SKILL_ROUTER_CONFIG, workspace)
    : null;
  const foundConfig = explicitConfig ?? findUp(process.cwd(), ["skill-router.config.json"]);
  const rawConfig = foundConfig && exists(foundConfig) ? JSON.parse(readText(foundConfig)) : {};
  const configBase = foundConfig ? path.dirname(foundConfig) : workspace;

  const envLeafRoots = process.env.SKILL_ROUTER_LEAF_ROOTS
    ? process.env.SKILL_ROUTER_LEAF_ROOTS.split(path.delimiter).filter(Boolean)
    : null;
  const leafRoots = (envLeafRoots ?? rawConfig.leafRoots ?? defaultLeafRoots(workspace))
    .map((value) => resolvePath(value, configBase))
    .filter((value, index, values) => exists(value) && values.indexOf(value) === index);

  return {
    workspace,
    configPath: foundConfig,
    leafRoots,
    exposedSkillRoot: resolvePath(
      process.env.SKILL_ROUTER_EXPOSED_ROOT ?? rawConfig.exposedSkillRoot ?? "skills",
      configBase,
    ),
    routingRoot: resolvePath(
      process.env.SKILL_ROUTER_ROUTING_ROOT ?? rawConfig.routingRoot ?? path.join(PLUGIN_ROOT, "routing"),
      configBase,
    ),
  };
}

function parseFrontmatter(text) {
  if (!text.startsWith("---\n")) return {};
  const end = text.indexOf("\n---\n", 4);
  if (end === -1) return {};
  const result = {};
  for (const line of text.slice(4, end).split("\n")) {
    const index = line.indexOf(": ");
    if (index === -1) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 2).trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      try {
        value = JSON.parse(value);
      } catch {
        value = value.slice(1, -1);
      }
    }
    result[key] = value;
  }
  return result;
}

function firstParagraphAfterTitle(text) {
  const match = text.match(/^# .+$/m);
  if (!match || match.index === undefined) return "";
  const body = text.slice(match.index + match[0].length).trim();
  return body.split(/\n\s*\n/, 1)[0]?.replace(/\s+/g, " ").trim() ?? "";
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sectionBullets(text, section, limit = 4) {
  const pattern = new RegExp(`(?:^|\\n)## ${escapeRegExp(section)}\\n(?<body>[\\s\\S]*?)(?=\\n## |$)`);
  const match = text.match(pattern);
  if (!match?.groups?.body) return [];
  const bullets = [];
  let current = [];
  for (const line of match.groups.body.split("\n")) {
    const stripped = line.trim();
    if (stripped.startsWith("- ")) {
      if (current.length) {
        bullets.push(current.join(" "));
        current = [];
        if (bullets.length >= limit) break;
      }
      current.push(stripped.slice(2));
    } else if (current.length && line.startsWith(" ") && stripped) {
      current.push(stripped);
    } else if (current.length) {
      bullets.push(current.join(" "));
      current = [];
      if (bullets.length >= limit) break;
    }
  }
  if (current.length && bullets.length < limit) bullets.push(current.join(" "));
  return bullets;
}

function tokenize(text) {
  return String(text ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

function compactSimilarityText(item) {
  return [
    item.id,
    item.name,
    item.description,
    item.lead,
    ...(item.check_first ?? []),
    ...(item.stop_when ?? []),
  ].join(" ");
}

function readJsonIfExists(file, fallback) {
  return exists(file) ? JSON.parse(readText(file)) : fallback;
}

function routingIndexPath(config) {
  return path.join(config.routingRoot, "routing-index.json");
}

function inventoryPath(config) {
  return path.join(config.routingRoot, "skill-inventory.json");
}

function reviewPath(config) {
  return path.join(config.routingRoot, "routing-review.md");
}

function inboxPath(config) {
  return path.join(config.routingRoot, "routing-inbox.md");
}

function relativeToWorkspace(config, file) {
  const relative = path.relative(config.workspace, file);
  return toPosix(relative.startsWith("..") ? file : relative);
}

function currentAssignments(config) {
  const index = readJsonIfExists(routingIndexPath(config), { categories: [] });
  const assignments = new Map();
  for (const category of index.categories ?? []) {
    for (const route of category.routes ?? []) {
      if (!route.skill || !category.id) continue;
      const categories = assignments.get(route.skill) ?? [];
      categories.push(category.id);
      assignments.set(route.skill, categories);
    }
  }
  return assignments;
}

function currentCategoryIds(config) {
  const index = readJsonIfExists(routingIndexPath(config), { categories: [] });
  return new Set((index.categories ?? []).map((category) => category.id).filter(Boolean));
}

function leafSkillPaths(config) {
  const paths = new Map();
  for (const root of config.leafRoots) {
    if (!exists(root)) continue;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillMd = path.join(root, entry.name, "SKILL.md");
      if (!exists(skillMd)) continue;
      if (paths.has(entry.name)) throw new Error(`duplicate leaf skill id: ${entry.name}`);
      paths.set(entry.name, skillMd);
    }
  }
  return paths;
}

function migrateExposedIntake(config) {
  if (!exists(config.exposedSkillRoot)) return 0;
  const targetRoot = config.leafRoots[0];
  if (!targetRoot) throw new Error("cannot migrate exposed intake without a leaf root");
  if (path.resolve(targetRoot) === path.resolve(config.exposedSkillRoot)) return 0;

  const protectedIds = currentCategoryIds(config);
  protectedIds.add("skill-router");

  let moved = 0;
  for (const entry of fs.readdirSync(config.exposedSkillRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || protectedIds.has(entry.name)) continue;
    const source = path.join(config.exposedSkillRoot, entry.name);
    const sourceSkill = path.join(source, "SKILL.md");
    if (!exists(sourceSkill)) continue;

    const target = path.join(targetRoot, entry.name);
    if (exists(target)) throw new Error(`cannot migrate duplicate intake skill: ${entry.name}`);
    fs.mkdirSync(targetRoot, { recursive: true });
    fs.renameSync(source, target);
    moved += 1;
  }
  return moved;
}

function scanSkill(config, skillMd, assignments) {
  const dir = path.dirname(skillMd);
  const text = readText(skillMd);
  const meta = parseFrontmatter(text);
  return {
    id: path.basename(dir),
    root: relativeToWorkspace(config, path.dirname(dir)),
    path: relativeToWorkspace(config, skillMd),
    name: meta.name ?? path.basename(dir),
    description: meta.description ?? "",
    lead: firstParagraphAfterTitle(text),
    check_first: sectionBullets(text, "Check First"),
    stop_when: sectionBullets(text, "Stop When"),
    assigned_categories: assignments.get(path.basename(dir)) ?? [],
    body_sha256_16: crypto.createHash("sha256").update(text).digest("hex").slice(0, 16),
  };
}

function scan(config) {
  const assignments = currentAssignments(config);
  const inventory = enrichSimilarityReview([...leafSkillPaths(config).values()].sort().map((skillMd) => scanSkill(config, skillMd, assignments)));
  writeText(inventoryPath(config), `${JSON.stringify({
    leaf_roots: config.leafRoots.map((root) => relativeToWorkspace(config, root)),
    count: inventory.length,
    skills: inventory,
  }, null, 2)}\n`);
  writeReview(config, inventory);
  console.log(`scanned ${inventory.length} skills`);
}

function exactDescriptionGroups(inventory) {
  const groups = new Map();
  for (const item of inventory) {
    const key = item.description.trim().replace(/\s+/g, " ");
    if (!key) continue;
    groups.set(key, [...(groups.get(key) ?? []), item.id]);
  }
  return [...groups.values()].filter((ids) => ids.length > 1);
}

function buildBm25Index(inventory) {
  const docs = inventory.map((item) => {
    const tokens = tokenize(compactSimilarityText(item));
    const frequencies = new Map();
    for (const token of tokens) frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
    return { id: item.id, tokens, frequencies, length: tokens.length };
  });
  const docFrequency = new Map();
  for (const doc of docs) {
    for (const token of new Set(doc.tokens)) docFrequency.set(token, (docFrequency.get(token) ?? 0) + 1);
  }
  const avgLength = docs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(docs.length, 1);
  return { docs, docFrequency, avgLength };
}

function bm25Score(queryTokens, doc, index) {
  const k1 = 1.2;
  const b = 0.75;
  const uniqueQuery = new Set(queryTokens);
  let score = 0;
  for (const token of uniqueQuery) {
    const frequency = doc.frequencies.get(token) ?? 0;
    if (!frequency) continue;
    const documentFrequency = index.docFrequency.get(token) ?? 0;
    const idf = Math.log(1 + (index.docs.length - documentFrequency + 0.5) / (documentFrequency + 0.5));
    const denominator = frequency + k1 * (1 - b + b * (doc.length / Math.max(index.avgLength, 1)));
    score += idf * ((frequency * (k1 + 1)) / denominator);
  }
  return score;
}

function tokenOverlap(a, b) {
  const left = new Set(a);
  let overlap = 0;
  for (const token of new Set(b)) if (left.has(token)) overlap += 1;
  return overlap;
}

function similarSkillsFor(item, inventory, index) {
  const queryTokens = tokenize(compactSimilarityText(item));
  const docById = new Map(index.docs.map((doc) => [doc.id, doc]));
  const scores = [];
  for (const candidate of inventory) {
    if (candidate.id === item.id) continue;
    const doc = docById.get(candidate.id);
    const candidateTokens = doc?.tokens ?? [];
    const score = doc ? bm25Score(queryTokens, doc, index) : 0;
    const overlap = tokenOverlap(queryTokens, candidateTokens);
    const sameDescription = item.description.trim() && item.description.trim() === candidate.description.trim();
    if (!sameDescription && score < 1.5 && overlap < TOKEN_OVERLAP_REVIEW_THRESHOLD) continue;
    scores.push({
      id: candidate.id,
      score,
      overlap,
      reason: sameDescription ? "same description" : "similar compact metadata",
      assigned_categories: candidate.assigned_categories ?? [],
    });
  }
  return scores
    .sort((a, b) => b.score - a.score || b.overlap - a.overlap || a.id.localeCompare(b.id))
    .slice(0, SIMILARITY_TOP_K)
    .map((candidate) => ({
      ...candidate,
      score: Number(candidate.score.toFixed(2)),
    }));
}

function enrichSimilarityReview(inventory) {
  const exactGroups = exactDescriptionGroups(inventory);
  const exactById = new Map();
  for (const group of exactGroups) {
    for (const id of group) exactById.set(id, group.filter((other) => other !== id));
  }
  const index = buildBm25Index(inventory);
  return inventory.map((item) => {
    const similar = similarSkillsFor(item, inventory, index);
    const exactMatches = exactById.get(item.id) ?? [];
    const strongSimilarity = similar.some((candidate) => (
      candidate.reason === "same description" ||
      candidate.score >= BM25_BODY_REVIEW_THRESHOLD ||
      candidate.overlap >= TOKEN_OVERLAP_REVIEW_THRESHOLD
    ));
    const candidateCategories = new Set(similar.flatMap((candidate) => candidate.assigned_categories ?? []));
    const isUnassigned = (item.assigned_categories ?? []).length === 0;
    return {
      ...item,
      needs_body_review: exactMatches.length > 0 || (isUnassigned && (strongSimilarity || candidateCategories.size > 1)),
      similar_skills: similar,
    };
  });
}

function writeReview(config, inventory) {
  const lines = [
    "# Skill Routing Review",
    "",
    "Use this compact file before reading individual leaf skill bodies. Read a leaf",
    "`SKILL.md` only when its summary is ambiguous or a category boundary would change.",
    "",
    "## Unassigned Skills",
    "",
  ];
  const unassigned = inventory.filter((item) => item.assigned_categories.length === 0);
  if (unassigned.length) {
    for (const item of unassigned) lines.push(`- \`${item.id}\`: ${item.description}`);
  } else {
    lines.push("- None");
  }

  lines.push("", "## Needs Body Review", "");
  lines.push("Read these leaf bodies before final routing. Similarity only identifies candidates; the agent still decides the category.", "");
  const exactGroups = exactDescriptionGroups(inventory);
  if (exactGroups.length) {
    lines.push("### Same Description", "");
    for (const group of exactGroups) lines.push(`- ${group.map((id) => `\`${id}\``).join(", ")}: identical descriptions; compare bodies before routing.`);
    lines.push("");
  }
  const needsBody = inventory.filter((item) => item.needs_body_review);
  if (needsBody.length) {
    lines.push("### Similar Compact Metadata", "");
    for (const item of needsBody) {
      const candidates = item.similar_skills.map((candidate) => {
        const categories = candidate.assigned_categories?.length ? `; categories=${candidate.assigned_categories.join(",")}` : "";
        return `\`${candidate.id}\` (${candidate.reason}, score=${candidate.score}, overlap=${candidate.overlap}${categories})`;
      }).join("; ");
      lines.push(`- \`${item.id}\`: ${candidates || "same-description body check"}`);
    }
  } else {
    lines.push("- None");
  }
  lines.push("", "## Assigned Skills", "");
  for (const item of inventory) {
    const categories = item.assigned_categories.length
      ? item.assigned_categories.map((category) => `\`${category}\``).join(", ")
      : "`unassigned`";
    lines.push(`- \`${item.id}\` -> ${categories}: ${item.description}`);
  }
  lines.push("");
  writeText(reviewPath(config), lines.join("\n"));
}

function slugOk(value) {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

function loadPlan(planPath) {
  const plan = JSON.parse(readText(planPath));
  if (!Array.isArray(plan.categories)) throw new Error("routing plan must contain categories[]");
  if (!Array.isArray(plan.routes)) throw new Error("routing plan must contain routes[]");
  return plan;
}

function validatePlan(config, plan) {
  const categoryIds = new Set();
  const leafIds = new Set(leafSkillPaths(config).keys());
  for (const category of plan.categories) {
    if (!category || typeof category !== "object") throw new Error("each category must be an object");
    if (typeof category.id !== "string" || !slugOk(category.id)) throw new Error(`invalid category id: ${category.id}`);
    if (["misc", "other", "general"].includes(category.id)) throw new Error(`refuse catch-all category id: ${category.id}`);
    categoryIds.add(category.id);
    for (const key of ["display", "short", "description", "routing_prompt"]) {
      if (typeof category[key] !== "string" || !category[key].trim()) throw new Error(`category ${category.id} missing ${key}`);
    }
    if (!Array.isArray(category.avoid) || category.avoid.length === 0) throw new Error(`category ${category.id} must include avoid[]`);
  }
  for (const route of plan.routes) {
    if (!route || typeof route !== "object") throw new Error("each route must be an object");
    if (!categoryIds.has(route.category)) throw new Error(`route references unknown category: ${route.category}`);
    if (!leafIds.has(route.skill)) throw new Error(`route references unknown leaf skill: ${route.skill}`);
    if (typeof route.reason !== "string" || !route.reason.trim()) throw new Error(`route ${route.category}/${route.skill} missing reason`);
  }
}

function categoryRoutes(plan, categoryId) {
  return plan.routes.filter((route) => route.category === categoryId);
}

function leafLink(config, skill) {
  const skillMd = leafSkillPaths(config).get(skill);
  if (!skillMd) throw new Error(`unknown leaf skill: ${skill}`);
  return toPosix(path.relative(path.join(config.exposedSkillRoot, "_category"), skillMd));
}

function writeCategorySkill(config, category, routes) {
  const lines = [
    "---",
    `name: ${category.id}`,
    `description: ${JSON.stringify(category.description)}`,
    "---",
    "",
    `# ${category.display}`,
    "",
    `${category.description} This is a router skill: use it to select the`,
    "smallest relevant leaf skill, then read that leaf skill before doing the work.",
    "",
    "## Route First",
    "",
    category.routing_prompt,
    "",
    "1. Restate the task as the one concrete action it most needs — edit existing code, design a contract or model, gather runtime evidence, ship a risky change safely, protect data, decide a contested frame. Route by that action, not by surface keywords in the request.",
    "2. Choose the first route below whose **Use When** names that action. If two look plausible, the one matching the *action* wins over the one matching the *topic*.",
    "3. You MUST open the selected leaf `SKILL.md` with the Read tool and follow its method before you implement, review, or advise. This router only points; the method lives in the leaf — never answer from the router alone.",
    "4. Load a second leaf only when the task has two independent forces that both affect the outcome.",
    "5. If, after reading the routes, none fits, say so explicitly and continue without a leaf.",
    "",
    "## Routes",
    "",
    "| Leaf Skill | Use When |",
    "| --- | --- |",
  ];
  for (const route of routes) lines.push(`| [\`${route.skill}\`](${leafLink(config, route.skill)}) | ${route.reason} |`);
  lines.push("", "## Avoid", "");
  for (const item of category.avoid) lines.push(`- ${item}`);
  lines.push(
    "",
    "## Prompting Pattern",
    "",
    "Before loading a leaf, answer briefly:",
    "",
    "- **Category force:** What makes this task belong here?",
    "- **Chosen route:** Which leaf skill most directly matches the force?",
    "- **Why not others:** Which nearby route was rejected and why?",
    "",
    "Then load the chosen leaf skill and follow its workflow. Do not blend every",
    "nearby theory into the task; route narrowly and let evidence pull in more context only when needed.",
    "",
  );
  writeText(path.join(config.exposedSkillRoot, category.id, "SKILL.md"), lines.join("\n"));
}

function writeIndex(config, plan) {
  const categories = plan.categories.map((category) => ({
    id: category.id,
    display: category.display,
    short: category.short,
    description: category.description,
    routing_prompt: category.routing_prompt,
    routes: categoryRoutes(plan, category.id).map((route) => ({ skill: route.skill, reason: route.reason })),
    avoid: category.avoid,
  }));
  writeText(routingIndexPath(config), `${JSON.stringify({
    leaf_roots: config.leafRoots.map((root) => relativeToWorkspace(config, root)),
    exposed_skill_root: relativeToWorkspace(config, config.exposedSkillRoot),
    router_skill: relativeToWorkspace(config, path.join(config.exposedSkillRoot, "skill-router", "SKILL.md")),
    categories,
  }, null, 2)}\n`);
}

function removeStaleCategoryDirs(config, plan) {
  if (!exists(config.exposedSkillRoot)) return;
  const planned = new Set(plan.categories.map((category) => category.id));
  for (const entry of fs.readdirSync(config.exposedSkillRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "skill-router" || planned.has(entry.name)) continue;
    fs.rmSync(path.join(config.exposedSkillRoot, entry.name), { recursive: true, force: true });
  }
}

function applyPlan(config, planPath) {
  const moved = migrateExposedIntake(config);
  if (moved) console.log(`migrated ${moved} exposed intake skill(s)`);
  const plan = loadPlan(planPath);
  validatePlan(config, plan);
  removeStaleCategoryDirs(config, plan);
  for (const category of plan.categories) writeCategorySkill(config, category, categoryRoutes(plan, category.id));
  writeIndex(config, plan);
  console.log(`applied ${plan.categories.length} categories and ${plan.routes.length} routes`);
}

function validate(config) {
  const index = readJsonIfExists(routingIndexPath(config), null);
  const inventory = readJsonIfExists(inventoryPath(config), null);
  if (!index) throw new Error(`${relativeToWorkspace(config, routingIndexPath(config))} is missing`);
  if (!inventory) throw new Error(`${relativeToWorkspace(config, inventoryPath(config))} is missing`);
  const leafPaths = leafSkillPaths(config);
  const leafIds = new Set(leafPaths.keys());
  const inventoryIds = new Set((inventory.skills ?? []).map((item) => item.id));
  const missing = [...leafIds].filter((id) => !inventoryIds.has(id));
  const stale = [...inventoryIds].filter((id) => !leafIds.has(id));
  if (missing.length || stale.length) throw new Error(`inventory mismatch missing=${JSON.stringify(missing)} stale=${JSON.stringify(stale)}`);
  const expectedRoots = config.leafRoots.map((root) => relativeToWorkspace(config, root));
  if (JSON.stringify(index.leaf_roots) !== JSON.stringify(expectedRoots)) throw new Error(`routing-index leaf_roots must be ${JSON.stringify(expectedRoots)}`);
  const categories = index.categories ?? [];
  if (!Array.isArray(categories) || categories.length === 0) throw new Error("routing-index categories[] is empty");
  const assigned = new Map();
  for (const category of categories) {
    const categorySkill = path.join(config.exposedSkillRoot, category.id, "SKILL.md");
    if (!exists(categorySkill)) throw new Error(`missing exposed router: ${relativeToWorkspace(config, categorySkill)}`);
    for (const route of category.routes ?? []) {
      if (!leafIds.has(route.skill)) throw new Error(`category ${category.id} routes unknown leaf skill ${route.skill}`);
      if (typeof route.reason !== "string" || !route.reason.trim()) throw new Error(`category ${category.id}/${route.skill} missing reason`);
      assigned.set(route.skill, [...(assigned.get(route.skill) ?? []), category.id]);
    }
  }
  const unassigned = [...leafIds].filter((id) => !assigned.has(id));
  if (unassigned.length) throw new Error(`unassigned leaf skills: ${unassigned.join(", ")}`);
  console.log(`validated routing for ${leafIds.size} skills across ${categories.length} categories`);
}

function inbox(config) {
  const moved = migrateExposedIntake(config);
  if (moved) console.log(`migrated ${moved} exposed intake skill(s)`);
  scan(config);
  const inventory = readJsonIfExists(inventoryPath(config), { skills: [] });
  const unassigned = (inventory.skills ?? []).filter((item) => !item.assigned_categories?.length);
  const lines = [
    "# Skill Routing Inbox",
    "",
    "These skills need agent-side routing review. Run `/organize-skills` or use",
    "`commands/organize-skills.md` as the prompt. Do not auto-classify from this hook.",
    "",
  ];
  if (unassigned.length) {
    for (const item of unassigned) lines.push(`- \`${item.id}\`: ${item.description ?? ""}`);
  } else {
    lines.push("- None");
  }
  lines.push("");
  writeText(inboxPath(config), lines.join("\n"));
  console.log(`routing inbox updated: ${unassigned.length} unassigned skill(s)`);
}

function usage() {
  console.error("usage: node scripts/skill-router.mjs <scan|apply|validate|inbox> [routing-plan.json]");
  process.exit(2);
}

function main() {
  const [command, planPath] = process.argv.slice(2);
  if (!command) usage();
  const config = loadConfig();
  if (command === "scan") return scan(config);
  if (command === "apply") {
    return applyPlan(config, planPath ? resolvePath(planPath, process.cwd()) : path.join(config.routingRoot, "routing-plan.json"));
  }
  if (command === "validate") return validate(config);
  if (command === "inbox") return inbox(config);
  usage();
}

try {
  main();
} catch (error) {
  console.error(`error: ${error.message}`);
  process.exit(1);
}

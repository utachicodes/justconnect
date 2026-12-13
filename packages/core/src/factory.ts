/**
 * Factory commands: one-tap prompts for running the OPENSOURCE software
 * factory (loop-day, triage, research sweeps) from any paired device.
 *
 * Pure data + pure functions only: no I/O, no timers, no globals (house
 * rule for @justconnect/core). The web client expands a command + scope
 * into a prompt and sends it over the existing `message.send` command —
 * the wire protocol stays vendor-free and unchanged. The agent session on
 * the other end is expected to run inside the OPENSOURCE workspace, whose
 * AGENTS.md / FACTORY.md / loops/LOOP.md define the full protocol; these
 * prompts are the deterministic entry points into it.
 *
 * Templates mirror the workspace command files in
 * OPENSOURCE/.opencode/commands/ (the single source). These core templates
 * are the phone-expanded copy — keep them in sync manually when a workspace
 * command changes; tests guard the shape (ids, placeholders, expansion),
 * not the exact wording.
 */

export interface FactoryScope {
  /** Stable id sent to the agent; `all` means the whole workspace. */
  id: string;
  label: string;
  /** Scope phrase substituted into prompt templates. */
  phrase: string;
}

export interface FactoryCommand {
  id: string;
  label: string;
  description: string;
  /** Prompt template; `{{scope}}` is replaced by the scope phrase. */
  template: string;
}

export const ALL_SCOPE: FactoryScope = {
  id: "all",
  label: "All repos",
  phrase: "all 11 repos in this workspace",
};

export const FACTORY_SCOPES: readonly FactoryScope[] = [
  ALL_SCOPE,
  ...[
    "SenWii",
    "T3MP3ST",
    "bambara-text-normalization",
    "justconnect",
    "kakasha",
    "kakuzu",
    "kalangu",
    "moveon",
    "mudara",
    "xamsadine",
    "xamsadine-mobile",
  ].map((id): FactoryScope => ({
    id,
    label: id,
    phrase: `the ${id} repo only`,
  })),
];

export const FACTORY_COMMANDS: readonly FactoryCommand[] = [
  {
    id: "loop-day",
    label: "Loop day",
    description:
      "FACTORY DAY: rounds across every repo — parallel research → define spec → parallel builders (one beneficial PR per repo per round) → adversarial testers → merge on green CI → report, until a full round finds nothing beneficial.",
    template:
      "Run a FACTORY DAY (loop-day) for {{scope}} per .opencode/commands/loop-day.md, loops/LOOP.md, and FACTORY.md in this workspace. This replaces any smaller definition of loop-day.\n\n" +
      "A factory day is ROUNDS. Each round touches every in-scope repo, and rounds repeat until a full round produces zero beneficial changes in every repo — then stop and prove it with that round's evidence.\n\n" +
      "1. RESEARCH (parallel researcher + market-analyst + security-auditor): fresh web sweep per repo's stack/category — AI products, X/builder trends, CVEs/advisories, competitor releases, standards, user pain. Dated + sourced entries in research/; convert to scored ideas/issues.\n" +
      "2. DEFINE (orchestrator): per repo, pick the most beneficial concrete change (bug/security > failing gate > missing test/docs drift > research-derived feature > perf/scale) and write the spec from prompts/FACTORY-PROMPTS.md. No spec, no build — vague ideas become issues, not PRs.\n" +
      "3. BUILD (parallel builder agents, one repo and one branch each): at most one genuinely beneficial, documented PR per repo per round — change + tests + docs/changelog in the same PR. Push, open PR; builders run concurrently, never serially when repos are independent.\n" +
      "4. TEST (independent tester agents): adversarial pass on every PR — edge cases, failure modes, repro of the original issue, docs-vs-code. Green tests are the floor, not the goal.\n" +
      "5. MERGE (shipper): CI green on the exact head + tester pass → merge (push/merge pre-approved; repo policy wins: kalangu merge-commits + CHANGELOG, SenWii per its AGENTS.md, T3MP3ST fork-only/third-party — research + audit only, no code PRs; kakuzu never while another terminal has it dirty).\n" +
      "6. REPORT: update reports/<today>.md per round — PRs opened/merged per repo, tester catches, research→action conversions, remaining queue.\n\n" +
      "Rules: filler PRs are forbidden — docs-only PRs count only when they fix real drift; a repo with an empty queue gets discovery (tester/security/market audits) that files issues, then builds the top one the same round; never force-push, never --no-verify, never merge red CI, never fake numbers or verification (name unrelated infra failures in the report). The day ends only when a full round across all repos finds nothing beneficial left to define.",
  },
  {
    id: "triage",
    label: "Triage",
    description: "Status only: every repo's branch, dirty state, CI, open PRs/issues, ranked queue. Changes nothing.",
    template:
      "Triage {{scope}} (read-only; change nothing).\n\n" +
      "Run python3 scripts/status.py --gh, check CI on main heads, then report: " +
      "red CI or failing verify gates, dirty trees/stale branches, open issues/PRs, " +
      "and one ranked work queue (user bugs > security > red CI > research-derived > polish). " +
      "Propose issues with evidence; do not create them yet.",
  },
  {
    id: "research-sweep",
    label: "Research sweep",
    description:
      "Web sweep: AI product launches, X/builder trends, cybersecurity news, competitor moves, real user needs.",
    template:
      "Run a research sweep for {{scope}} per research/README.md and prompts/FACTORY-PROMPTS.md.\n\n" +
      "Cover: new AI agent products/launches, X/Twitter builder threads (verify every claim against a primary source), " +
      "cybersecurity news (CVEs, supply-chain), competitor releases, standards updates, and real user pain. " +
      "Append dated entries with source URLs to research/trends.md, research/security-watch.md, " +
      "research/competitors.md, and research/market.md. Convert the best findings into scored entries " +
      "in ideas/QUEUE.md — research without an action is incomplete.",
  },
  {
    id: "verify-all",
    label: "Verify all",
    description: "Run every repo's registry verify gates and report pass/fail with evidence.",
    template:
      "Verify {{scope}}: run python3 scripts/verify.py --quick (full verify if quick is green).\n\n" +
      "Report pass/fail per repo with the exact commands and failure tails. " +
      "Separate pre-existing failures from new ones (check git status and CI). " +
      "Green here is the floor, not the ceiling — name the repos that still need an adversarial tester pass.",
  },
  {
    id: "swarm-issues",
    label: "Create issues",
    description:
      "Swarm discovery: audits across repos become a ranked, evidence-backed issue list. Creating issues is pre-approved.",
    template:
      "Queue-exhausted protocol for {{scope}} (loops/LOOP.md Phase 2).\n\n" +
      "Launch in parallel: tester (adversarial audit of the least-tested repo), security-auditor (deps/code), " +
      "market-analyst (competitor gaps), researcher (trend and user-pain sweep). Merge findings into one ranked " +
      "list — issue title, repo, evidence (file:line or URL + date), effort, founder-DNA fit — then file the " +
      "issues on GitHub (creation is pre-approved) and add scored entries to ideas/QUEUE.md. " +
      "If nothing is genuinely worth doing, say so with what you checked.",
  },
  {
    id: "ship-check",
    label: "Ship check",
    description: "Pre-ship audit of a branch/PR: policy, verify, tester pass, CI, docs. Prepares the ship; merge stays gated on green.",
    template:
      "Ship-check for {{scope}} per prompts/FACTORY-PROMPTS.md #9.\n\n" +
      "Confirm: correct repo and branch policy (WORKSPACE.md), clean scoped diff, registry verify green, " +
      "tester pass recorded, changelog/docs updated, CI green on the exact head. " +
      "Prepare commit/PR text with verification evidence. Ship it (push/merge pre-approved) only if every gate passes; otherwise report exactly what blocks.",
  },
];

export function getFactoryCommand(id: string): FactoryCommand | undefined {
  return FACTORY_COMMANDS.find((command) => command.id === id);
}

export function getFactoryScope(id: string): FactoryScope | undefined {
  return FACTORY_SCOPES.find((scope) => scope.id === id);
}

/**
 * Expand a factory command into the exact prompt text to send.
 * Unknown command/scope ids fall back safely: unknown scope -> all repos,
 * unknown command -> undefined (caller must not send anything).
 */
export function buildFactoryPrompt(commandId: string, scopeId: string): string | undefined {
  const command = getFactoryCommand(commandId);
  if (!command) return undefined;
  const scope = getFactoryScope(scopeId) ?? ALL_SCOPE;
  return command.template.replaceAll("{{scope}}", scope.phrase);
}

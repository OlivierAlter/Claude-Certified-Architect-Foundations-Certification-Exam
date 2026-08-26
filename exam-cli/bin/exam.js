#!/usr/bin/env node
// Claude Certified Architect - Foundations: practice exam CLI.
//
// Usage:
//   node bin/exam.js                          interactive setup (count/domain/feedback)
//   node bin/exam.js --count 20               20 questions, all domains, feedback after each
//   node bin/exam.js --count 40 --domain 3     40 questions from Domain 3 only
//   node bin/exam.js --all --feedback end      all 77 questions, summary-only feedback
//   node bin/exam.js --seed 42                 reproducible shuffle order (for testing)
//
// Flags:
//   --count <n> | --all        how many questions to ask (default 20; --all = every
//                               question in the filtered pool)
//   --domain <1-5>              restrict to one domain (default: all domains)
//   --feedback <each|end>       "each": reveal correct/incorrect after every question
//                               "end": reveal only in the final report (default: each)
//   --seed <n>                  seed the shuffle RNG for a reproducible run
//   --help                      print this message

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, "..", "data");

const domains = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "domains.json"), "utf8"));
const questions = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "questions.json"), "utf8"));
const answers = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "answers.json"), "utf8"));

const answerById = new Map(answers.map((a) => [a.id, a]));
const questionById = new Map(questions.map((q) => [q.id, q]));
const domainById = new Map(domains.map((d) => [d.id, d]));

const PASS_MARK = 720;

// ---------------------------------------------------------------------------
// Args
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const opts = { count: null, all: false, domain: null, feedback: null, seed: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case "--help":
      case "-h":
        opts.help = true;
        break;
      case "--all":
        opts.all = true;
        break;
      case "--count":
        opts.count = Number(argv[++i]);
        break;
      case "--domain":
        opts.domain = Number(argv[++i]);
        break;
      case "--feedback":
        opts.feedback = argv[++i];
        break;
      case "--seed":
        opts.seed = Number(argv[++i]);
        break;
      default:
        if (a.startsWith("--count=")) opts.count = Number(a.split("=")[1]);
        else if (a.startsWith("--domain=")) opts.domain = Number(a.split("=")[1]);
        else if (a.startsWith("--feedback=")) opts.feedback = a.split("=")[1];
        else if (a.startsWith("--seed=")) opts.seed = Number(a.split("=")[1]);
        else {
          console.error(`Unknown argument: ${a}`);
          process.exit(1);
        }
    }
  }
  return opts;
}

function printHelp() {
  console.log(`Claude Certified Architect - Foundations: practice exam CLI

Usage:
  node bin/exam.js
  node bin/exam.js --count 20
  node bin/exam.js --count 40 --domain 3
  node bin/exam.js --all --feedback end
  node bin/exam.js --seed 42

Flags:
  --count <n> | --all     how many questions to ask (default 20)
  --domain <1-5>          restrict to one domain (default: all domains)
  --feedback <each|end>   reveal per question, or only in the final report (default: each)
  --seed <n>              seed the shuffle RNG for a reproducible run
  --help                  print this message

Domains:
${domains.map((d) => `  ${d.id}: ${d.name} (${d.weight}%)`).join("\n")}
`);
}

// ---------------------------------------------------------------------------
// Deterministic RNG (mulberry32) so --seed produces a reproducible order
// ---------------------------------------------------------------------------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(array, rng) {
  const out = array.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Line reading helper
// ---------------------------------------------------------------------------
// NOTE: readline/promises' rl.question() has a known race condition with
// piped (non-TTY) stdin: if multiple lines arrive in one buffered chunk,
// only the first question() call's one-shot 'line' listener captures a
// line; later calls can hang forever waiting for a 'line' event that
// already fired with no listener attached. Reading through the readline
// interface's async iterator avoids this entirely and works the same way
// for both piped and interactive input.
function makeAsker(rl) {
  const iterator = rl[Symbol.asyncIterator]();
  return async function ask(promptText) {
    process.stdout.write(promptText);
    const { value, done } = await iterator.next();
    return done ? null : value;
  };
}

// ---------------------------------------------------------------------------
// Interactive setup (used when flags are not supplied)
// ---------------------------------------------------------------------------
async function interactiveSetup(ask, opts) {
  if (opts.count === null && !opts.all) {
    const raw = await ask("How many questions? [10 / 20 (default) / 40 / all]: ");
    const ans = (raw ?? "").trim().toLowerCase();
    if (ans === "" || ans === "20") opts.count = 20;
    else if (ans === "all" || ans === "77") opts.all = true;
    else {
      const n = Number(ans);
      opts.count = Number.isFinite(n) && n > 0 ? n : 20;
    }
  }

  if (opts.domain === null) {
    const raw = await ask(
      "Domain focus? [all (default) / 1 (Agentic Architecture) / 2 (Tool Design & MCP) / 3 (Claude Code Config) / 4 (Prompt Engineering) / 5 (Context Mgmt)]: "
    );
    const ans = (raw ?? "").trim().toLowerCase();
    if (ans && ans !== "all") {
      const n = Number(ans);
      if ([1, 2, 3, 4, 5].includes(n)) opts.domain = n;
    }
  }

  if (opts.feedback === null) {
    const raw = await ask("Feedback mode? [each (default) / end]: ");
    const ans = (raw ?? "").trim().toLowerCase();
    opts.feedback = ans === "end" ? "end" : "each";
  }

  return opts;
}

// ---------------------------------------------------------------------------
// Exam run
// ---------------------------------------------------------------------------
function buildQueue(opts) {
  let pool = questions;
  if (opts.domain) pool = pool.filter((q) => q.domain === opts.domain);
  if (pool.length === 0) {
    throw new Error(`No questions found for domain ${opts.domain}`);
  }

  const rng = opts.seed !== null && Number.isFinite(opts.seed) ? mulberry32(opts.seed) : Math.random;
  const shuffled = shuffle(pool, rng);

  const count = opts.all ? shuffled.length : Math.min(opts.count ?? 20, shuffled.length);
  return shuffled.slice(0, count);
}

function formatQuestionBlock(q, index, total, correctSoFar, answeredSoFar) {
  const domain = domainById.get(q.domain);
  const lines = [];
  lines.push("");
  lines.push(`Question ${index} of ${total} | Score: ${correctSoFar}/${answeredSoFar} | Domain ${q.domain}: ${domain.name}`);
  lines.push("-".repeat(70));
  lines.push(q.text);
  lines.push("");
  for (const letter of ["A", "B", "C", "D"]) {
    lines.push(`  ${letter}) ${q.options[letter]}`);
  }
  return lines.join("\n");
}

async function askAnswer(ask) {
  while (true) {
    const line = await ask("\nYour answer (A/B/C/D, or 'q' to quit): ");
    if (line === null) return null; // stdin closed (EOF)
    const raw = line.trim().toUpperCase();
    if (raw === "Q" || raw === "QUIT" || raw === "EXIT") return null;
    if (["A", "B", "C", "D"].includes(raw)) return raw;
    console.log("Please enter A, B, C, D, or q to quit.");
  }
}

function scaledScore(correct, total) {
  if (total === 0) return 0;
  return Math.round(100 + (correct / total) * 900);
}

function printFinalReport(results, queue) {
  const total = results.length;
  const correct = results.filter((r) => r.isCorrect).length;
  const percent = total ? Math.round((correct / total) * 1000) / 10 : 0;
  const scaled = scaledScore(correct, total);
  const pass = scaled >= PASS_MARK;

  console.log("");
  console.log("━".repeat(37));
  console.log("   EXAM COMPLETE");
  console.log("━".repeat(37));
  console.log("");
  console.log(`Raw score:     ${correct} / ${total} (${percent}%)`);
  console.log(`Scaled score:  ${scaled} / 1000`);
  console.log(`Pass mark:     ${PASS_MARK} / 1000 (~69% correct)`);
  console.log("");
  console.log(`Result:        ${pass ? "PASS" : "FAIL"}`);
  console.log("");
  console.log("━".repeat(37));

  console.log("\nDomain breakdown:");
  for (const d of domains) {
    const inDomain = results.filter((r) => r.question.domain === d.id);
    if (inDomain.length === 0) continue;
    const domCorrect = inDomain.filter((r) => r.isCorrect).length;
    const domPct = Math.round((domCorrect / inDomain.length) * 1000) / 10;
    console.log(
      `  D${d.id} ${d.name.padEnd(38)} ${domCorrect}/${inDomain.length} (${domPct}%)`
    );
  }

  const missed = results.filter((r) => !r.isCorrect);
  if (missed.length) {
    console.log("\nQuestions you missed:");
    for (const r of missed) {
      const firstSentence = r.answer.explanation.split(/(?<=[.!?])\s/)[0];
      console.log(`  Q${r.question.id}: Correct answer was ${r.answer.correct}. ${firstSentence}`);
    }
  } else if (total > 0) {
    console.log("\nNo missed questions. Clean sweep.");
  }

  const weakest = domains
    .map((d) => {
      const inDomain = results.filter((r) => r.question.domain === d.id);
      if (inDomain.length === 0) return null;
      const domCorrect = inDomain.filter((r) => r.isCorrect).length;
      return { domain: d, pct: domCorrect / inDomain.length };
    })
    .filter(Boolean)
    .sort((a, b) => a.pct - b.pct)[0];

  if (weakest && weakest.pct < 0.6) {
    console.log(
      `\nWeakest area: D${weakest.domain.id} ${weakest.domain.name} (${Math.round(weakest.pct * 100)}%). Consider reviewing that domain's tasks.`
    );
  }
  console.log("");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = makeAsker(rl);

  try {
    if (opts.count === null && !opts.all) {
      await interactiveSetup(ask, opts);
    } else if (opts.feedback === null) {
      opts.feedback = "each";
    }

    const queue = buildQueue(opts);
    const results = [];

    console.log(
      `\nStarting exam: ${queue.length} question(s), ${opts.domain ? `Domain ${opts.domain} only` : "all domains"}, feedback "${opts.feedback}".`
    );

    for (let i = 0; i < queue.length; i++) {
      const q = queue[i];
      const correctSoFar = results.filter((r) => r.isCorrect).length;
      console.log(formatQuestionBlock(q, i + 1, queue.length, correctSoFar, results.length));

      const chosen = await askAnswer(ask);
      if (chosen === null) {
        console.log("\nExam stopped early by user.");
        break;
      }

      const answer = answerById.get(q.id);
      const isCorrect = chosen === answer.correct;
      results.push({ question: q, answer, chosen, isCorrect });

      if (opts.feedback === "each") {
        if (isCorrect) {
          console.log("\nCorrect.");
        } else {
          console.log(`\nIncorrect. Correct answer: ${answer.correct}`);
          console.log(answer.explanation);
        }
      } else {
        console.log("\nRecorded.");
      }
    }

    printFinalReport(results, queue);
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

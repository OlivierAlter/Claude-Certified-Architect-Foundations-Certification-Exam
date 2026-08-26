#!/usr/bin/env node
// Parses "Claude Certification Exam.md" into deterministic JSON data files:
//   data/domains.json   - domain metadata (id, name, weight, taskIds)
//   data/questions.json - question id, domain, task, text, options (no answers)
//   data/answers.json   - question id, correct letter, explanation
//
// Re-run this script any time the source markdown changes:
//   node scripts/parse-exam.js

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const SOURCE_MD = path.join(REPO_ROOT, "Claude Certification Exam.md");
const DATA_DIR = path.join(__dirname, "..", "data");

const md = fs.readFileSync(SOURCE_MD, "utf8");

// ---------------------------------------------------------------------------
// 1. Domain weightings table
// ---------------------------------------------------------------------------
// | 1 | Agentic Architecture & Orchestration | 27% | Q1, Q7-Q9, Q13-Q29 |
const domainTableRe = /^\|\s*(\d)\s*\|\s*([^|]+?)\s*\|\s*(\d+)%\s*\|\s*([^|]+?)\s*\|$/gm;
const domains = [];
let m;
while ((m = domainTableRe.exec(md)) !== null) {
  const [, id, topic, weight] = m;
  domains.push({
    id: Number(id),
    name: topic.trim(),
    weight: Number(weight),
    taskIds: [],
    questionIds: [],
  });
}

if (domains.length !== 5) {
  throw new Error(`Expected 5 domains in weighting table, found ${domains.length}`);
}

// ---------------------------------------------------------------------------
// 2. Domain-Task Index -> task metadata + question->task mapping
// ---------------------------------------------------------------------------
// ### Domain 1: Agentic Architecture & Orchestration (27%)
// | Task | Description | Questions |
// |------|-------------|-----------|
// | 1.1 | Agentic loops for autonomous task execution | Q13, Q14, Q15 |
const domainSectionRe = /### Domain (\d): [^\n]+\n\n\|\s*Task[^\n]*\n\|[-\s|]+\n([\s\S]+?)(?=\n\n---|\n\n##)/g;
const taskRowRe = /\|\s*([\d.]+)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/g;

const questionToTask = new Map(); // questionNum -> { domain, task, taskDescription }

let dm;
while ((dm = domainSectionRe.exec(md)) !== null) {
  const domainId = Number(dm[1]);
  const body = dm[1] !== undefined ? dm[0] : "";
  const rows = dm[2];
  let tr;
  while ((tr = taskRowRe.exec(rows)) !== null) {
    const [, taskId, description, questionsRaw] = tr;
    const domain = domains.find((d) => d.id === domainId);
    domain.taskIds.push(taskId);

    const qNums = questionsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => Number(s.replace(/^Q/, "")));

    for (const qNum of qNums) {
      questionToTask.set(qNum, { domain: domainId, task: taskId, taskDescription: description.trim() });
      domain.questionIds.push(qNum);
    }
  }
}

for (const d of domains) d.questionIds.sort((a, b) => a - b);

// ---------------------------------------------------------------------------
// 3. Individual questions: stem, options, correct answer, explanation
// ---------------------------------------------------------------------------
const questionRe =
  /\*\*Q(\d+)\.\*\*\s*([\s\S]+?)\n\nA\)\s*(.+?)\nB\)\s*(.+?)\nC\)\s*(.+?)\nD\)\s*(.+?)\n\n\*\*Correct Answer:\s*([A-D])\*\*\n([\s\S]+?)\n\n---/g;

const questions = [];
const answers = [];
const seen = new Set();

let qm;
while ((qm = questionRe.exec(md)) !== null) {
  const [, numStr, text, a, b, c, d, correct, explanation] = qm;
  const num = Number(numStr);
  if (seen.has(num)) continue; // guard against accidental double-match
  seen.add(num);

  const meta = questionToTask.get(num);
  if (!meta) {
    throw new Error(`Question ${num} has no domain/task mapping from the index`);
  }

  questions.push({
    id: num,
    domain: meta.domain,
    task: meta.task,
    text: text.trim().replace(/\s+/g, " "),
    options: {
      A: a.trim(),
      B: b.trim(),
      C: c.trim(),
      D: d.trim(),
    },
  });

  answers.push({
    id: num,
    correct,
    explanation: explanation.trim().replace(/\s+/g, " "),
  });
}

questions.sort((a, b) => a.id - b.id);
answers.sort((a, b) => a.id - b.id);

// ---------------------------------------------------------------------------
// 4. Validation
// ---------------------------------------------------------------------------
const expectedTotal = 77;
if (questions.length !== expectedTotal) {
  throw new Error(`Expected ${expectedTotal} questions, parsed ${questions.length}`);
}
if (answers.length !== expectedTotal) {
  throw new Error(`Expected ${expectedTotal} answers, parsed ${answers.length}`);
}

const domainQuestionCount = domains.reduce((sum, d) => sum + d.questionIds.length, 0);
if (domainQuestionCount !== expectedTotal) {
  throw new Error(
    `Domain index maps ${domainQuestionCount} questions, expected ${expectedTotal}`
  );
}

// Cross-check answer key table at the bottom of the file, if present, as an
// extra sanity check (not required, but cheap insurance).
const keyRe = /\|\s*(\d+)\s*\|\s*([A-D])\s*\|/g;
const keyMap = new Map();
let km;
while ((km = keyRe.exec(md)) !== null) {
  keyMap.set(Number(km[1]), km[2]);
}
let mismatches = [];
for (const a of answers) {
  const keyAnswer = keyMap.get(a.id);
  if (keyAnswer && keyAnswer !== a.correct) {
    mismatches.push(`Q${a.id}: parsed=${a.correct} key=${keyAnswer}`);
  }
}
if (mismatches.length) {
  throw new Error(`Answer key mismatches:\n${mismatches.join("\n")}`);
}

// ---------------------------------------------------------------------------
// 5. Write output
// ---------------------------------------------------------------------------
fs.mkdirSync(DATA_DIR, { recursive: true });

fs.writeFileSync(
  path.join(DATA_DIR, "domains.json"),
  JSON.stringify(
    domains.map((d) => ({
      id: d.id,
      name: d.name,
      weight: d.weight,
      taskIds: d.taskIds,
      questionIds: d.questionIds,
    })),
    null,
    2
  ) + "\n"
);

fs.writeFileSync(path.join(DATA_DIR, "questions.json"), JSON.stringify(questions, null, 2) + "\n");
fs.writeFileSync(path.join(DATA_DIR, "answers.json"), JSON.stringify(answers, null, 2) + "\n");

console.log(`Parsed ${questions.length} questions across ${domains.length} domains.`);
console.log(`Wrote: ${path.relative(REPO_ROOT, path.join(DATA_DIR, "domains.json"))}`);
console.log(`Wrote: ${path.relative(REPO_ROOT, path.join(DATA_DIR, "questions.json"))}`);
console.log(`Wrote: ${path.relative(REPO_ROOT, path.join(DATA_DIR, "answers.json"))}`);

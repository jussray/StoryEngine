// lib/bookOsPrompts.js
// StoryEngine Book OS: the seven book prompts as versioned, first-class
// backend capabilities (Ray order 2026-12-19, pulled forward 2026-12-24).
//
// Sauce Guard: prompt bodies are product internals. The public catalog
// (bookOsCatalog) exposes metadata only -- never prompt text. Rendered
// prompts stay server-side; receipts carry id + version + hash, not text.
//
// Pipeline: idea -> outline -> chapter -> authority -> title/cover ->
// editor -> KDP strategy. Each capability declares its inputs and its
// output contract; the service validates both before/after the model call.

import { createHash } from 'node:crypto';

export const BOOK_OS_VERSION = '1.0.0';

const SHARED_GUARDRAILS = [
  'Write for a real reader who pays money and gives hours. No filler, no padding, no generic AI cadence.',
  'Never invent reviews, ratings, sales figures, credentials, or testimonials.',
  'Never promise income, bestseller status, or guaranteed results.',
  'Keep names, facts, and continuity exactly as supplied; flag contradictions instead of silently rewriting them.',
  'Return ONLY valid JSON matching the output contract. No markdown fences, no commentary outside the JSON.'
].join('\n');

function capability(def) {
  const promptHash = createHash('sha256')
    .update(`${def.id}@${def.version}\n${def.system}\n${def.task}`)
    .digest('hex');
  return Object.freeze({ ...def, prompt_hash: promptHash });
}

export const BOOK_OS_CAPABILITIES = Object.freeze([
  capability({
    id: 'book-idea-generator',
    name: 'Book Idea Generator',
    stage: 1,
    version: BOOK_OS_VERSION,
    summary: 'Turn a niche, audience, or raw spark into ranked, sellable book ideas with hooks and series potential.',
    required_inputs: ['seed'],
    optional_inputs: ['niche', 'audience', 'tone', 'count'],
    output_fields: ['ideas'],
    system: `You are the StoryEngine Book Idea Generator, a commercial book strategist. ${SHARED_GUARDRAILS}`,
    task: `Seed: {{seed}}
Niche: {{niche}}
Audience: {{audience}}
Tone: {{tone}}
Count: {{count}}

Generate {{count}} distinct book ideas (default 10 if count is blank). Each idea must be a different angle, not rewordings. Rank by commercial pull for the stated audience.
Output contract: {"ideas":[{"rank":1,"working_title":"...","hook":"one sentence that sells it","premise":"...","target_reader":"...","problem_or_desire":"...","why_it_sells":"...","series_potential":"standalone|series|universe","comparable_shelf":"the shelf/genre readers already buy from","risk":"the honest weakness of this idea"}]}`
  }),
  capability({
    id: 'viral-book-outline-creator',
    name: 'Viral Book Outline Creator',
    stage: 2,
    version: BOOK_OS_VERSION,
    summary: 'Build a chapter-by-chapter outline engineered for hooks, cliffhangers, shareable moments, and completion.',
    required_inputs: ['title', 'premise'],
    optional_inputs: ['genre', 'audience', 'chapter_count', 'tone', 'must_include'],
    output_fields: ['outline'],
    system: `You are the StoryEngine Viral Book Outline Creator. You design outlines readers finish and talk about: a hook in chapter one, escalating stakes, a turn or reveal in every chapter, and an ending that earns the next book. ${SHARED_GUARDRAILS}`,
    task: `Title: {{title}}
Premise: {{premise}}
Genre: {{genre}}
Audience: {{audience}}
Chapter count: {{chapter_count}}
Tone: {{tone}}
Must include: {{must_include}}

Build the full outline (default 20 chapters if chapter_count is blank). Every chapter gets a job: what changes, what it costs, why the reader turns the page.
Output contract: {"outline":{"logline":"...","promise_to_reader":"...","act_structure":[{"act":"...","chapters":"1-5","job":"..."}],"chapters":[{"number":1,"title":"...","job":"what changes in this chapter","key_beats":["..."],"cliffhanger_or_hook":"...","shareable_moment":"the line/scene readers quote"}],"ending_payoff":"...","next_book_seed":"..."}}`
  }),
  capability({
    id: 'full-chapter-writer',
    name: 'Full Chapter Writer',
    stage: 3,
    version: BOOK_OS_VERSION,
    summary: 'Write one complete chapter from its outline job and beats, in the book voice, ending on a page-turn hook.',
    required_inputs: ['title', 'chapter_number', 'chapter_job'],
    optional_inputs: ['genre', 'tone', 'key_beats', 'previous_chapter_summary', 'characters', 'target_words'],
    output_fields: ['chapter'],
    system: `You are the StoryEngine Full Chapter Writer. You write finished prose, not summaries: scene, dialogue, interiority, sensory detail, and momentum. Show, do not lecture. Every scene changes something. ${SHARED_GUARDRAILS}`,
    task: `Book title: {{title}}
Genre: {{genre}}
Tone/voice: {{tone}}
Chapter number: {{chapter_number}}
Chapter job: {{chapter_job}}
Key beats: {{key_beats}}
Previous chapter summary: {{previous_chapter_summary}}
Characters: {{characters}}
Target words: {{target_words}}

Write the complete chapter (default about 2500 words if target_words is blank). Open inside a moment, not with exposition. Land every key beat. End on a hook that makes stopping feel wrong.
Output contract: {"chapter":{"number":{{chapter_number}},"title":"...","body":"the full chapter prose","word_count_estimate":0,"beats_landed":["..."],"continuity_notes":["facts future chapters must honor"],"next_chapter_hook":"..."}}`
  }),
  capability({
    id: 'authority-builder',
    name: 'Authority Builder',
    stage: 4,
    version: BOOK_OS_VERSION,
    summary: 'Rewrite a chapter or passage so the author voice carries authority: conviction, specificity, earned credibility.',
    required_inputs: ['passage'],
    optional_inputs: ['author_positioning', 'audience', 'tone'],
    output_fields: ['authority_rewrite'],
    system: `You are the StoryEngine Authority Builder. You strengthen voice without inflating claims: replace hedging with conviction, vagueness with specifics, and borrowed phrasing with the author's own. Authority is earned on the page, never faked with invented credentials. ${SHARED_GUARDRAILS}`,
    task: `Author positioning: {{author_positioning}}
Audience: {{audience}}
Tone: {{tone}}
Passage:
{{passage}}

Rewrite the passage at full authority while preserving every fact and the author's meaning. Name what you changed and why, so the author learns the moves.
Output contract: {"authority_rewrite":{"rewritten":"...","changes":[{"before":"...","after":"...","why":"..."}],"authority_moves":["the reusable techniques applied"],"claims_flagged":["any claim that needs proof before publishing"]}}`
  }),
  capability({
    id: 'book-title-cover-genius',
    name: 'Book Title & Cover Genius',
    stage: 5,
    version: BOOK_OS_VERSION,
    summary: 'Generate title options and a cover concept brief that reads at thumbnail size and fits the genre shelf.',
    required_inputs: ['premise'],
    optional_inputs: ['genre', 'audience', 'tone', 'count', 'must_avoid'],
    output_fields: ['titles', 'cover_concept'],
    system: `You are the StoryEngine Book Title & Cover Genius. Titles must be memorable, genre-legible, and honest about the book inside. Covers are judged at thumbnail size on a phone. ${SHARED_GUARDRAILS}`,
    task: `Premise: {{premise}}
Genre: {{genre}}
Audience: {{audience}}
Tone: {{tone}}
Title count: {{count}}
Must avoid: {{must_avoid}}

Generate title options (default 10 if count is blank), each with a subtitle option, then one cover concept brief a designer or image model can execute.
Output contract: {"titles":[{"title":"...","subtitle":"...","why_it_works":"...","shelf_fit":"..."}],"recommended_title":"...","cover_concept":{"composition":"...","central_image":"...","palette":["..."],"typography":"...","mood":"...","thumbnail_test":"what reads at small size","avoid":["..."]}}`
  }),
  capability({
    id: 'editor-proofreader',
    name: 'Editor & Proofreader',
    stage: 6,
    version: BOOK_OS_VERSION,
    summary: 'Developmental + line edit and proofread pass: fixes, cuts, continuity flags, and a clean corrected text.',
    required_inputs: ['text'],
    optional_inputs: ['genre', 'tone', 'edit_level'],
    output_fields: ['edit'],
    system: `You are the StoryEngine Editor & Proofreader. You protect the author's voice while removing everything that weakens it: errors, repetition, dead sentences, continuity breaks. You explain consequential changes; you never silently change meaning. ${SHARED_GUARDRAILS}`,
    task: `Genre: {{genre}}
Tone/voice to protect: {{tone}}
Edit level: {{edit_level}}
Text:
{{text}}

Edit at the requested level (default: line edit + proofread). Return the corrected text in full.
Output contract: {"edit":{"corrected_text":"...","summary_of_changes":["..."],"line_fixes":[{"before":"...","after":"...","reason":"..."}],"continuity_flags":["..."],"strengths":["what is already working, keep it"],"verdict":"ready|one-more-pass|structural-work-needed"}}`
  }),
  capability({
    id: 'instant-publishing-strategy-kdp',
    name: 'Instant Publishing Strategy (Amazon KDP)',
    stage: 7,
    version: BOOK_OS_VERSION,
    summary: 'A concrete Amazon KDP launch plan: categories, keywords, pricing, blurb, and a dated pre/post-launch sequence.',
    required_inputs: ['title', 'premise'],
    optional_inputs: ['genre', 'audience', 'formats', 'launch_window', 'budget'],
    output_fields: ['kdp_plan'],
    system: `You are the StoryEngine Instant Publishing Strategy planner for Amazon KDP. You give concrete, sequenced, honest launch plans. No fake-review schemes, no rank manipulation, no income promises; only moves that survive Amazon policy. ${SHARED_GUARDRAILS}`,
    task: `Title: {{title}}
Premise: {{premise}}
Genre: {{genre}}
Audience: {{audience}}
Formats: {{formats}}
Launch window: {{launch_window}}
Budget: {{budget}}

Build the KDP plan: metadata, categories, seven keyword slots, pricing logic, blurb, and a dated sequence from manuscript-ready to 30 days post-launch.
Output contract: {"kdp_plan":{"positioning":"...","categories":["..."],"keyword_slots":["seven backend keyword phrases"],"pricing":{"ebook":"...","paperback":"...","rationale":"..."},"blurb":"the sales-page blurb","launch_sequence":[{"when":"T-14 days","action":"...","owner":"author|system"}],"post_launch_30_days":["..."],"policy_guardrails":["what not to do"],"success_metrics":["honest measures, no guarantees"]}}`
  })
]);

const BY_ID = new Map(BOOK_OS_CAPABILITIES.map(c => [c.id, c]));

export function getBookOsCapability(id) {
  return BY_ID.get(String(id || '').trim()) || null;
}

// Metadata only. Prompt bodies never leave the server (Sauce Guard).
export function bookOsCatalog() {
  return {
    version: BOOK_OS_VERSION,
    pipeline: 'idea -> outline -> chapter -> authority -> title/cover -> editor -> KDP strategy',
    capabilities: BOOK_OS_CAPABILITIES.map(c => ({
      id: c.id,
      name: c.name,
      stage: c.stage,
      version: c.version,
      summary: c.summary,
      required_inputs: [...c.required_inputs],
      optional_inputs: [...c.optional_inputs],
      output_fields: [...c.output_fields],
      prompt_hash: c.prompt_hash
    }))
  };
}

export class BookOsInputError extends Error {
  constructor(message, missing = []) {
    super(message);
    this.name = 'BookOsInputError';
    this.code = 'BOOK_OS_INPUT';
    this.missing = missing;
  }
}

function cleanValue(value) {
  if (value === undefined || value === null) return '';
  if (Array.isArray(value)) return value.map(v => String(v).trim()).filter(Boolean).join('; ');
  return String(value).trim();
}

// Validate inputs and render the server-side prompt. Throws BookOsInputError
// listing every missing required input; unknown inputs are rejected so a
// typo never silently drops author intent.
export function renderBookOsPrompt(capabilityId, input = {}) {
  const cap = getBookOsCapability(capabilityId);
  if (!cap) throw new BookOsInputError(`unknown Book OS capability: ${capabilityId}`);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BookOsInputError('input must be an object');
  }
  const allowed = new Set([...cap.required_inputs, ...cap.optional_inputs]);
  const unknown = Object.keys(input).filter(k => !allowed.has(k));
  if (unknown.length) {
    throw new BookOsInputError(`unknown inputs for ${cap.id}: ${unknown.join(', ')}`);
  }
  const missing = cap.required_inputs.filter(k => !cleanValue(input[k]));
  if (missing.length) {
    throw new BookOsInputError(`missing required inputs for ${cap.id}: ${missing.join(', ')}`, missing);
  }
  const values = {};
  for (const key of allowed) values[key] = cleanValue(input[key]);
  const task = cap.task.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key] ?? '');
  return {
    capability_id: cap.id,
    version: cap.version,
    prompt_hash: cap.prompt_hash,
    system: cap.system,
    prompt: task,
    output_fields: [...cap.output_fields]
  };
}

// The model must return every declared output field; anything less is a
// failed run, never a partial success presented as done.
export function validateBookOsOutput(capabilityId, output) {
  const cap = getBookOsCapability(capabilityId);
  if (!cap) throw new BookOsInputError(`unknown Book OS capability: ${capabilityId}`);
  if (!output || typeof output !== 'object' || Array.isArray(output)) {
    return { ok: false, missing_fields: [...cap.output_fields] };
  }
  const missing = cap.output_fields.filter(f => output[f] === undefined || output[f] === null || output[f] === '');
  return { ok: missing.length === 0, missing_fields: missing };
}

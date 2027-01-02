import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

test('StoryEngine founder OS modes preserve creator rights and have distinct tiers', () => {
  const agents = read('AGENTS.md');
  const think = read('.agents/skills/storyengine-superthink-os/SKILL.md');
  const speed = read('.agents/skills/storyengine-superspeed-os/SKILL.md');
  const makeover = read('.agents/skills/storyengine-makeover-os/SKILL.md');

  assert.match(agents, /\/superthink/);
  assert.match(agents, /\/superspeed/);
  assert.match(agents, /\/makeover/);
  for (const tier of ['Premise', 'World', 'Arc', 'Continuity']) assert.match(think, new RegExp(tier));
  for (const tier of ['Seed', 'Draft', 'Validate', 'Package']) assert.match(speed, new RegExp(tier));
  assert.match(makeover, /Creator Intent → Canon → Drafting → Continuity → Export Readiness/);
  assert.match(makeover, /Never imitate living creators/);
  assert.match(makeover, /No agent may move anyone's money/);
  assert.match(makeover, /Human-impacting decisions remain with the relevant human/);
  assert.match(makeover, /fail closed/);
});

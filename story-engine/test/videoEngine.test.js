import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import {
  VIDEO_ENGINE_OPTIONS,
  buildStoryVideoBlueprint,
  createStoryVideoJob,
  storyVideoEngineOverview
} from '../lib/videoEngine.js';

const schema = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');

function fixtureDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  db.prepare(`INSERT INTO stories (workspace_id, title, genre, pitch) VALUES (?, ?, ?, ?)`)
    .run('workspace_video_test', 'The Lantern Door', 'fantasy', 'A child finds a door that only appears during storms.');
  db.prepare(`INSERT INTO chapters (workspace_id, chapter_id, title, content, position) VALUES (?, ?, ?, ?, ?) `)
    .run('workspace_video_test', 'chapter_1', 'The Storm', 'Rain hammered the windows. Mina saw a violet door glowing across the street.', 0);
  db.prepare(`INSERT INTO memory_characters (workspace_id, char_id, name, role, traits, data_json) VALUES (?, ?, ?, ?, ?, ?)`)
    .run('workspace_video_test', 'mina', 'Mina', 'protagonist', JSON.stringify(['brave', 'curious']), JSON.stringify({ locked_visuals: ['yellow raincoat', 'silver glasses'] }));
  return db;
}

test('render modes and visual styles are separate zero-cost decisions', () => {
  const db = fixtureDb();
  try {
    const styleKeys = Object.keys(VIDEO_ENGINE_OPTIONS.visual_styles).filter(style => style !== 'custom');
    assert.ok(styleKeys.length >= 10);
    assert.ok(styleKeys.includes('cinematic_realism'));
    assert.ok(styleKeys.includes('bright_human_future'));
    assert.ok(styleKeys.includes('hand_drawn_cartoon'));
    assert.ok(styleKeys.includes('watercolor_storybook'));
    assert.ok(styleKeys.includes('clay_stop_motion'));
    assert.ok(styleKeys.includes('anime'));
    assert.equal(VIDEO_ENGINE_OPTIONS.production_workflow, 'LEEVIZE');
    assert.equal(VIDEO_ENGINE_OPTIONS.modes.live_action.label, 'Live Action');

    for (const mode of Object.keys(VIDEO_ENGINE_OPTIONS.modes)) {
      const style = VIDEO_ENGINE_OPTIONS.visual_styles.cinematic_realism.recommended_modes.includes(mode)
        ? 'cinematic_realism'
        : mode === 'stop_motion'
          ? 'paper_cutout'
          : 'hand_drawn_cartoon';
      const blueprint = buildStoryVideoBlueprint(db, {
        workspace_id: 'workspace_video_test',
        mode,
        visual_style: style,
        quality: 'draft',
        aspect_ratio: '16:9'
      });
      assert.equal(blueprint.target_mode, mode);
      assert.equal(blueprint.visual_style, style);
      assert.equal(blueprint.project_memory.version, 1);
      assert.match(blueprint.project_memory.memory_hash, /^sha256:/);
      assert.equal(blueprint.preview_renderer, 'motion_book_html');
      assert.equal(blueprint.cost_plan.estimated_cost_usd, 0);
      assert.equal(blueprint.cost_plan.provider_generation_enabled, false);
      assert.ok(blueprint.shot_count >= 1 && blueprint.shot_count <= 12);
      assert.ok(blueprint.duration_seconds <= 60);
      assert.equal(blueprint.continuity_contract.one_story_brain, true);
      assert.equal(blueprint.continuity_contract.visual_style_is_not_canon, true);
      assert.equal(blueprint.continuity_contract.concept_is_not_deliverable, true);
      assert.equal(blueprint.character_bible[0].name, 'Mina');
      assert.ok(blueprint.shots[0].must_preserve.some(item => item.includes('Mina')));
      assert.equal(blueprint.shots[0].visual_style, style);
    }
  } finally {
    db.close();
  }
});

test('live action blueprints are action-first and cannot treat preview proof as final delivery', () => {
  const db = fixtureDb();
  try {
    const blueprint = buildStoryVideoBlueprint(db, {
      workspace_id: 'workspace_video_test',
      mode: 'live_action',
      visual_style: 'bright_human_future',
      quality: 'hero',
      aspect_ratio: '9:16',
      primary_subject: 'founder',
      product_or_world: 'Founder Control Room',
      viewer_takeaway: 'AI can help, but the human still decides what is verified.',
      action_beats: [
        'The founder opens Founder Control Room on a laptop in daylight.',
        'The founder reviews proof cards and moves through project status.',
        'The founder checks a blocked state and refuses to mark it complete.',
        'The founder makes the final decision and returns to the bright workspace.'
      ]
    });

    assert.equal(blueprint.schema_version, '1.4.0');
    assert.equal(blueprint.production_contract.workflow, 'LEEVIZE');
    assert.equal(blueprint.production_contract.delivery_target, 'finished_playable_live_action');
    assert.equal(blueprint.production_contract.preview_can_satisfy_delivery, false);
    assert.equal(blueprint.production_contract.final_delivery_status, 'requires_playable_provider_video');
    assert.equal(blueprint.production_contract.requested_action_beat_count, 4);
    assert.ok(blueprint.production_contract.generated_visible_action_shots >= 3);
    assert.equal(blueprint.cost_plan.strategy, 'deterministic_preview_then_external_live_action');
    assert.equal(blueprint.cost_plan.provider_generation_enabled, false);
    assert.equal(blueprint.continuity_contract.final_requires_playable_video_evidence, true);
    assert.equal(blueprint.preview_theme.bg, '#eef7ff');
    assert.equal(blueprint.preview_theme.text, '#102a56');
    assert.ok(blueprint.shots.every(shot => shot.visible_action_required === true));
    assert.ok(blueprint.shots.every(shot => shot.provider_prompt.includes('LIVE ACTION DELIVERY:')));
    assert.ok(blueprint.shots.every(shot => shot.must_preserve.some(item => item.includes('visibly present and doing the action'))));
  } finally {
    db.close();
  }
});

test('legacy anime and cartoon mode names resolve without making anime the architecture', () => {
  const db = fixtureDb();
  try {
    const anime = buildStoryVideoBlueprint(db, { workspace_id: 'workspace_video_test', mode: 'anime_2d' });
    assert.equal(anime.target_mode, 'animation_2d');
    assert.equal(anime.visual_style, 'anime');

    const cartoon = buildStoryVideoBlueprint(db, { workspace_id: 'workspace_video_test', mode: 'cartoon_2d' });
    assert.equal(cartoon.target_mode, 'animation_2d');
    assert.equal(cartoon.visual_style, 'hand_drawn_cartoon');
  } finally {
    db.close();
  }
});

test('video job emits a reusable non-anime artifact and Control Room style evidence', () => {
  const db = fixtureDb();
  try {
    const job = createStoryVideoJob(db, {
      workspace_id: 'workspace_video_test',
      mode: 'cinematic_3d',
      visual_style: 'cinematic_realism',
      quality: 'standard',
      aspect_ratio: '16:9'
    });
    assert.equal(job.status, 'ready_for_validation');
    assert.equal(job.mode, 'cinematic_3d');
    assert.equal(job.visual_style, 'cinematic_realism');
    assert.equal(job.estimated_cost_usd, 0);
    assert.ok(job.artifact_id);

    const artifact = db.prepare('SELECT * FROM story_artifacts WHERE artifact_id=?').get(job.artifact_id);
    assert.equal(artifact.kind, 'motion_book_video_preview');
    assert.match(artifact.html, /data-testid="l99-video-artifact"/);
    assert.match(artifact.html, /data-target-mode="cinematic_3d"/);
    assert.match(artifact.html, /data-visual-style="cinematic_realism"/);
    assert.match(artifact.html, /Provider cost: \$0\.00/);

    const events = db.prepare(`SELECT event_type FROM events WHERE workspace_id=? ORDER BY id`).all('workspace_video_test');
    assert.deepEqual(events.map(item => item.event_type), ['project_memory.version_created', 'video.plan.completed', 'video.artifact.generated']);

    const overview = storyVideoEngineOverview(db);
    assert.equal(overview.status, 'awaiting_validation');
    assert.equal(overview.total_jobs, 1);
    assert.equal(overview.ready_for_validation_count, 1);
    assert.equal(overview.preview_validated_count, 0);
    assert.equal(overview.total_estimated_cost_usd, 0);
    assert.equal(overview.style_count, 1);
    assert.ok(overview.available_style_count >= 10);
  } finally {
    db.close();
  }
});

test('canon visual styles carry the founder brand looks', () => {
  const canonKeys = Object.entries(VIDEO_ENGINE_OPTIONS.visual_styles)
    .filter(([, style]) => style.canon === true)
    .map(([key]) => key);
  assert.deepEqual(canonKeys, ['sunset_lotus', 'luxe_purple_gold', 'noir_gold_counsel', 'storyengine_prism']);
  assert.equal(VIDEO_ENGINE_OPTIONS.visual_styles.sunset_lotus.preview_theme.accent, '#e8b34b');
  assert.equal(VIDEO_ENGINE_OPTIONS.visual_styles.noir_gold_counsel.preview_theme.bg, '#05080C');
  assert.ok(VIDEO_ENGINE_OPTIONS.visual_styles.luxe_purple_gold.negative.some(item => item.includes('lace')));
  assert.ok(VIDEO_ENGINE_OPTIONS.visual_styles.storyengine_prism.language.includes('Didone'));
});

test('audio styles default to founder voice and carry the voice law', () => {
  const db = fixtureDb();
  try {
    const audioKeys = Object.keys(VIDEO_ENGINE_OPTIONS.audio_styles);
    assert.deepEqual(audioKeys, ['founder_voice', 'founder_voice_male', 'noir_counsel_narration', 'storybook_narration', 'score_only', 'silent']);

    const blueprint = buildStoryVideoBlueprint(db, { workspace_id: 'workspace_video_test', mode: 'motion_book' });
    assert.equal(blueprint.audio_style, 'founder_voice');
    assert.equal(blueprint.audio_style_label, 'Founder Voice');
    assert.ok(blueprint.audio_contract.negative.some(item => item.includes('whispery')));
    assert.ok(blueprint.audio_contract.pronunciation.some(item => item.includes('without the t')));
    assert.equal(blueprint.shots[0].audio_style, 'founder_voice');
    assert.ok(blueprint.shots[0].voice_direction.includes('brisk, bright'));

    const scored = buildStoryVideoBlueprint(db, { workspace_id: 'workspace_video_test', mode: 'motion_book', audio_style: 'score_only' });
    assert.equal(scored.audio_style, 'score_only');
    assert.equal(scored.shots[0].voice_direction, null);
    assert.ok(scored.shots[0].music_direction.includes('score'));

    assert.throws(
      () => buildStoryVideoBlueprint(db, { workspace_id: 'workspace_video_test', mode: 'motion_book', audio_style: 'radio_dj' }),
      /Unsupported audio style/
    );
  } finally {
    db.close();
  }
});

test('video job persists the chosen audio style', () => {
  const db = fixtureDb();
  try {
    const job = createStoryVideoJob(db, {
      workspace_id: 'workspace_video_test',
      mode: 'motion_book',
      visual_style: 'sunset_lotus',
      audio_style: 'noir_counsel_narration',
      quality: 'draft',
      aspect_ratio: '9:16'
    });
    assert.equal(job.audio_style, 'noir_counsel_narration');
    assert.equal(job.blueprint.audio_style, 'noir_counsel_narration');
    assert.equal(job.blueprint.visual_style, 'sunset_lotus');

    const artifact = db.prepare('SELECT * FROM story_artifacts WHERE artifact_id=?').get(job.artifact_id);
    assert.match(artifact.html, /data-audio-style="noir_counsel_narration"/);
    assert.match(artifact.html, /data-testid="video-audio-label"/);
  } finally {
    db.close();
  }
});
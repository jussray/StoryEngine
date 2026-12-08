const params = new URLSearchParams(window.location.search);
const workspace_id = params.get('workspace_id');
const editor = document.getElementById('outlineContent');
const save = document.getElementById('saveBtn');
const status = document.getElementById('status');
const endpoint = '/api/outline/' + encodeURIComponent(workspace_id || '');
let loaded = false;
let pending = false;
let savedContent = '';
save.disabled = true;
editor.disabled = true;
document.getElementById('homeLink').href = '/story_home.html?' + new URLSearchParams({workspace_id: workspace_id || ''});

async function initialize() {
  if (!workspace_id) { status.textContent = 'Open an existing workspace first.'; return; }
  status.textContent = 'Loading outline…';
  try {
    const res = await fetch(endpoint, {cache:'no-store'});
    if (!res.ok) throw new Error('Unable to load outline');
    const data = await res.json();
    if (data.workspace_id !== workspace_id || typeof data.content !== 'string') throw new Error('Invalid outline response');
    editor.value = data.content;
    savedContent = data.content;
    loaded = true;
    editor.disabled = false;
    save.disabled = false;
    status.textContent = 'Outline loaded';
  } catch {
    status.textContent = 'Outline not loaded. Reload to retry; saving is disabled.';
  }
}
save.addEventListener('click', async () => {
  if (!loaded || pending) return;
  const content = editor.value;
  if (content === savedContent) { status.textContent = 'No unsaved changes'; return; }
  pending = true;
  save.disabled = true;
  status.textContent = 'Saving…';
  try {
    const res = await fetch(endpoint, {method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({content})});
    if (!res.ok || (await res.json()).ok !== true) throw new Error('Save failed');
    savedContent = content;
    status.textContent = editor.value === content ? 'Saved ✓' : 'Saved earlier edit; newer changes remain unsaved.';
  } catch {
    status.textContent = 'Save failed. Your draft is still here; retry when ready.';
  } finally {
    pending = false;
    save.disabled = false;
  }
});
void initialize();

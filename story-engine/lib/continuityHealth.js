// Shared continuity evidence truth contract.
//
// Green/healthy is allowed only when continuity has actually been evaluated.
// Absence of incidents is not evidence by itself.

export function continuityHealthFromEvidence({ state = null, incidents = [] } = {}) {
  const activeIncidents = Array.isArray(incidents) ? incidents.filter(Boolean) : [];
  const stateVersion = Number(state?.version || 0);
  const hasObservedState = Number.isInteger(stateVersion) && stateVersion > 0;
  const hasCritical = activeIncidents.some(item => item?.severity === 'sev3');
  const highestSeverity = hasCritical
    ? 'sev3'
    : activeIncidents.some(item => item?.severity === 'sev2')
      ? 'sev2'
      : activeIncidents.length
        ? 'watch'
        : null;

  let status;
  let label;
  if (hasCritical) {
    status = 'critical';
    label = 'Critical';
  } else if (activeIncidents.length) {
    status = 'needs_review';
    label = 'Needs review';
  } else if (hasObservedState) {
    status = 'healthy';
    label = 'Healthy';
  } else {
    status = 'unknown';
    label = 'Unknown';
  }

  return Object.freeze({
    status,
    label,
    evidence_observed: hasObservedState,
    safe_to_render_green: status === 'healthy',
    state_version: hasObservedState ? stateVersion : null,
    pov: typeof state?.pov === 'string' && state.pov ? state.pov : null,
    active_incident_count: activeIncidents.length,
    highest_severity: highestSeverity
  });
}

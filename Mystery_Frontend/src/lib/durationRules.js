/**
 * Mystery_Frontend/src/lib/durationRules.js
 *
 * Module D1b: Duration rules based on WHY an activity exists.
 */

export const TASK_TYPES = new Set([
  'task',
  'user-task',
  'service-task',
  'script-task',
  'manual-task',
  'send-task',
  'receive-task',
  'business-rule-task',
  'subprocess',
  'call-activity',
]);

export function isTaskType(type) {
  if (!type) return false;
  const t = String(type).trim().toLowerCase();
  return TASK_TYPES.has(t) || t.endsWith('-task');
}

/**
 * Auto-normalize ranges:
 * - Swap min/max if reversed
 * - min = Math.min(min, duration) if duration is present
 * - max = Math.max(max, duration) if duration is present
 */
export function normalizeRanges(data) {
  if (!data || typeof data !== 'object') return data;
  let d = data.duration != null && !isNaN(Number(data.duration)) ? Number(data.duration) : null;
  let min = data.duration_min != null && !isNaN(Number(data.duration_min)) ? Number(data.duration_min) : null;
  let max = data.duration_max != null && !isNaN(Number(data.duration_max)) ? Number(data.duration_max) : null;

  if (min != null && max != null && min > max) {
    const tmp = min;
    min = max;
    max = tmp;
  }

  if (d != null) {
    if (min != null) min = Math.min(min, d);
    if (max != null) max = Math.max(max, d);
  }

  return {
    ...data,
    duration: d,
    duration_min: min,
    duration_max: max,
  };
}

/**
 * Validates process nodes according to Module D1b duration rules.
 *
 * @param {Array} nodes
 * @returns {{
 *   errors: Array<{ nodeId: string, label: string, message: string }>,
 *   unresolvedInferred: Array<{ nodeId: string, label: string, message: string }>,
 *   errorNodeIds: Set<string>,
 *   summary: string
 * }}
 */
export function validateDurationRules(nodes) {
  const errors = [];
  const unresolvedInferred = [];
  const errorNodeIds = new Set();

  if (!Array.isArray(nodes)) {
    return { errors, unresolvedInferred, errorNodeIds, summary: '0 steps need a duration' };
  }

  // 1. Negative duration validation and min <= max for ALL nodes (gateways and events included)
  nodes.forEach(node => {
    if (!node || typeof node !== 'object') return;
    const d = node.data && typeof node.data === 'object' ? node.data : node;
    const label = d.label || node.label || node.id;

    const fieldsToCheck = [
      { key: 'duration', val: d.duration },
      { key: 'duration_min', val: d.duration_min },
      { key: 'duration_max', val: d.duration_max },
      { key: 'mean', val: d.mean },
      { key: 'duration_mean', val: d.duration_mean }
    ];

    for (const f of fieldsToCheck) {
      if (f.val != null && f.val !== '' && !isNaN(Number(f.val))) {
        if (Number(f.val) < 0) {
          errors.push({
            nodeId: node.id,
            label,
            message: `Duration must be greater than zero. Node "${label}" has a negative duration.`,
            error: 'Duration must be greater than zero.',
            detail: `Duration must be greater than zero. Node "${label}" has a negative duration.`,
          });
          errorNodeIds.add(node.id);
          return;
        }
      }
    }

    const minV = d.duration_min != null && d.duration_min !== '' && !isNaN(Number(d.duration_min)) ? Number(d.duration_min) : null;
    const maxV = d.duration_max != null && d.duration_max !== '' && !isNaN(Number(d.duration_max)) ? Number(d.duration_max) : null;
    if (minV != null && maxV != null && minV > maxV) {
      errors.push({
        nodeId: node.id,
        label,
        message: `Node "${label}": Minimum duration (${minV}) cannot be greater than maximum duration (${maxV}).`,
        error: 'Invalid duration range',
        detail: `Minimum duration cannot be greater than maximum duration for node "${label}".`,
      });
      errorNodeIds.add(node.id);
    }
  });

  // 2. Check task nodes for required positive duration (gateways and events have no duration requirement)
  nodes.forEach(node => {
    if (!node || typeof node !== 'object') return;
    if (!isTaskType(node.type)) return; // Task-type nodes only. Events and gateways legitimately have 0.
    if (errorNodeIds.has(node.id)) return;

    const d = node.data && typeof node.data === 'object' ? node.data : node;
    // Nodes saved before this change have no origin: treat them as "user"
    const origin = d.origin || node.origin || 'user';
    const isStructural = origin === 'structural' || d.structural === true || node.structural === true;
    const kept = d.kept !== undefined ? Boolean(d.kept) : (node.kept !== undefined ? Boolean(node.kept) : false);
    const estimated = Boolean(d.estimated ?? node.estimated);
    const label = d.label || node.label || node.id;

    // Rule: origin structural is always exempt (duration 0, null min/max, no resources OK)
    if (isStructural) {
      return;
    }

    // Rule: origin inferred and not kept: zero time, exempt from the duration error. Count as unresolved.
    if (origin === 'inferred' && !kept) {
      unresolvedInferred.push({
        nodeId: node.id,
        label,
        message: 'AI suggested this step: Keep or Remove',
      });
      return;
    }

    // Rule: origin stated or user, or kept === true: duration > 0 is REQUIRED.
    const normalized = normalizeRanges(d);
    const hasFixed = normalized.duration != null && normalized.duration > 0;
    const hasRange = normalized.duration_max != null && normalized.duration_max > 0;
    const hasMean = (d.mean != null && Number(d.mean) > 0) || (d.duration_mean != null && Number(d.duration_mean) > 0);
    // A value from the intake "Not sure" choice is stored with estimated:true and counts as set, tagged "estimated"
    const isSet = hasFixed || hasRange || hasMean || (estimated && normalized.duration != null && normalized.duration > 0);

    if (!isSet) {
      errors.push({
        nodeId: node.id,
        label,
        message: `${label} needs a duration.`,
        error: 'Duration must be greater than zero.',
        detail: `Duration must be greater than zero. Step "${label}" needs a duration.`,
      });
      errorNodeIds.add(node.id);
    }
  });

  const count = errors.length;
  const summary = `${count} ${count === 1 ? 'step needs' : 'steps need'} a duration`;

  return {
    errors,
    unresolvedInferred,
    errorNodeIds,
    summary,
  };
}

export function getTaskResourceWarnings(nodes) {
  const warnings = [];
  if (!Array.isArray(nodes)) return warnings;
  nodes.forEach(node => {
    if (!node || typeof node !== 'object') return;
    if (!isTaskType(node.type)) return;
    const d = node.data && typeof node.data === 'object' ? node.data : node;
    const origin = d.origin || node.origin || 'user';
    const isStructural = origin === 'structural' || d.structural === true || node.structural === true;
    if (isStructural) return; // Structural nodes: no warning

    const label = d.label || node.label || node.id;
    let hasResource = false;
    if (d.resources && typeof d.resources === 'object') {
      const keys = Object.keys(d.resources).filter(k => k && !k.startsWith('$') && !k.startsWith('_') && !k.startsWith('res_'));
      if (keys.some(k => (parseInt(d.resources[k], 10) || 0) > 0 || (Number(d.resources[k]) || 0) > 0)) {
        hasResource = true;
      }
    }
    if (!hasResource && d.resource && typeof d.resource === 'string') {
      const trimmed = d.resource.trim();
      if (trimmed && !trimmed.startsWith('res_')) {
        hasResource = true;
      }
    }
    if (!hasResource) {
      warnings.push(`${label} has no resource. That is fine if the customer does this step; otherwise assign staff or equipment so queues can form.`);
    }
  });
  return warnings;
}

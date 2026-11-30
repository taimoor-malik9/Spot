import { describe, it } from 'node:test';
import assert from 'node:assert';
import { validateDurationRules, normalizeRanges, isTaskType, getTaskResourceWarnings } from './durationRules.js';
import { shapeFrontendToBackend, shapeBackendToFrontend } from './apiService.js';
import { validateBpmn } from './intake/validateBpmn.js';
import { buildLinearFallbackDiagram } from './intake/deterministicNormalizer.js';
import { specToBpmn } from './intake/specToBpmn.js';

describe('Module D1b: Duration Rules Based on Activity Origin', () => {

  it('1. A stated task with no duration -> error', () => {
    const nodes = [
      {
        id: 'task_1',
        type: 'task',
        label: 'Take Order',
        origin: 'stated',
        data: {
          label: 'Take Order',
          origin: 'stated',
          duration: 0,
        },
      },
    ];

    const result = validateDurationRules(nodes);
    assert.strictEqual(result.errors.length, 1, 'Should report 1 error');
    assert.strictEqual(result.errors[0].nodeId, 'task_1');
    assert.strictEqual(result.errors[0].message, 'Take Order needs a duration.');
    assert.ok(result.errorNodeIds.has('task_1'));
    assert.strictEqual(result.summary, '1 step needs a duration');
  });

  it('2. The same task with an intake "Not sure" estimate -> no error, tagged estimated', () => {
    const nodes = [
      {
        id: 'task_1',
        type: 'task',
        label: 'Take Order',
        origin: 'stated',
        data: {
          label: 'Take Order',
          origin: 'stated',
          duration: 5,
          estimated: true,
        },
      },
    ];

    const result = validateDurationRules(nodes);
    assert.strictEqual(result.errors.length, 0, 'Estimated duration should not produce an error');
    assert.strictEqual(nodes[0].data.estimated, true, 'Task remains tagged as estimated');
  });

  it('3. A structural node -> never errors', () => {
    const nodes = [
      {
        id: 'start_1',
        type: 'start-event',
        label: 'Start',
        origin: 'structural',
        data: { label: 'Start', origin: 'structural', duration: 0 },
      },
      {
        id: 'gw_1',
        type: 'exclusive-gateway',
        label: 'Decision?',
        origin: 'structural',
        data: { label: 'Decision?', origin: 'structural', duration: 0 },
      },
      {
        id: 'task_repair',
        type: 'task',
        label: 'Complete Process',
        origin: 'structural',
        data: { label: 'Complete Process', origin: 'structural', duration: 0, resources: {} },
      },
      {
        id: 'end_1',
        type: 'end-event',
        label: 'End',
        origin: 'structural',
        data: { label: 'End', origin: 'structural', duration: 0 },
      },
    ];

    const result = validateDurationRules(nodes);
    assert.strictEqual(result.errors.length, 0, 'Structural nodes must never error on duration');
    assert.strictEqual(result.errorNodeIds.size, 0);
  });

  it('4. An inferred step -> no duration error but listed as unresolved', () => {
    const nodes = [
      {
        id: 'task_inferred',
        type: 'task',
        label: 'Sanitize Work Station',
        origin: 'inferred',
        kept: false,
        data: {
          label: 'Sanitize Work Station',
          origin: 'inferred',
          kept: false,
          duration: 0,
        },
      },
    ];

    const result = validateDurationRules(nodes);
    assert.strictEqual(result.errors.length, 0, 'Unkept inferred task is exempt from duration error');
    assert.strictEqual(result.unresolvedInferred.length, 1, 'Must be counted as unresolved');
    assert.strictEqual(result.unresolvedInferred[0].nodeId, 'task_inferred');
    assert.strictEqual(result.unresolvedInferred[0].message, 'AI suggested this step: Keep or Remove');
  });

  it('5. Keep then empty duration -> error', () => {
    const nodes = [
      {
        id: 'task_inferred_kept',
        type: 'task',
        label: 'Sanitize Work Station',
        origin: 'inferred',
        kept: true,
        data: {
          label: 'Sanitize Work Station',
          origin: 'inferred',
          kept: true,
          duration: 0,
        },
      },
    ];

    const result = validateDurationRules(nodes);
    assert.strictEqual(result.errors.length, 1, 'Kept inferred task requires duration > 0');
    assert.strictEqual(result.errors[0].nodeId, 'task_inferred_kept');
    assert.strictEqual(result.errors[0].message, 'Sanitize Work Station needs a duration.');
    assert.ok(result.errorNodeIds.has('task_inferred_kept'));
  });

  it('6. Legacy node without origin and duration 0 -> error with "needs a duration"', () => {
    // Legacy node saved before origin was added has neither origin on top-level nor in data
    const nodes = [
      {
        id: 'task_legacy',
        type: 'task',
        label: 'Join Ordering Queue',
        data: {
          label: 'Join Ordering Queue',
          duration: 0,
        },
      },
    ];

    const result = validateDurationRules(nodes);
    assert.strictEqual(result.errors.length, 1, 'Legacy node without origin defaults to user and requires duration');
    assert.strictEqual(result.errors[0].nodeId, 'task_legacy');
    assert.strictEqual(result.errors[0].message, 'Join Ordering Queue needs a duration.');
  });

  it('7. Ranges never error: auto-normalize swap and clamping', () => {
    // Reversed min and max
    const reversed = normalizeRanges({ duration: 5, duration_min: 10, duration_max: 2 });
    assert.strictEqual(reversed.duration_min, 2);
    assert.strictEqual(reversed.duration_max, 10);

    // Duration outside min/max range auto-clamps
    const outOfRange = normalizeRanges({ duration: 15, duration_min: 2, duration_max: 10 });
    assert.strictEqual(outOfRange.duration_min, 2);
    assert.strictEqual(outOfRange.duration_max, 15, 'max expanded to cover fixed duration');

    const lowDuration = normalizeRanges({ duration: 1, duration_min: 3, duration_max: 8 });
    assert.strictEqual(lowDuration.duration_min, 1, 'min shrunk to cover fixed duration');
    assert.strictEqual(lowDuration.duration_max, 8);
  });

  it('8. Data model persistence in shapeFrontendToBackend and shapeBackendToFrontend', () => {
    const frontendElements = [
      {
        id: 't_stated',
        type: 'task',
        label: 'Stated Task',
        origin: 'stated',
        data: { label: 'Stated Task', origin: 'stated', duration: 10, estimated: false },
      },
      {
        id: 't_inferred',
        type: 'task',
        label: 'Inferred Task',
        origin: 'inferred',
        kept: true,
        data: { label: 'Inferred Task', origin: 'inferred', kept: true, duration: 5, estimated: true },
      },
      {
        id: 't_legacy',
        type: 'task',
        label: 'Legacy Task',
        data: { label: 'Legacy Task', duration: 3 },
      },
    ];

    const backendShape = shapeFrontendToBackend(frontendElements, [], 'Process Test');
    assert.strictEqual(backendShape.nodes[0].data.origin, 'stated');
    assert.strictEqual(backendShape.nodes[1].data.origin, 'inferred');
    assert.strictEqual(backendShape.nodes[1].data.kept, true);
    assert.strictEqual(backendShape.nodes[1].data.estimated, true);
    assert.strictEqual(backendShape.nodes[2].data.origin, 'user', 'Legacy defaults to user in backend shape');

    const roundtripFrontend = shapeBackendToFrontend(backendShape);
    assert.strictEqual(roundtripFrontend.elements[0].data.origin, 'stated');
    assert.strictEqual(roundtripFrontend.elements[1].data.origin, 'inferred');
    assert.strictEqual(roundtripFrontend.elements[1].data.kept, true);
    assert.strictEqual(roundtripFrontend.elements[1].data.estimated, true);
    assert.strictEqual(roundtripFrontend.elements[2].data.origin, 'user');
  });

  it('9. User task with no resource: warning is produced', () => {
    const nodes = [
      { id: 't1', type: 'task', label: 'User Task A', origin: 'user', data: { duration: 5 } },
    ];
    const warnings = getTaskResourceWarnings(nodes);
    assert.strictEqual(warnings.length, 1);
    assert.strictEqual(warnings[0], 'User Task A has no resource. That is fine if the customer does this step; otherwise assign staff or equipment so queues can form.');
  });

  it('10. Inferred task with no resource: warning is produced', () => {
    const nodes = [
      { id: 't1', type: 'task', label: 'AI Suggested Step', origin: 'inferred', kept: true, data: { duration: 10 } },
    ];
    const warnings = getTaskResourceWarnings(nodes);
    assert.strictEqual(warnings.length, 1);
    assert.strictEqual(warnings[0], 'AI Suggested Step has no resource. That is fine if the customer does this step; otherwise assign staff or equipment so queues can form.');
  });

  it('11. Structural task with no resource: passes with no warning', () => {
    const nodes = [
      { id: 't_struct', type: 'task', label: 'Complete Process', origin: 'structural', data: { duration: 0, origin: 'structural' } },
    ];
    const warnings = getTaskResourceWarnings(nodes);
    assert.strictEqual(warnings.length, 0);
  });

  it('12. Task with valid resource produces no warning', () => {
    const nodes = [
      { id: 't1', type: 'task', label: 'Task A', origin: 'user', data: { duration: 5, resource: 'Staff', resources: { Staff: 1 } } },
    ];
    const warnings = getTaskResourceWarnings(nodes);
    assert.strictEqual(warnings.length, 0);
  });

  it('13. Exact customer roles: no resource assigned, no entry in pool, cost is 0', () => {
    const customerRoles = ['customer', 'patient', 'client', 'shopper', 'buyer', 'guest', ' CUSTOMER ', 'Patient'];
    customerRoles.forEach((role) => {
      const diag = {
        nodes: [
          { id: 'start', type: 'start-event', data: { label: 'Start' } },
          { id: 't1', type: 'task', lane: role, data: { label: `Step in ${role}`, duration: 5 } },
          { id: 'end', type: 'end-event', data: { label: 'End' } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 't1' },
          { id: 'e2', source: 't1', target: 'end' },
        ],
        resources: [{ id: role, name: role, quantity: 1 }],
      };
      const val = validateBpmn(diag);
      const task = val.repaired.nodes.find((n) => n.id === 't1');
      assert.strictEqual(task.data.resource, null, `Resource must be null for ${role}`);
      assert.deepStrictEqual(task.data.resources, {}, `Resources must be empty for ${role}`);
      assert.strictEqual(task.data.cost, 0, `Cost must be 0 for ${role}`);
      assert.strictEqual(task.data.duration, 5, `Duration must be preserved for ${role}`);
      const inPool = val.repaired.resources.some((r) => r.name.trim().toLowerCase() === role.trim().toLowerCase());
      assert.strictEqual(inPool, false, `Role ${role} must not be in resource pool`);
    });
  });

  it('14. Substring roles: Customer Service Representative, Customer Support, Patient Care Coordinator treated as staff', () => {
    const staffRoles = ['Customer Service Representative', 'Customer Support', 'Patient Care Coordinator'];
    staffRoles.forEach((role) => {
      const fallback = buildLinearFallbackDiagram('Process', [
        { label: `Step by ${role}`, role, duration: 10 },
      ]);
      const task = fallback.nodes.find((n) => n.type === 'task');
      assert.strictEqual(task.data.resource, role, `Resource must be assigned for ${role}`);
      assert.deepStrictEqual(task.data.resources, { [role]: 1 }, `Resources dict must contain ${role}`);
      const inPool = fallback.resources.some((r) => r.name === role);
      assert.strictEqual(inPool, true, `${role} must be in resource pool`);
    });
  });

  it('15. AI-generated model with a Customer lane yields no Customer resource and zero customer cost', () => {
    const spec = {
      process_name: 'Customer Retail Purchase',
      participants: {
        internal_roles: [{ name: 'Customer' }, { name: 'Cashier' }],
      },
      activities: [
        { name: 'Browse and select goods', performer_role: 'Customer', duration: 15 },
        { name: 'Scan and payment', performer_role: 'Cashier', duration: 3 },
      ],
      triggers: [{ name: 'Shopper enters' }],
    };
    const diag = specToBpmn(spec);
    const hasCustomerResource = diag.resources.some((r) => r.name.toLowerCase() === 'customer');
    assert.strictEqual(hasCustomerResource, false, 'No Customer resource in resource pool');
    const customerTask = diag.nodes.find((n) => n.lane === 'Customer' && n.type === 'task');
    assert.ok(customerTask, 'Customer task must exist');
    assert.strictEqual(customerTask.data.resource, null, 'Customer task has no resource');
    assert.deepStrictEqual(customerTask.data.resources, {}, 'Customer task resources dict is empty');
    assert.strictEqual(customerTask.data.cost, 0, 'Customer task cost is 0');
    assert.strictEqual(customerTask.data.duration, 15, 'Customer task duration is preserved');
  });

});

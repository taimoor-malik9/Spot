const { describe, it } = require('node:test');
const assert = require('node:assert');
const { validateProcessDurations, normalizeRanges, getTaskResourceWarnings } = require('../utils/durationRules');
const { normalizeAndRepairBpmn, buildLinearFallbackDiagram } = require('../shared/deterministicNormalizer');
const { validateBpmn } = require('../shared/validateBpmn');
const { specToBpmn } = require('../shared/specToBpmn');

describe('Module D1b: Backend Duration Rules & Pre-Run Validation', () => {

  it('1. A stated task with no duration -> error', () => {
    const nodes = [
      { id: 't1', type: 'task', label: 'Stated Task', origin: 'stated', data: { duration: 0 } },
    ];
    const res = validateProcessDurations(nodes);
    assert.strictEqual(res.errors.length, 1);
    assert.strictEqual(res.errors[0].nodeId, 't1');
    assert.strictEqual(res.errors[0].message, 'Stated Task needs a duration.');
    assert.ok(res.errorNodeIds.has('t1'));
  });

  it('2. The same task with an intake "Not sure" estimate -> no error, tagged estimated', () => {
    const nodes = [
      { id: 't1', type: 'task', label: 'Estimated Task', origin: 'stated', data: { duration: 5, estimated: true } },
    ];
    const res = validateProcessDurations(nodes);
    assert.strictEqual(res.errors.length, 0);
  });

  it('3. A structural node -> never errors', () => {
    const nodes = [
      { id: 'start', type: 'start-event', origin: 'structural', data: { duration: 0 } },
      { id: 'gw', type: 'exclusive-gateway', origin: 'structural', data: { duration: 0 } },
      { id: 'repair', type: 'task', origin: 'structural', data: { duration: 0 } },
      { id: 'end', type: 'end-event', origin: 'structural', data: { duration: 0 } },
    ];
    const res = validateProcessDurations(nodes);
    assert.strictEqual(res.errors.length, 0);
  });

  it('4. An inferred step -> no duration error but listed as unresolved', () => {
    const nodes = [
      { id: 't_inf', type: 'task', label: 'Inferred Step', origin: 'inferred', kept: false, data: { duration: 0 } },
    ];
    const res = validateProcessDurations(nodes);
    assert.strictEqual(res.errors.length, 0);
    assert.strictEqual(res.unresolvedInferred.length, 1);
    assert.strictEqual(res.unresolvedInferred[0].nodeId, 't_inf');
    assert.strictEqual(res.unresolvedInferred[0].message, 'AI suggested this step: Keep or Remove');
  });

  it('5. Keep then empty duration -> error', () => {
    const nodes = [
      { id: 't_inf', type: 'task', label: 'Inferred Kept Step', origin: 'inferred', kept: true, data: { duration: 0 } },
    ];
    const res = validateProcessDurations(nodes);
    assert.strictEqual(res.errors.length, 1);
    assert.strictEqual(res.errors[0].nodeId, 't_inf');
    assert.strictEqual(res.errors[0].message, 'Inferred Kept Step needs a duration.');
  });

  it('6. Legacy node without origin and duration 0 -> error with "needs a duration"', () => {
    const nodes = [
      { id: 't_leg', type: 'task', label: 'Legacy Task', data: { duration: 0 } },
    ];
    const res = validateProcessDurations(nodes);
    assert.strictEqual(res.errors.length, 1);
    assert.strictEqual(res.errors[0].nodeId, 't_leg');
    assert.strictEqual(res.errors[0].message, 'Legacy Task needs a duration.');
  });

  it('7. Ranges auto-normalize: min/max swapped and clamped', () => {
    const norm1 = normalizeRanges({ duration: 5, duration_min: 10, duration_max: 2 });
    assert.strictEqual(norm1.duration_min, 2);
    assert.strictEqual(norm1.duration_max, 10);

    const norm2 = normalizeRanges({ duration: 12, duration_min: 3, duration_max: 8 });
    assert.strictEqual(norm2.duration_max, 12);
  });

  it('8. Negative duration on any node -> always rejected with friendly error', () => {
    const nodes = [
      { id: 't1', type: 'task', label: 'Cook', origin: 'user', data: { duration: -5 } },
    ];
    const res = validateProcessDurations(nodes);
    assert.strictEqual(res.errors.length, 1);
    assert.strictEqual(res.errors[0].nodeId, 't1');
    assert.ok(res.errors[0].message.includes('Duration must be greater than zero') || res.errors[0].message.includes('negative'));
  });

  it('9. Negative duration on gateway or event -> rejected', () => {
    const nodes = [
      { id: 'gw1', type: 'exclusive-gateway', label: 'Split', origin: 'user', data: { duration: -1 } },
    ];
    const res = validateProcessDurations(nodes);
    assert.strictEqual(res.errors.length, 1);
    assert.ok(res.errors[0].message.includes('negative'));
  });

  it('10. min > max on any node -> rejected with friendly error', () => {
    const nodes = [
      { id: 't1', type: 'task', label: 'Bake', origin: 'user', data: { duration_min: 15, duration_max: 5 } },
    ];
    const res = validateProcessDurations(nodes);
    assert.strictEqual(res.errors.length, 1);
    assert.ok(res.errors[0].message.includes('cannot be greater than'));
  });

  it('11. Task with no resource -> valid, no error', () => {
    const nodes = [
      { id: 't1', type: 'task', label: 'Self Service', origin: 'user', data: { duration: 5 } },
    ];
    const res = validateProcessDurations(nodes);
    assert.strictEqual(res.errors.length, 0);
  });

  it('12. Gateways and events have no duration requirement', () => {
    const nodes = [
      { id: 'start', type: 'start-event', label: 'Start', origin: 'user', data: {} },
      { id: 'gw', type: 'exclusive-gateway', label: 'Decision', origin: 'user', data: {} },
      { id: 'end', type: 'end-event', label: 'End', origin: 'user', data: {} },
    ];
    const res = validateProcessDurations(nodes);
    assert.strictEqual(res.errors.length, 0);
  });

  it('13. User task with no resource: validation passes, warning is produced', () => {
    const nodes = [
      { id: 't1', type: 'task', label: 'User Task A', origin: 'user', data: { duration: 5 } },
    ];
    const res = validateProcessDurations(nodes);
    assert.strictEqual(res.errors.length, 0);
    const warnings = getTaskResourceWarnings(nodes);
    assert.strictEqual(warnings.length, 1);
    assert.strictEqual(warnings[0], 'User Task A has no resource. That is fine if the customer does this step; otherwise assign staff or equipment so queues can form.');
  });

  it('14. Inferred task with no resource: warning is produced', () => {
    const nodes = [
      { id: 't1', type: 'task', label: 'AI Suggested Step', origin: 'inferred', kept: true, data: { duration: 10 } },
    ];
    const warnings = getTaskResourceWarnings(nodes);
    assert.strictEqual(warnings.length, 1);
    assert.strictEqual(warnings[0], 'AI Suggested Step has no resource. That is fine if the customer does this step; otherwise assign staff or equipment so queues can form.');
  });

  it('15. Structural task with no resource and duration 0: passes, no warning', () => {
    const nodes = [
      { id: 't_struct', type: 'task', label: 'Complete Process', origin: 'structural', data: { duration: 0, origin: 'structural' } },
    ];
    const res = validateProcessDurations(nodes);
    assert.strictEqual(res.errors.length, 0);
    const warnings = getTaskResourceWarnings(nodes);
    assert.strictEqual(warnings.length, 0);
  });

  it('16. Structural node never receives a resource from the normalizer', () => {
    const diag = {
      nodes: [
        { id: 'start', type: 'start-event', origin: 'user', data: { label: 'Start' } },
        { id: 't1', type: 'task', origin: 'user', data: { label: 'Task 1', duration: 5 } },
        { id: 't_struct', type: 'task', origin: 'structural', data: { label: 'Complete Step', duration: 0, origin: 'structural' } },
        { id: 'end', type: 'end-event', origin: 'user', data: { label: 'End' } }
      ],
      edges: [
        { id: 'e1', source: 'start', target: 't1' },
        { id: 'e2', source: 't1', target: 't_struct' },
        { id: 'e3', source: 't_struct', target: 'end' }
      ]
    };
    const result = normalizeAndRepairBpmn(diag);
    const structNode = result.nodes.find(n => n.id === 't_struct');
    assert.ok(structNode, 'Structural node must exist');
    assert.strictEqual(structNode.data?.resource, undefined);
    assert.strictEqual(structNode.data?.resources, undefined);
    assert.strictEqual(structNode.resource, undefined);
    assert.strictEqual(structNode.resources, undefined);
  });

  it('17. Task with valid resource produces no warning', () => {
    const nodes = [
      { id: 't1', type: 'task', label: 'Task A', origin: 'user', data: { duration: 5, resource: 'Staff', resources: { Staff: 1 } } },
    ];
    const warnings = getTaskResourceWarnings(nodes);
    assert.strictEqual(warnings.length, 0);
  });

  it('18. Exact customer roles: no resource assigned, no entry in pool, cost is 0', () => {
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

  it('19. Substring roles: Customer Service Representative, Customer Support, Patient Care Coordinator treated as staff', () => {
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

  it('20. AI-generated model with a Customer lane yields no Customer resource and zero customer cost', () => {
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

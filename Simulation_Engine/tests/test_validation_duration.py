import unittest
import sys
import os
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
from api import validate_process, _run_process, HTTPException

class TestModuleD1bValidation(unittest.TestCase):

    def _base_process(self, task_node, resources=None):
        return {
            "nodes": [
                {"id": "start", "type": "start-event", "origin": "structural", "data": {"label": "Start"}},
                task_node,
                {"id": "end", "type": "end-event", "origin": "structural", "data": {"label": "End"}},
            ],
            "edges": [
                {"source": "start", "target": task_node["id"]},
                {"source": task_node["id"], "target": "end"},
            ],
            "resources": resources or []
        }

    def test_stated_task_missing_duration_raises_error(self):
        task = {"id": "t1", "type": "task", "origin": "stated", "data": {"label": "Take Order", "duration": 0}}
        proc = self._base_process(task)
        with self.assertRaises(HTTPException) as ctx:
            validate_process(proc)
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("These tasks are missing durations: \"Take Order\"", ctx.exception.detail)
        self.assertIn("Duration must be greater than zero", ctx.exception.detail)

    def test_structural_task_exempt_from_duration(self):
        task = {"id": "t_repair", "type": "task", "origin": "structural", "data": {"label": "Complete Process", "duration": 0}}
        proc = self._base_process(task)
        # Should not raise
        validate_process(proc)

    def test_inferred_unkept_task_exempt_from_duration(self):
        task = {"id": "t_inf", "type": "task", "origin": "inferred", "kept": False, "data": {"label": "Sanitize", "duration": 0}}
        proc = self._base_process(task)
        # Should not raise
        validate_process(proc)

    def test_inferred_kept_task_missing_duration_raises_error(self):
        task = {"id": "t_inf", "type": "task", "origin": "inferred", "kept": True, "data": {"label": "Sanitize", "duration": 0}}
        proc = self._base_process(task)
        with self.assertRaises(HTTPException) as ctx:
            validate_process(proc)
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("These tasks are missing durations: \"Sanitize\"", ctx.exception.detail)

    def test_min_greater_than_max_raises_error(self):
        task = {"id": "t1", "type": "task", "origin": "user", "data": {"label": "Cook", "duration_min": 15, "duration_max": 5}}
        proc = self._base_process(task)
        with self.assertRaises(HTTPException) as ctx:
            validate_process(proc)
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("cannot be greater than", ctx.exception.detail)

    def test_negative_duration_raises_error(self):
        task = {"id": "t1", "type": "task", "origin": "user", "data": {"label": "Cook", "duration": -5}}
        proc = self._base_process(task)
        with self.assertRaises(HTTPException) as ctx:
            validate_process(proc)
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("Duration must be greater than zero", ctx.exception.detail)

    def test_task_with_no_resource_is_valid(self):
        task = {"id": "t1", "type": "task", "origin": "user", "data": {"label": "Auto Step", "duration": 5}}
        proc = self._base_process(task)
        # Tasks with no resources are completely valid
        validate_process(proc)

    def test_blank_resource_name_raises_error(self):
        task = {"id": "t1", "type": "task", "origin": "user", "data": {"label": "Cook", "duration": 5}}
        proc = self._base_process(task, resources=[{"id": "r1", "name": "   ", "quantity": 1}])
        with self.assertRaises(HTTPException) as ctx:
            validate_process(proc)
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("Resource name cannot be blank", ctx.exception.detail)

    def test_negative_resource_quantity_raises_error(self):
        task = {"id": "t1", "type": "task", "origin": "user", "data": {"label": "Cook", "duration": 5}}
        proc = self._base_process(task, resources=[{"id": "r1", "name": "Chef", "quantity": -2}])
        with self.assertRaises(HTTPException) as ctx:
            validate_process(proc)
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("quantity must be an integer >= 1", ctx.exception.detail)

    def test_negative_arrival_rate_raises_error(self):
        task = {"id": "t1", "type": "task", "origin": "user", "data": {"label": "Cook", "duration": 5}}
        proc = self._base_process(task)
        with self.assertRaises(HTTPException) as ctx:
            _run_process(proc, {"arrival_rate": -1.5})
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("Arrival rate must be greater than zero", ctx.exception.detail)

    def test_zero_arrival_rate_raises_error(self):
        task = {"id": "t1", "type": "task", "origin": "user", "data": {"label": "Cook", "duration": 5}}
        proc = self._base_process(task)
        with self.assertRaises(HTTPException) as ctx:
            _run_process(proc, {"arrival_rate": 0})
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("Arrival rate must be greater than zero", ctx.exception.detail)

    def test_ai_generated_model_with_structural_nodes(self):
        proc = {
            "nodes": [
                {"id": "start", "type": "start-event", "origin": "structural", "data": {"label": "Start"}},
                {"id": "t_user", "type": "task", "origin": "user", "data": {"label": "Review", "duration": 5}},
                {"id": "gw_split", "type": "exclusive-gateway", "origin": "structural", "data": {"label": "Decision"}},
                {"id": "t_repair", "type": "task", "origin": "structural", "data": {"label": "Auto Merge Step", "duration": 0}},
                {"id": "end", "type": "end-event", "origin": "structural", "data": {"label": "End"}},
            ],
            "edges": [
                {"source": "start", "target": "t_user"},
                {"source": "t_user", "target": "gw_split"},
                {"source": "gw_split", "target": "t_repair"},
                {"source": "t_repair", "target": "end"},
            ],
            "resources": []
        }
        # Structural task with duration 0 and structural gateway/events must pass validation
        validate_process(proc)

    def test_a_user_task_no_resource_warning_and_runs(self):
        task = {"id": "t1", "type": "task", "origin": "user", "data": {"label": "User Task", "duration": 5}}
        proc = self._base_process(task)
        warnings = validate_process(proc)
        self.assertIn("User Task has no resource. That is fine if the customer does this step; otherwise assign staff or equipment so queues can form.", warnings)
        res = _run_process(proc, {"mode": "quick"})
        self.assertIn("User Task has no resource. That is fine if the customer does this step; otherwise assign staff or equipment so queues can form.", res.get("warnings", []))

    def test_b_inferred_task_no_resource_warning_and_runs(self):
        task = {"id": "t1", "type": "task", "origin": "inferred", "kept": True, "data": {"label": "AI Task", "duration": 5}}
        proc = self._base_process(task)
        warnings = validate_process(proc)
        self.assertIn("AI Task has no resource. That is fine if the customer does this step; otherwise assign staff or equipment so queues can form.", warnings)
        res = _run_process(proc, {"mode": "quick"})
        self.assertIn("AI Task has no resource. That is fine if the customer does this step; otherwise assign staff or equipment so queues can form.", res.get("warnings", []))

    def test_c_structural_task_no_resource_zero_duration_passes_no_warning(self):
        task = {"id": "t_struct", "type": "task", "origin": "structural", "data": {"label": "Auto Dummy", "duration": 0}}
        proc = self._base_process(task)
        warnings = validate_process(proc)
        self.assertEqual(len(warnings), 0)

    def test_e_task_referencing_missing_resource_rejected(self):
        task = {"id": "t1", "type": "task", "origin": "user", "data": {"label": "Special Task", "duration": 5, "resource": "MissingDoctor"}}
        proc = self._base_process(task, resources=[{"id": "Nurse", "name": "Nurse", "quantity": 1}])
        with self.assertRaises(HTTPException) as ctx:
            validate_process(proc)
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("Task 'Special Task' uses 'MissingDoctor', which isn't set up", ctx.exception.detail)

    def test_f_task_with_valid_resource_no_warning_runs_normally(self):
        task = {"id": "t1", "type": "task", "origin": "user", "data": {"label": "Staff Task", "duration": 5, "resource": "Nurse", "resources": {"Nurse": 1}}}
        proc = self._base_process(task, resources=[{"id": "Nurse", "name": "Nurse", "quantity": 1}])
        warnings = validate_process(proc)
        self.assertEqual(len(warnings), 0)
        res = _run_process(proc, {"mode": "quick"})
        self.assertEqual(len(res.get("warnings", [])), 0)

    def test_g_start_taskA_5min_res_taskB_10min_no_res_end_gives_15min_quick_mode(self):
        proc = {
            "nodes": [
                {"id": "start", "type": "start-event", "origin": "structural", "data": {"label": "Start"}},
                {"id": "tA", "type": "task", "origin": "user", "data": {"label": "Task A", "duration": 5, "resource": "Worker", "resources": {"Worker": 1}}},
                {"id": "tB", "type": "task", "origin": "user", "data": {"label": "Task B", "duration": 10}},
                {"id": "end", "type": "end-event", "origin": "structural", "data": {"label": "End"}},
            ],
            "edges": [
                {"source": "start", "target": "tA"},
                {"source": "tA", "target": "tB"},
                {"source": "tB", "target": "end"},
            ],
            "resources": [{"id": "Worker", "name": "Worker", "quantity": 1}]
        }
        res = _run_process(proc, {"mode": "quick"})
        self.assertEqual(res["time_in_system"]["avg"], 15.0)
        self.assertEqual(res["performance_metrics_kpi"]["avg_time_in_system"], 15.0)
        self.assertIn("Task B has no resource. That is fine if the customer does this step; otherwise assign staff or equipment so queues can form.", res.get("warnings", []))

    def test_customer_lane_step_runs_with_no_queue_and_no_cost(self):
        proc = {
            "nodes": [
                {"id": "start", "type": "start-event", "origin": "structural", "data": {"label": "Start"}},
                {"id": "t_cust", "type": "task", "lane": "Customer", "data": {"label": "Customer Selection", "duration": 8, "cost": 0}},
                {"id": "t_staff", "type": "task", "lane": "Cashier", "data": {"label": "Checkout", "duration": 4, "resource": "Cashier", "resources": {"Cashier": 1}}},
                {"id": "end", "type": "end-event", "origin": "structural", "data": {"label": "End"}},
            ],
            "edges": [
                {"source": "start", "target": "t_cust"},
                {"source": "t_cust", "target": "t_staff"},
                {"source": "t_staff", "target": "end"},
            ],
            "resources": [{"id": "Cashier", "name": "Cashier", "quantity": 1, "cost_per_hour": 30}]
        }
        res = _run_process(proc, {"mode": "quick"})
        self.assertEqual(res["time_in_system"]["avg"], 12.0)
        fin = res.get("financial_summary", {})
        res_costs = fin.get("resources", {})
        self.assertNotIn("Customer", res_costs)
        self.assertIn("Cashier", res_costs)

if __name__ == "__main__":
    unittest.main()

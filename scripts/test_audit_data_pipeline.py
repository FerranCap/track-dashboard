import unittest

import audit_data_pipeline as audit


class AuditDataPipelineTests(unittest.TestCase):
    def test_compare_detects_changed_output_and_versions_inputs(self):
        current = audit.compare('example', {'value': 1}, {'value': 1}, {'source': 1})
        stale = audit.compare('example', {'value': 1}, {'value': 2}, {'source': 2})
        self.assertEqual(current['status'], 'current')
        self.assertEqual(stale['status'], 'stale')
        self.assertNotEqual(current['inputVersion'], stale['inputVersion'])
        self.assertNotEqual(stale['actualVersion'], stale['expectedVersion'])

    def test_audit_reports_failure_and_continues(self):
        def audit_failed(_root):
            raise ValueError('bad source')

        def audit_next(_root):
            return {'stage': 'next', 'status': 'current'}

        result = audit.audit(stages=(audit_failed, audit_next))
        self.assertEqual(result[0]['status'], 'error')
        self.assertIn('bad source', result[0]['detail'])
        self.assertEqual(result[1]['status'], 'current')

    def test_upstream_stale_does_not_count_downstream_as_current(self):
        def trades(_root):
            return {'stage': 'trades', 'status': 'stale'}

        def capital(_root):
            return {'stage': 'capital', 'status': 'current'}

        result = audit.audit(stages=(trades, capital))
        self.assertEqual(result[1]['status'], 'blocked')
        self.assertEqual(result[1]['upstreamIssues'], ['trades'])


if __name__ == '__main__':
    unittest.main()

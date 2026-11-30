# Runs the unit tests of OEP's built-in LLM gateway package (workers/python/oep_gateway) with the standard library
# runner. Started as `python -I -B tests/python/run_gateway_tests.py` by tests/contract/llm-gateway-python.test.ts.
import os
import sys
import unittest

root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path[:0] = [os.path.join(root, 'workers', 'python'), os.path.join(root, 'tests', 'python')]
suite = unittest.defaultTestLoader.discover(os.path.join(root, 'tests', 'python', 'gateway'), top_level_dir=os.path.join(root, 'tests', 'python'))
result = unittest.TextTestRunner(verbosity=1).run(suite)
sys.exit(0 if result.wasSuccessful() else 1)

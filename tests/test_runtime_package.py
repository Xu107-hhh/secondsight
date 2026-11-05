import importlib.util
import unittest
from pathlib import Path


class RuntimePackageTests(unittest.TestCase):
    def checker(self):
        path = Path(__file__).resolve().parents[1] / 'scripts' / 'check_runtime.py'
        spec = importlib.util.spec_from_file_location('runtime_checker', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_local_import_missing_from_runtime_is_rejected(self):
        module = self.checker()
        errors = module.validate_files(
            {'server.py': b'from travel_rules import evaluate\n'},
            {'server.py', 'travel_rules.py'})
        self.assertIn('server.py: missing local module travel_rules.py', errors)

    def test_external_imports_are_not_treated_as_local_files(self):
        module = self.checker()
        errors = module.validate_files(
            {'server.py': b'import fastapi\nfrom travel_rules import evaluate\n',
             'travel_rules.py': b'def evaluate(): return {}\n'},
            {'server.py', 'travel_rules.py'})
        self.assertEqual(errors, [])

    def test_frontend_script_missing_from_runtime_is_rejected(self):
        module = self.checker()
        errors = module.validate_files({'web/index.html': b'<script src="journey.js"></script>'},
                                       {'web/index.html', 'web/journey.js'})
        self.assertIn('web/index.html: missing local script web/journey.js', errors)

    def test_archived_module_must_also_be_copied_into_container(self):
        module = self.checker()
        errors = module.validate_files(
            {'Dockerfile': b'FROM python:3.12\nCOPY server.py .\n',
             'server.py': b'import travel_rules\n', 'travel_rules.py': b''},
            {'Dockerfile', 'server.py', 'travel_rules.py'})
        self.assertIn('Dockerfile: missing COPY for travel_rules.py', errors)


if __name__ == '__main__':
    unittest.main()

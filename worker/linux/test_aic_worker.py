import tempfile
import unittest
from pathlib import Path

import aic_worker


class WorkerPolicyTests(unittest.TestCase):
    def test_project_containment_rejects_escape_and_parent_traversal(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "projects"
            root.mkdir()
            project = root / "demo"
            project.mkdir()
            outside = Path(temp) / "outside"
            outside.mkdir()
            self.assertEqual(aic_worker.resolve_project_path(str(project), str(root)), project.resolve())
            with self.assertRaises(ValueError):
                aic_worker.resolve_project_path(str(outside), str(root))
            with self.assertRaises(ValueError):
                aic_worker.resolve_project_path(str(project / ".." / "outside"), str(root))

    def test_project_symlink_escape_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "projects"
            project = root / "demo"
            root.mkdir()
            project.mkdir()
            outside = Path(temp) / "outside"
            outside.mkdir()
            try:
                (project / "escape").symlink_to(outside, target_is_directory=True)
            except (OSError, NotImplementedError):
                self.skipTest("Symlink creation is unavailable in this environment.")
            with self.assertRaises(ValueError):
                aic_worker.resolve_project_path(str(project), str(root))

    def test_secret_paths_and_git_metadata_are_masked(self):
        with tempfile.TemporaryDirectory() as temp:
            project = Path(temp)
            (project / ".env.local").write_text("TOKEN=secret", encoding="utf-8")
            (project / ".ssh").mkdir()
            (project / ".ssh" / "id_ed25519").write_text("private", encoding="utf-8")
            git = project / ".git"
            (git / "hooks").mkdir(parents=True)
            (git / "config").write_text("credential.helper=store", encoding="utf-8")
            masks = {path.relative_to(project).as_posix() for path, _ in aic_worker.secret_masks(project)}
            masks.update(path.relative_to(project).as_posix() for path in aic_worker.git_private_paths(project))
            self.assertTrue({".env.local", ".ssh", ".git/config", ".git/hooks"}.issubset(masks))

    def test_exact_command_allowlist_rejects_git_and_extra_arguments(self):
        aic_worker.validate_command("npm", ["run", "test"])
        with self.assertRaises(ValueError):
            aic_worker.validate_command("git", ["push"])
        with self.assertRaises(ValueError):
            aic_worker.validate_command("npm", ["run", "test", "--", "git push"])


if __name__ == "__main__":
    unittest.main()

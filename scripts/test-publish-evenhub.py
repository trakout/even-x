"""Offline shell integration checks; never use real credentials or upload."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


class PublishTest(unittest.TestCase):
    def test_upload_and_cleanup(self):
        cases = [("success", 0, "same", 0), ("auth", 2, "same", 2),
                 ("duplicate", 4, "same", 0), ("conflict", 4, "different", 1),
                 ("download-failure", 0, "same", 9)]
        for name, status, content, expected in cases:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                (root / "scripts").mkdir()
                (root / "frontend/node_modules/.bin").mkdir(parents=True)
                (root / "downloads").mkdir()
                (root / "bin").mkdir()
                script = root / "scripts/publish-evenhub.sh"
                shutil.copyfile(Path(__file__).with_name("publish-evenhub.sh"), script)
                gh = root / "bin/gh"
                gh.write_text('''#!/usr/bin/env bash
set -eu
if [[ $2 == view ]]; then printf 'v1.2.3\\n'; exit; fi
[[ $3 == v1.2.3 ]] || exit 99
while [[ $1 != --dir ]]; do shift; done
printf same > "$2/X-Gaze.ehpk"
if [[ $CASE == download-failure ]]; then exit 9; fi
''')
                cli = root / "frontend/node_modules/.bin/evenhub"
                cli.write_text('''#!/usr/bin/env bash
set -eu
[[ $PWD == */frontend ]] || exit 99
if [[ $1 == upload ]]; then
  test -s "$2"
  exit "$STATUS"
fi
[[ $1 == download && $2 == 1.2.3 ]] || exit 99
printf '%s' "$CONTENT" > "$4"
''')
                gh.chmod(0o700)
                cli.chmod(0o700)
                env = dict(os.environ, PATH=str(root / "bin") + os.pathsep + os.environ["PATH"],
                           TMPDIR=str(root / "downloads"), CASE=name, STATUS=str(status), CONTENT=content)
                result = subprocess.run(["bash", str(script)], cwd=root, env=env,
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode, expected, result.stderr)
                self.assertEqual(list((root / "downloads").iterdir()), [])


if __name__ == "__main__":
    unittest.main()

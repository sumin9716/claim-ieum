"""합성된 템플릿을 cfn-lint 로 검사한다 (무시 규칙은 infra/.cfnlintrc.yaml — W3005 만, 이유는 그 파일에)."""
import shutil
import subprocess

import pytest

from conftest import INFRA


@pytest.mark.skipif(shutil.which("cfn-lint") is None, reason="cfn-lint 없음 (pip install -r requirements-dev.txt)")
def test_cfn_lint_clean(default_synth):
    _, edge, main, assembly = default_synth
    for stack, region in ((main, "ap-northeast-2"), (edge, "us-east-1")):
        path = assembly.get_stack_by_name(stack.stack_name).template_full_path
        r = subprocess.run(["cfn-lint", path, "--regions", region], cwd=INFRA, capture_output=True, text=True)
        assert r.returncode == 0, r.stdout + r.stderr

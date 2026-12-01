import sys

import pytest

from scripts import prepare_synthea


@pytest.mark.parametrize("limit", ["0", "101", "-1"])
def test_invalid_limit_is_rejected_before_download_or_filesystem_changes(
    tmp_path, monkeypatch, limit
):
    monkeypatch.setattr(prepare_synthea, "ROOT", tmp_path)
    monkeypatch.setattr(sys, "argv", ["prepare_synthea", "--download", "--limit", limit])

    def unexpected_download(*args, **kwargs):
        pytest.fail("Invalid CLI input must not initiate a download.")

    monkeypatch.setattr(prepare_synthea, "urlopen", unexpected_download)
    with pytest.raises(SystemExit) as result:
        prepare_synthea.main()
    assert result.value.code == 2
    assert not (tmp_path / "data").exists()

from dataclasses import replace
from datetime import UTC, datetime

import pytest

from spawnr_worker.comment import render_comment
from spawnr_worker.store import PullRequestRow

ROW = PullRequestRow(
    id=1,
    project_id=1,
    repository="student/food",
    installation_id=7,
    number=3,
    before_sha="a" * 40,
    after_sha="b" * 40,
    status="ready",
    is_open=True,
    error=None,
    before_note="This PR started from an older commit.",
    before_url="http://before.localhost:8090",
    after_url="http://after.localhost:8090",
    github_comment_id=None,
    updated_at=datetime(2026, 12, 27, tzinfo=UTC),
)


def test_ready_shows_both_addresses_and_the_note() -> None:
    text = render_comment(ROW)
    assert "| Before | `aaaaaaa` | http://before.localhost:8090 |" in text
    assert "| After | `bbbbbbb` | http://after.localhost:8090 |" in text
    assert "This PR started from an older commit." in text
    assert "only work on the computer that runs Spawnr" in text


def test_the_local_hint_is_not_shown_for_a_real_domain() -> None:
    assert "only work on" not in render_comment(replace(ROW, after_url="https://a.example.com"))


def test_an_error_cannot_leave_its_code_block() -> None:
    text = render_comment(replace(ROW, status="failed", error="bad\n```\n@everyone"))
    assert "````text\nbad\n```\n@everyone\n````" in text


def test_only_a_build_of_this_repository_becomes_a_link() -> None:
    build = "https://github.com/student/food/actions/runs/5"
    assert f"[Open the build]({build})" in render_comment(
        replace(ROW, status="failed", error=f"The build failed: {build}")
    )
    other = build.replace("student", "stranger")
    assert "[Open" not in render_comment(replace(ROW, status="failed", error=other))


@pytest.mark.parametrize(
    "status", ["waiting", "building", "starting", "ready", "failed", "deleted"]
)
def test_no_status_judges_the_code(status: str) -> None:
    text = render_comment(replace(ROW, status=status)).lower()
    assert not [word for word in ("correct", "wrong", "passed", "safe to merge") if word in text]


def test_building_says_what_can_block_the_build() -> None:
    assert "merge conflicts" in render_comment(replace(ROW, status="building"))

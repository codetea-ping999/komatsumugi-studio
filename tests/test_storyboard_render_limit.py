"""An oversized storyboard must fail its own job, not exhaust the API's memory."""

from __future__ import annotations

import pytest

from generators.video.runtime import coerce_procedural_render_params


def test_longest_duration_offered_by_the_ui_is_accepted() -> None:
    params = coerce_procedural_render_params({"duration_seconds": 60})

    assert params["duration_seconds"] == 60


@pytest.mark.parametrize(
    "request_params",
    [
        {"duration_seconds": 99_999},
        {"num_frames": 1_000_000},
        {"width": 100_000, "height": 100_000},
    ],
)
def test_oversized_storyboard_is_rejected(request_params: dict[str, int]) -> None:
    with pytest.raises(ValueError, match="too large to render"):
        coerce_procedural_render_params(request_params)

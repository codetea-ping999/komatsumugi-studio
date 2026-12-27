from __future__ import annotations

import pytest

from core.prompting import plan_variation
from core.prompting.local_llm import LocalLlmError
from core.prompting.variation import LOOKS


def first(names: list[str]) -> str:
    return names[0]


def test_replaces_the_previous_look_and_a_conflicting_angle() -> None:
    plan = plan_variation("low angle view from below, a teapot, on a table", pick=first)
    assert plan.prompt == f"{LOOKS['twilight']}, a teapot, on a table"

    again = plan_variation(plan.prompt, avoid="morning", pick=first)
    assert again.look == "backlight"
    assert again.prompt == f"{LOOKS['backlight']}, a teapot, on a table"


@pytest.mark.parametrize("name", LOOKS)
def test_a_prompt_that_is_only_a_look_or_ends_with_one(name: str) -> None:
    assert LOOKS[name] not in plan_variation(LOOKS[name]).prompt
    assert plan_variation(f"a cat, {LOOKS[name]}").prompt.endswith(", a cat")


def test_language_model_picks_the_look_and_lora_strength() -> None:
    seen = []

    def ask(system: str, prompt: str) -> str:
        seen.append(system)
        return '{"look": "sidelight", "strength": 1.1}'

    plan = plan_variation("a cat", lora_scale=0.8, avoid="morning", ask=ask)
    assert (plan.look, plan.lora_scale, plan.used_helper) == ("sidelight", 0.88, True)
    assert "- morning" not in seen[0]
    # Raised to at most 1.2, but a stronger saved value is not cut.
    assert plan_variation("a cat", lora_scale=1.15, ask=ask).lora_scale == 1.2
    assert plan_variation("a cat", lora_scale=1.5, ask=ask).lora_scale == 1.5
    assert plan_variation("a cat", ask=ask).lora_scale is None


@pytest.mark.parametrize(
    "answer", ["no idea", '{"look": "morning"}', '{"look": "sidelight", "strength": 9}', None]
)
def test_an_unusable_answer_falls_back_to_a_random_pick(answer: str | None) -> None:
    def ask(system: str, prompt: str) -> str:
        if answer is None:
            raise LocalLlmError("down")
        return answer

    plan = plan_variation("a cat", lora_scale=0.8, avoid="morning", ask=ask, pick=first)
    assert (plan.look, plan.lora_scale, plan.used_helper) == ("twilight", 0.8, False)

from datetime import datetime, timedelta, timezone

from core.assets import Asset
from core.favorites import extract_words, summarize_favorites


def work(index: int, prompt: str, *, favorite: bool = False, model: str = "sdxl", **metadata):
    return Asset(
        id=f"asset-{index}",
        job_id=f"job-{index}",
        project_id=None,
        media_type="image",
        kind="output",
        title=prompt,
        prompt=prompt,
        model_id="",
        path=f"{index}.png",
        favorite=favorite,
        metadata={"model_id": model, **metadata},
        created_at=datetime(2026, 12, 1, tzinfo=timezone.utc) + timedelta(hours=index),
    )


def test_words_come_from_tags_and_from_japanese_and_english_sentences():
    assert extract_words("(masterpiece:1.2), Silver hair, <lora:x:0.7>") == {
        "masterpiece", "silver hair",
    }
    assert extract_words("夕焼けの港町、ネオン") == {"夕焼け", "港町", "ネオン"}
    assert extract_words("a quiet harbor at sunset with a boat") == {
        "quiet", "harbor", "sunset", "boat",
    }


def test_models_and_words_are_ranked_and_boilerplate_is_left_out():
    insights = summarize_favorites([
        work(1, "masterpiece, sunset, harbor", favorite=True),
        work(2, "masterpiece, sunset, forest", favorite=True),
        work(3, "masterpiece, neon city", favorite=True, model="flux"),
        work(4, "masterpiece, neon city street"),
        work(5, "masterpiece, robot"),
    ])
    assert (insights.favorite_total, insights.work_total) == (3, 5)
    assert [(row.name, row.favorites, row.works) for row in insights.models] == [
        ("sdxl", 2, 4), ("flux", 1, 1),
    ]
    assert [(row.name, row.favorites, row.works) for row in insights.words] == [("sunset", 2, 2)]
    assert [item.id for item in insights.prompts] == ["asset-3", "asset-2", "asset-1"]


def test_takes_of_one_prompt_count_once_and_a_liked_take_wins():
    insights = summarize_favorites([
        work(1, "sunset, harbor", favorite=True),
        work(2, "Sunset,  harbor", favorite=True),
        work(3, "sunset, harbor"),
    ])
    assert insights.words == []
    assert [item.id for item in insights.prompts] == ["asset-2"]


def test_speech_scripts_are_not_words_and_an_empty_library_is_fine():
    insights = summarize_favorites([
        work(index, f"hello {index}, welcome back", favorite=True, task_type="text-to-speech")
        for index in range(3)
    ])
    assert insights.words == [] and insights.prompts == []
    assert insights.models[0].favorites == 3
    assert summarize_favorites([]).favorite_total == 0

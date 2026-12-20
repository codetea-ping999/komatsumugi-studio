"""Single writer for the portrait study. Inference stays on the Studio queue."""

import json
import logging
import shutil
import threading
import uuid
from concurrent.futures import Future
from pathlib import Path
from queue import Queue, Empty
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

router = APIRouter(prefix="/portrait-loop")
log = logging.getLogger(__name__)


class Command(BaseModel):
    action: Literal["start", "pause", "resume"]
    names: list[str] = Field(default_factory=list, max_length=5)
    limit: int = Field(default=6, ge=1, le=24)


class PortraitLoop:
    def __init__(self, services, catalog: Path | None = None):
        self.services = services
        self.jobs = services.job_service
        self.path = services.job_repository.data_directory / "portrait-loop-v1.json"
        self.commands = Queue()
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self.run, daemon=True, name="portrait-loop")
        self.catalog = catalog
        self.sources = {}
        self.state = dict(
            active=False, names=[], history=[], count=0, limit=0, pending=None, error=""
        )

    def save(self):
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.state, ensure_ascii=False), encoding="utf8")
        tmp.replace(self.path)

    def load(self):
        if self.catalog is not None and self.catalog.is_file():
            for row in json.loads(self.catalog.read_text(encoding="utf8")):
                name = row["character"]
                if (
                    row.get("approved") is not True
                    or row["rating"] != "全年齢"
                    or name in self.sources
                ):
                    continue
                job = self.jobs.get_job(row["job_id"])
                if job and job.status == "succeeded" and job.media_type == "image":
                    adapter = job.request.params.get("lora_path")
                    if adapter and Path(adapter).is_file() and job.request.model_id == "noobai":
                        self.sources[name] = job.id
        if self.path.exists():
            self.state = json.loads(self.path.read_text(encoding="utf8"))
            # A restart may reconcile an already-submitted job, but never
            # starts another one without an explicit resume.
            self.state["active"] = False
            self.state.pop("best", None)
            if not 1 <= self.state.get("limit", 0) <= 24 or not self.state.get("source_jobs"):
                self.state.update(names=[], pending=None, count=0, limit=0, history=[])
            self.save()

    def control(self, cmd):
        s = self.state
        if cmd.action == "pause":
            s["active"] = False
        elif cmd.action == "start":
            if s["active"] or s["pending"]:
                raise ValueError("現在の制作を停止し、処理中の作品が完成するまでお待ちください。")
            if not cmd.names or not set(cmd.names) <= self.sources.keys():
                raise ValueError("制作する人物を選択してください。")
            project = self.services.project_repository.create(
                "連続制作・" + "、".join(cmd.names[:3])
            )
            s.update(
                names=list(dict.fromkeys(cmd.names)),
                active=True,
                count=0,
                limit=cmd.limit,
                project=project.id,
                source_jobs={name: self.sources[name] for name in cmd.names},
                history=[],
                error="",
            )
        else:
            if not s["names"] or (s["limit"] and s["count"] >= s["limit"]):
                raise ValueError("新しく制作を開始してください。")
            s.update(active=True, error="")
        self.save()

    def step(self):
        s = self.state
        if (not s["pending"] and not s["active"]) or (s["error"] and not s["active"]):
            return
        name = s["names"][s["count"] % len(s["names"])]
        if not s["pending"]:
            if shutil.disk_usage(self.path.parent).free < 5 * 1024**3:
                raise ValueError("空き容量が5GB未満のため停止しました。")
            s["pending"] = "job_" + uuid.uuid4().hex
            self.save()
        job = self.jobs.get_job(s["pending"])
        if job is None:
            if not s["active"]:
                s["pending"] = None
                self.save()
                return
            source_id = s["source_jobs"][name]
            if self.sources.get(name) != source_id:
                s["pending"] = None
                raise ValueError("採用作が変更されています。新しい制作として開始してください。")
            source = self.jobs.get_job(source_id)
            if source is None:
                s["pending"] = None
                raise ValueError("採用作の生成設定を読み込めません。")
            req = source.request.model_copy(
                update=dict(
                    params=dict(source.request.params, variation_count=1),
                    seed=int(s["pending"][4:11], 16),
                )
            )
            self.jobs.create_or_reuse_job(s["pending"], req, s["project"])
            return
        if job.status in ("failed", "cancelled"):
            s["pending"] = None
            raise ValueError("生成失敗または判定保留。ジョブ履歴を確認してください。")
        if job.status != "succeeded":
            return
        report = job.result.metadata.get("quality_report", {}) if job.result else {}
        s["pending"] = None
        if report.get("quality_score") is None or not job.result.outputs:
            raise ValueError("技術評価を取得できないため停止しました。")
        item = dict(
            name=name,
            job=job.id,
            score=report["quality_score"],
            scale=job.request.params.get("lora_scale"),
            change="人が採用した設定で別シード",
            image=job.result.outputs[0],
        )
        s["history"] = [item, *s["history"][:19]]
        s["count"] += 1
        if s["limit"] and s["count"] >= s["limit"]:
            s["active"] = False
        self.save()

    def run(self):
        import time

        try:
            self.load()
        except Exception:
            log.exception("Portrait settings unavailable")
            self.state["error"] = "作品集の読み込みに失敗しました。"
        due = 0
        while not self.stop.is_set():
            if time.monotonic() >= due:
                try:
                    self.step()
                except Exception as exc:
                    log.exception("Portrait study paused")
                    self.state.update(
                        active=False,
                        error=str(exc)
                        if isinstance(exc, ValueError)
                        else "制作を一時停止しました。ログを確認してください。",
                    )
                    try:
                        self.save()
                    except OSError:
                        log.exception("Could not persist pause")
                due = time.monotonic() + 4
            try:
                cmd, reply = self.commands.get(timeout=0.25)
            except Empty:
                continue
            if not reply.set_running_or_notify_cancel():
                continue
            try:
                if cmd:
                    self.control(cmd)
                reply.set_result(
                    json.loads(json.dumps(dict(self.state, available=list(self.sources))))
                )
            except Exception as exc:
                reply.set_exception(exc)


def dispatch(request, cmd=None):
    if (
        request.client is None
        or request.client.host not in {"127.0.0.1", "::1"}
        or request.url.hostname not in {"localhost", "127.0.0.1", "::1"}
    ):
        raise HTTPException(403, "この機能はローカル接続専用です。")
    loop = getattr(request.app.state, "portrait_loop", None)
    if not loop or not loop.thread.is_alive():
        raise HTTPException(503, "連続制作が起動していません。")
    reply = Future()
    loop.commands.put((cmd, reply))
    try:
        return reply.result(timeout=10)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    except TimeoutError as exc:
        reply.cancel()
        raise HTTPException(503, "処理中です。状態を再確認してください。") from exc


@router.get("")
def status(request: Request):
    return dispatch(request)


@router.post("")
def control(request: Request, cmd: Command):
    return dispatch(request, cmd)

"""Response schema and wire compatibility for iOS contract issue #486."""

from types import SimpleNamespace
from typing import get_args
from unittest import TestCase

from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

from apps.api.dependencies import get_job_service
from apps.api.routes.health import router as health_router
from apps.api.routes.jobs import CreateJobResponse, router as jobs_router
from core.jobs.statuses import JOB_STATUSES
from core.schemas import GenerationStatus


class ResponseContractTests(TestCase):
    def setUp(self) -> None:
        self.app = FastAPI()
        self.app.include_router(health_router)
        self.app.include_router(jobs_router)
        self.app.dependency_overrides[get_job_service] = lambda: SimpleNamespace(
            create_job=lambda request: SimpleNamespace(id="job_fixture", status="queued")
        )

    def test_create_job_response_wire_contract(self) -> None:
        with TestClient(self.app) as client:
            response = client.post(
                "/jobs", json={"media_type": "image", "model_id": "fixture", "prompt": "fixture"}
            )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json(), {"job_id": "job_fixture", "status": "queued"})

    def test_canonical_statuses_and_unknown_status(self) -> None:
        self.assertEqual(get_args(GenerationStatus), JOB_STATUSES)
        for value in get_args(GenerationStatus):
            with self.subTest(value=value):
                self.assertEqual(
                    CreateJobResponse(job_id="job_fixture", status=value).model_dump(),
                    {"job_id": "job_fixture", "status": value},
                )
        with self.assertRaises(ValidationError):
            CreateJobResponse.model_validate({"job_id": "job_fixture", "status": "unknown_fixture"})

    def test_health_response_wire_contract(self) -> None:
        with TestClient(self.app) as client:
            response = client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})

    def test_openapi_declares_closed_status_set_and_named_health_schema(self) -> None:
        with TestClient(self.app) as client:
            schema = client.get("/openapi.json").json()
        models = schema["components"]["schemas"]
        create_status = models["CreateJobResponse"]["properties"]["status"]
        self.assertEqual(set(create_status["enum"]), set(JOB_STATUSES))
        self.assertEqual(create_status["type"], "string")
        create_response = schema["paths"]["/jobs"]["post"]["responses"]["201"]
        self.assertEqual(
            create_response["content"]["application/json"]["schema"]["$ref"],
            "#/components/schemas/CreateJobResponse",
        )
        health_response = schema["paths"]["/health"]["get"]["responses"]["200"]
        self.assertEqual(
            health_response["content"]["application/json"]["schema"]["$ref"],
            "#/components/schemas/HealthResponse",
        )
        self.assertEqual(models["HealthResponse"]["properties"]["status"]["type"], "string")
        self.assertIn("status", models["HealthResponse"]["required"])

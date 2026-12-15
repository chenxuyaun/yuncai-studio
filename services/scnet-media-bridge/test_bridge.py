import base64
import json
import tempfile
import threading
import unittest
from unittest.mock import patch
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import scnet_worker
import run_cosmos3_i2v
from bridge import BridgeApp, BridgeError, Server, build_manifest


TOKEN = "test-token-that-is-long-enough-for-unit-tests"
PNG_BYTES = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
    "0000000b49444154789c636000020000050001a5f645400000000049454e44ae426082"
)


class FakeBackend:
    def __init__(self):
        self.jobs = {}
        self.downloads = {}
        self.submitted = []
        self.cancelled = []
        self.status_error = None
        self.submit_error = None
        self.recovered_job_id = None

    def submit(self, job_id, kind, manifest):
        slurm_id = str(120000 + len(self.submitted))
        self.submitted.append((job_id, kind, manifest))
        self.jobs[slurm_id] = {"status": "queued"}
        if self.submit_error:
            raise self.submit_error
        return slurm_id

    def status(self, job_id, slurm_job_id, kind):
        if self.status_error:
            raise self.status_error
        return self.jobs[slurm_job_id]

    def lookup(self, job_id, kind):
        if self.recovered_job_id:
            return self.recovered_job_id
        for seen_job_id, seen_kind, _ in self.submitted:
            if seen_job_id == job_id and seen_kind == kind:
                return "120000"
        return None

    def download(self, job_id, kind, filename):
        return self.downloads[(job_id, filename)]

    def cancel(self, slurm_job_id):
        self.cancelled.append(slurm_job_id)
        self.jobs[slurm_job_id] = {"status": "error", "error": "Slurm 作业已取消"}


class BridgeApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.backend = FakeBackend()
        self.app = BridgeApp(Path(self.temp.name) / "jobs.sqlite3", TOKEN, self.backend)
        self.server = Server(("127.0.0.1", 0), self.app)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.temp.cleanup()

    def request(self, method, path, body=None, token=TOKEN):
        data = None if body is None else json.dumps(body).encode("utf-8")
        headers = {}
        if data is not None:
            headers["Content-Type"] = "application/json"
        if token is not None:
            headers["X-Bridge-Token"] = token
        req = Request(self.base + path, data=data, headers=headers, method=method)
        try:
            with urlopen(req, timeout=5) as response:
                return response.status, response.headers, response.read()
        except HTTPError as error:
            return error.code, error.headers, error.read()

    def test_health_is_loopback_healthcheck_and_other_routes_require_token(self):
        status, _, raw = self.request("GET", "/health", token=None)
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(raw)["ok"])

        status, _, raw = self.request("GET", "/api/jobs", token="wrong")
        self.assertEqual(status, 401)
        self.assertIn("令牌无效", json.loads(raw)["error"]["message"])

    def test_image_job_matches_existing_bridge_async_contract(self):
        status, _, raw = self.request(
            "POST", "/v1/images/generations", {"prompt": "quiet Chengdu street", "size": "512x512"}
        )
        self.assertEqual(status, 504)
        job_id = json.loads(raw)["job_id"]
        self.assertEqual(len(job_id), 32)
        self.assertEqual(self.backend.submitted[0][1], "sd15_image")

        slurm_id = "120000"
        self.backend.jobs[slurm_id] = {"status": "done", "results": ["image.png"]}
        self.backend.downloads[(job_id, "image.png")] = PNG_BYTES
        status, _, raw = self.request("GET", f"/api/jobs/{job_id}")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)["status"], "done")
        self.assertEqual(json.loads(raw)["results"], ["image.png"])

        status, headers, raw = self.request("GET", f"/api/jobs/{job_id}/files/image.png")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get_content_type(), "image/png")
        self.assertEqual(raw, PNG_BYTES)

    def test_unpolled_completed_jobs_do_not_keep_queue_slots(self):
        first = self.app.submit("sd15_image", {"prompt": "first"})
        second = self.app.submit("sd15_image", {"prompt": "second"})
        self.backend.jobs[first.slurm_job_id]["status"] = "done"
        self.backend.jobs[second.slurm_job_id]["status"] = "done"

        third = self.app.submit("sd15_image", {"prompt": "third"})

        self.assertEqual(len(self.backend.submitted), 3)
        self.assertEqual(self.app.store.get(first.job_id).status, "done")
        self.assertEqual(self.app.store.get(second.job_id).status, "done")
        self.assertEqual(third.status, "queued")

    def test_unverified_capabilities_are_gated_without_submitting(self):
        self.app.enabled_kinds = {"handraw_inference"}

        status, _, raw = self.request("POST", "/v1/images/generations", {})
        self.assertEqual(status, 503)
        self.assertIn("尚未完成模型验证", json.loads(raw)["error"]["message"])
        self.assertEqual(self.backend.submitted, [])

        status, _, _ = self.request("POST", "/v1/videos/generations", {})
        self.assertEqual(status, 503)
        self.assertEqual(self.backend.submitted, [])

    def test_video_and_inference_inputs_are_validated_and_base64_preserved(self):
        data_url = "data:image/png;base64," + base64.b64encode(PNG_BYTES).decode("ascii")
        video = build_manifest("svd_xt_video", {"image": data_url, "prompt": "ignored by SVD"})
        self.assertEqual(video["input_image_ext"], "png")
        self.assertEqual(base64.b64decode(video["input_image_base64"]), PNG_BYTES)
        wan22 = build_manifest("wan22_i2v", {
            "image": data_url,
            "prompt": "让蒸汽缓慢向上飘动，固定镜头",
            "negative_prompt": "镜头抖动、缩放",
            "seed": 12345,
        })
        self.assertEqual(wan22["kind"], "wan22_i2v")
        self.assertEqual(wan22["prompt"], "让蒸汽缓慢向上飘动，固定镜头")
        self.assertEqual(wan22["negative_prompt"], "镜头抖动、缩放")
        self.assertEqual(wan22["seed"], 12345)
        self.assertEqual(base64.b64decode(wan22["input_image_base64"]), PNG_BYTES)
        cosmos3 = build_manifest("cosmos3_i2v", {
            "image": data_url,
            "prompt": "固定镜头，杯中蒸汽向上卷曲",
            "negative_prompt": "整体缩放",
            "seed": 314,
        })
        self.assertEqual(cosmos3["kind"], "cosmos3_i2v")
        self.assertEqual(cosmos3["prompt"], "固定镜头，杯中蒸汽向上卷曲")
        self.assertEqual(cosmos3["negative_prompt"], "整体缩放")
        self.assertEqual(cosmos3["seed"], 314)
        self.assertEqual(base64.b64decode(cosmos3["input_image_base64"]), PNG_BYTES)
        inference = build_manifest("handraw_inference", {"image": data_url})
        self.assertEqual(inference["kind"], "handraw_inference")

    def test_wan22_requires_a_prompt_and_valid_seed(self):
        data_url = "data:image/png;base64," + base64.b64encode(PNG_BYTES).decode("ascii")
        with self.assertRaises(BridgeError):
            build_manifest("wan22_i2v", {"image": data_url})
        with self.assertRaises(BridgeError):
            build_manifest("wan22_i2v", {"image": data_url, "prompt": "motion", "seed": -1})

    def test_wan22_route_is_distinct_and_gated(self):
        self.app.enabled_kinds = {"wan22_i2v"}
        data_url = "data:image/png;base64," + base64.b64encode(PNG_BYTES).decode("ascii")
        status, _, raw = self.request(
            "POST",
            "/v1/videos/wan22/generations",
            {"image": data_url, "prompt": "蒸汽向上飘", "negative_prompt": "缩放", "seed": 7},
        )
        self.assertEqual(status, 504)
        job_id = json.loads(raw)["job_id"]
        self.assertEqual(self.backend.submitted[0][1], "wan22_i2v")
        self.assertEqual(self.backend.submitted[0][2]["seed"], 7)
        self.assertEqual(len(job_id), 32)

    def test_unconfigured_bridge_does_not_implicitly_enable_wan22(self):
        self.assertNotIn("wan22_i2v", self.app.enabled_kinds)

    def test_cosmos3_route_is_experimental_and_gated_by_default(self):
        data_url = "data:image/png;base64," + base64.b64encode(PNG_BYTES).decode("ascii")
        payload = {
            "image": data_url,
            "prompt": "固定镜头，杯中蒸汽向上卷曲",
            "negative_prompt": "整体缩放",
            "seed": 314,
        }
        status, _, raw = self.request("POST", "/v1/videos/cosmos3/generations", payload)
        self.assertEqual(status, 503)
        self.assertEqual(self.backend.submitted, [])

        self.app.enabled_kinds = {"cosmos3_i2v"}
        status, _, raw = self.request("POST", "/v1/videos/cosmos3/generations", payload)
        self.assertEqual(status, 504)
        job_id = json.loads(raw)["job_id"]
        self.assertEqual(len(job_id), 32)
        self.assertEqual(self.backend.submitted[0][1], "cosmos3_i2v")
        self.assertEqual(self.backend.submitted[0][2]["seed"], 314)

    def test_cosmos3_requires_action_prompt_and_valid_seed(self):
        data_url = "data:image/png;base64," + base64.b64encode(PNG_BYTES).decode("ascii")
        with self.assertRaises(BridgeError):
            build_manifest("cosmos3_i2v", {"image": data_url})
        with self.assertRaises(BridgeError):
            build_manifest("cosmos3_i2v", {"image": data_url, "prompt": "steam", "seed": -1})

    def test_invalid_dimensions_and_image_data_are_rejected(self):
        with self.assertRaises(BridgeError):
            build_manifest("sd15_image", {"prompt": "test", "size": "513x512"})
        with self.assertRaises(BridgeError):
            build_manifest("svd_xt_video", {"image": "https://example.com/image.png"})
        with self.assertRaises(BridgeError):
            build_manifest("sd15_image", {"prompt": "test", "n": 2})

    def test_img2img_route_is_explicitly_not_implemented(self):
        status, _, raw = self.request("POST", "/v1/images/edits", {"prompt": "edit"})
        self.assertEqual(status, 501)
        self.assertIn("暂不支持图生图", json.loads(raw)["error"]["message"])

    def test_only_expected_result_name_is_downloadable(self):
        status, _, raw = self.request(
            "POST", "/v1/images/generations", {"prompt": "quiet Chengdu street"}
        )
        job_id = json.loads(raw)["job_id"]
        self.backend.jobs["120000"] = {"status": "done"}
        self.backend.downloads[(job_id, "../../etc/passwd")] = b"not used"
        status, _, _ = self.request("GET", f"/api/jobs/{job_id}/files/../../etc/passwd")
        self.assertNotEqual(status, 200)

    def test_temporary_slurm_query_failure_stays_pending(self):
        status, _, raw = self.request(
            "POST", "/v1/images/generations", {"prompt": "quiet Chengdu street"}
        )
        job_id = json.loads(raw)["job_id"]
        self.backend.status_error = BridgeError("temporary network timeout", 502)
        status, _, raw = self.request("GET", f"/api/jobs/{job_id}")
        self.assertEqual(status, 200)
        value = json.loads(raw)
        self.assertEqual(value["status"], "queued")
        self.assertIn("SCNet 暂时不可达", value["message"])

    def test_ambiguous_submit_is_recovered_without_resubmitting(self):
        self.backend.submit_error = BridgeError("SSH connection reset", 502)
        self.backend.recovered_job_id = "129876"
        job = self.app.submit("sd15_image", {"prompt": "test"})
        self.assertEqual(job.slurm_job_id, "129876")
        self.assertEqual(job.status, "queued")
        self.assertEqual(len(self.backend.submitted), 1)


class ScnetWorkerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.worker_dir = self.root / "worker"
        self.worker_dir.mkdir()
        self.jobs = self.root / "jobs"
        self.inputs = self.root / "inputs"
        self.outputs = self.root / "outputs"
        self.patches = [
            patch.object(scnet_worker, "ROOT", self.root),
            patch.object(scnet_worker, "WORKER", self.worker_dir),
            patch.object(scnet_worker, "JOBS", self.jobs),
            patch.object(scnet_worker, "INPUTS", self.inputs),
            patch.object(scnet_worker, "OUTPUTS", self.outputs),
        ]
        for item in self.patches:
            item.start()
        for name in scnet_worker.SCRIPT_NAMES.values():
            (self.worker_dir / name).write_text("#!/bin/bash\n", encoding="utf-8")

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.temp.cleanup()

    def test_submit_stages_manifest_and_uses_fixed_sbatch_arguments(self):
        job_id = "a" * 32
        image = base64.b64encode(PNG_BYTES).decode("ascii")
        payload = {
            "job_id": job_id,
            "kind": "svd_xt_video",
            "manifest": {
                "kind": "svd_xt_video",
                "input_image_ext": "png",
                "input_image_base64": image,
            },
        }
        with patch.object(scnet_worker, "_run", return_value="121234") as run:
            result = scnet_worker.submit(payload)
        self.assertEqual(result["slurm_job_id"], "121234")
        manifest = json.loads((self.jobs / job_id / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["slurm_job_id"], "121234")
        self.assertEqual(Path(manifest["input_image_path"]).read_bytes(), PNG_BYTES)
        args = run.call_args.args[0]
        self.assertEqual(args[0], "sbatch")
        self.assertIn(f"--job-name=yz-{job_id}", args)
        self.assertEqual(args[-2:], [str(self.worker_dir / "svd-xt-video.sbatch"), job_id])

    def test_wan22_submit_uses_fixed_worker_script_and_result_name(self):
        job_id = "e" * 32
        image = base64.b64encode(PNG_BYTES).decode("ascii")
        payload = {
            "job_id": job_id,
            "kind": "wan22_i2v",
            "manifest": {
                "kind": "wan22_i2v",
                "prompt": "蒸汽向上飘",
                "negative_prompt": "缩放",
                "seed": 7,
                "input_image_ext": "png",
                "input_image_base64": image,
            },
        }
        with patch.object(scnet_worker, "_run", return_value="121234") as run:
            result = scnet_worker.submit(payload)
        self.assertEqual(result["slurm_job_id"], "121234")
        manifest = json.loads((self.jobs / job_id / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["kind"], "wan22_i2v")
        self.assertEqual(manifest["seed"], 7)
        self.assertEqual(Path(manifest["input_image_path"]).read_bytes(), PNG_BYTES)
        args = run.call_args.args[0]
        self.assertEqual(args[-2:], [str(self.worker_dir / "wan22-i2v.sbatch"), job_id])

        (self.outputs / job_id / "video.mp4").write_bytes(b"valid-result-placeholder")
        with patch.object(
            scnet_worker,
            "_run",
            return_value="121234|COMPLETED|0:0|00:00:15|\n121234.batch|COMPLETED|0:0|00:00:15|8G",
        ):
            state = scnet_worker.status({"job_id": job_id, "kind": "wan22_i2v", "slurm_job_id": "121234"})
        self.assertEqual(state["status"], "done")
        self.assertEqual(state["results"], ["video.mp4"])

    def test_cosmos3_submit_uses_fixed_worker_script_and_result_name(self):
        job_id = "f" * 32
        image = base64.b64encode(PNG_BYTES).decode("ascii")
        payload = {
            "job_id": job_id,
            "kind": "cosmos3_i2v",
            "manifest": {
                "kind": "cosmos3_i2v",
                "prompt": "固定镜头，杯中蒸汽向上卷曲",
                "negative_prompt": "整体缩放",
                "seed": 314,
                "input_image_ext": "png",
                "input_image_base64": image,
            },
        }
        with patch.object(scnet_worker, "_run", return_value="121234") as run:
            result = scnet_worker.submit(payload)
        self.assertEqual(result["slurm_job_id"], "121234")
        manifest = json.loads((self.jobs / job_id / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["kind"], "cosmos3_i2v")
        self.assertEqual(manifest["seed"], 314)
        self.assertEqual(Path(manifest["input_image_path"]).read_bytes(), PNG_BYTES)
        args = run.call_args.args[0]
        self.assertEqual(args[-2:], [str(self.worker_dir / "cosmos3-i2v.sbatch"), job_id])

        (self.outputs / job_id / "video.mp4").write_bytes(b"valid-result-placeholder")
        with patch.object(
            scnet_worker,
            "_run",
            return_value="121234|COMPLETED|0:0|00:00:15|\n121234.batch|COMPLETED|0:0|00:00:15|8G",
        ):
            state = scnet_worker.status({"job_id": job_id, "kind": "cosmos3_i2v", "slurm_job_id": "121234"})
        self.assertEqual(state["status"], "done")
        self.assertEqual(state["results"], ["video.mp4"])

    def test_status_reports_complete_only_after_expected_file_exists(self):
        job_id = "b" * 32
        result = self.outputs / job_id / "image.png"
        result.parent.mkdir(parents=True)
        result.write_bytes(PNG_BYTES)
        with patch.object(
            scnet_worker,
            "_run",
            return_value="121234|COMPLETED|0:0|00:00:15|\n121234.batch|COMPLETED|0:0|00:00:15|8G",
        ):
            state = scnet_worker.status({"job_id": job_id, "kind": "sd15_image", "slurm_job_id": "121234"})
        self.assertEqual(state["status"], "done")
        self.assertEqual(state["results"], ["image.png"])
        self.assertEqual(state["max_rss"], "8G")

    def test_status_waits_for_output_after_slurm_completion(self):
        with patch.object(
            scnet_worker,
            "_run",
            return_value="121234|COMPLETED|0:0|00:00:15|\n121234.batch|COMPLETED|0:0|00:00:15|8G",
        ):
            state = scnet_worker.status({"job_id": "c" * 32, "kind": "sd15_image", "slurm_job_id": "121234"})
        self.assertEqual(state["status"], "running")

    def test_job_ids_and_download_names_are_confined(self):
        with self.assertRaises(ValueError):
            scnet_worker.submit({"job_id": "../../etc", "kind": "sd15_image", "manifest": {"kind": "sd15_image"}})
        with self.assertRaises(ValueError):
            scnet_worker.download({"job_id": "d" * 32, "kind": "sd15_image", "filename": "../../etc/passwd"})


class Cosmos3RunnerValidationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.jobs = self.root / "jobs"
        self.inputs = self.root / "inputs"
        self.outputs = self.root / "outputs"
        self.job_id = "9" * 32
        self.jobs.mkdir()
        self.inputs.mkdir()
        self.input_path = self.inputs / f"{self.job_id}.png"
        self.input_path.write_bytes(PNG_BYTES)
        self.output_dir = self.outputs / self.job_id
        self.manifest_path = self.jobs / self.job_id / "manifest.json"
        self.manifest_path.parent.mkdir()
        self.manifest_path.write_text(json.dumps({
            "kind": "cosmos3_i2v",
            "job_id": self.job_id,
            "input_image_path": str(self.input_path),
            "output_dir": str(self.output_dir),
            "prompt": "固定镜头，杯中蒸汽向上卷曲",
            "negative_prompt": "整体缩放",
            "seed": 314,
        }), encoding="utf-8")
        self.patches = [
            patch.object(run_cosmos3_i2v, "BASE", self.root),
            patch.object(run_cosmos3_i2v, "JOBS", self.jobs),
            patch.object(run_cosmos3_i2v, "INPUTS", self.inputs),
            patch.object(run_cosmos3_i2v, "OUTPUTS", self.outputs),
        ]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.temp.cleanup()

    def test_cosmos3_runner_accepts_only_private_job_paths(self):
        manifest, source, output = run_cosmos3_i2v._load_manifest(self.manifest_path)
        self.assertEqual(manifest["kind"], "cosmos3_i2v")
        self.assertEqual(source, self.input_path.resolve())
        self.assertEqual(output, self.output_dir.resolve() / "video.mp4")

        outside = self.root / "outside.json"
        outside.write_text(self.manifest_path.read_text(encoding="utf-8"), encoding="utf-8")
        with self.assertRaises(ValueError):
            run_cosmos3_i2v._load_manifest(outside)

    def test_cosmos3_runner_validates_motion_prompt_and_seed(self):
        manifest = json.loads(self.manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(
            run_cosmos3_i2v._validate_prompt(manifest),
            ("固定镜头，杯中蒸汽向上卷曲", "整体缩放", 314),
        )
        manifest["seed"] = -1
        with self.assertRaises(ValueError):
            run_cosmos3_i2v._validate_prompt(manifest)


if __name__ == "__main__":
    unittest.main()

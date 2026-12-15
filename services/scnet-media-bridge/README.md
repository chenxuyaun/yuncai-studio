# SCNet Media Bridge

This service is the lightweight control plane on server 124. It submits fixed image, video, and Handraw reverse-prompt jobs to SCNet Slurm. Model weights and results stay in the user's private NFS directory. It never runs model inference on 124 and binds only to `127.0.0.1`; connect from a trusted workstation with an SSH local forward.

After the service is deployed, open a terminal on the Yunzhang workstation and keep this tunnel running while using the bridge:

```powershell
ssh -N -L 18792:127.0.0.1:18792 124
```

Set Yunzhang's media bridge URL to `http://127.0.0.1:18792` and save the generated token in the app's credential-backed bridge settings. The tunnel can be closed with `Ctrl+C` when the bridge is not in use.

The image API implements the existing Yunzhang `BridgeProvider` contract:

- `POST /v1/images/generations` returns HTTP 504 with a `job_id` after Slurm accepts the job.
- `GET /api/jobs/{job_id}` reports queued, running, done, or error.
- `GET /api/jobs/{job_id}/files/{filename}` streams the verified output.
- `GET /health` is an unauthenticated loopback health check. Other routes require `X-Bridge-Token`.
- `POST /v1/images/edits` is intentionally not exposed yet; the current validated SD1.5 pipeline is text-to-image only.

Typed routes are available for:

- `POST /v1/videos/generations` — SVD-XT image-to-video preview. It requires an input image and ignores the optional prompt.
- `POST /v1/videos/wan22/generations` — Wan2.2 TI2V-5B image-to-video on a Hygon DCU. It uses the first frame and action prompt, and currently generates 49 frames at 24 fps (about 2 seconds).
- `POST /v1/videos/cosmos3/generations` — experimental Cosmos3 Nano I2V on one Hygon DCU. It uses the first frame and action prompt, and generates 121 frames at 832×480 / 24 fps (about 5 seconds). The generic bridge default keeps this route disabled; the current 124 service enables it after a full bridge smoke test. The sample still redraws fine line art and paper texture, so this route is not a high-fidelity default.
- `POST /v1/handraw/reverse-prompt` — Qwen3-VL + LoRA.

`SCNET_BRIDGE_ENABLED_KINDS` gates job submission; the deployment enables `handraw_inference,sd15_image,svd_xt_video,wan22_i2v,cosmos3_i2v`. SD1.5 text-to-image and SVD-XT 14-frame video have passed real Hygon Slurm inference and bridge API submit/status/download checks. Wan2.2 has completed real Hygon inference and the bridge returned its MP4; the first job exposed a validator size mismatch (the runtime encoded 1248×704 for a requested 1280×704), which is fixed. The sample has a stable frame and small local motion, but is not yet approved as a high-quality default. That run took about 350 seconds for inference and export, so use it when quality matters more than speed. Cosmos3's experimental bridge route passed a full bridge submit/status/MP4-download run as Slurm job `1248841` (121 frames, 832×480, 24 fps, 5:10, MaxRSS 6.1 GiB). Its focused steam sample has visible local motion and a mostly stable composition, but fine line art drifts. It is still not a high-fidelity default.

In Yunzhang, configure this bridge under Settings → Media Bridge and keep the SSH tunnel running. The video workspace's Wan2.2 action uses the current shot's keyframe and action prompt, restores its per-shot pending binding after restart, and saves a successfully rebound video project so Works can reopen it. The separate SVD-XT quick-preview action produces 14 frames at 7 fps (about 2 seconds, 1024×576); its prompt is retained as project metadata but does not steer generation.

## Security and operating limits

- The service accepts no shell command, remote path, Slurm option, model path, or output filename from the caller.
- The bridge token is read from a mode-0600 file; logs omit prompts and authorization headers.
- SSH and Slurm are invoked with fixed argument lists. User content is carried only in JSON manifests.
- Slurm chooses an eligible Hygon node for one-DCU jobs. Login nodes only stage files and submit/query/cancel jobs.
- The initial service caps active jobs at two. SCNet's scheduler remains the authority on account and partition quotas.
- The private NFS output retention policy and model artifact hashes are documented in `docs/SCNET-COMPUTE-INTEGRATION-2026-11-25.md`.

Run the deterministic HTTP-contract tests with:

```powershell
python -m unittest discover -s services/scnet-media-bridge -p "test_*.py" -v
```

The systemd unit runs only after the enabled backend routes pass real Slurm and SSH-tunnel checks. Keep `SCNET_BRIDGE_ENABLED_KINDS` limited to backends with completed model smoke tests. Do not expose this loopback service through Nginx or a public firewall port.

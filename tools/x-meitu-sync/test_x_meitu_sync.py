import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import x_meitu_sync_server as srv


class XMeituSyncTests(unittest.TestCase):
    def test_upgrade_x_image_url_prefers_orig(self):
        cands = srv.upgrade_x_image_url("https://pbs.twimg.com/media/AbCdEf123?format=jpg&name=small")
        self.assertIn("name=orig", cands[0])
        self.assertIn("name=large", cands[1])

    def test_extract_prompt_from_tweet_handles_with_and_without_prompt(self):
        with_prompt = "Prompt: cinematic portrait of a cyberpunk samurai, neon rim lighting --ar 3:4"
        self.assertIn("cyberpunk samurai", srv.extract_prompt_from_tweet(with_prompt) or "")
        without_prompt = "今天画的一张新图，好喜欢这个光影"
        self.assertIsNone(srv.extract_prompt_from_tweet(without_prompt))

    def test_sync_x_post_handles_no_prompt_with_vision_and_graceful_fallback(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_bytes = b"\x89PNG\r\n\x1a\n" + b"0" * 512
            with mock.patch.object(srv, "download_image", return_value=(fake_bytes, "png")):
                # 1. 有原帖提示词
                res1 = srv.sync_x_post_to_meitu(
                    root,
                    {
                        "images": ["https://pbs.twimg.com/media/WithPrompt1?format=png&name=small"],
                        "title": "",
                        "notes": "Prompt: crimson gold fantasy armor, dark background --ar 3:4",
                        "author": "ArtistA",
                        "sourceUrl": "https://x.com/a/status/1",
                    },
                )
                self.assertEqual(res1["promptMode"], "tweet-prompt")
                self.assertIn("自带提示词", res1["entries"][0]["tags"])

                # 2. 无原帖提示词 + 视觉模型反推
                with mock.patch.object(
                    srv,
                    "reverse_prompt_with_vision",
                    return_value={
                        "title": "冷蓝星辉少女",
                        "category": "冷色",
                        "prompt": "ethereal anime portrait, ice blue rim light",
                        "promptZh": "冰蓝轮廓光人像",
                        "tags": ["冰蓝", "轮廓光"],
                    },
                ):
                    res2 = srv.sync_x_post_to_meitu(
                        root,
                        {
                            "images": ["https://pbs.twimg.com/media/NoPrompt2?format=png&name=small"],
                            "notes": "随手涂一张",
                            "author": "ArtistB",
                            "sourceUrl": "https://x.com/b/status/2",
                        },
                    )
                    self.assertEqual(res2["promptMode"], "ai-vision")
                    self.assertEqual(res2["entries"][0]["category"], "冷色")
                    self.assertIn("AI反推提示词", res2["entries"][0]["tags"])

                # 3. 无原帖提示词且未配置视觉 Key：优雅降级为纯图风格参考
                with mock.patch.object(srv, "reverse_prompt_with_vision", return_value=None):
                    res3 = srv.sync_x_post_to_meitu(
                        root,
                        {
                            "images": ["https://pbs.twimg.com/media/PureImg3?format=png&name=small"],
                            "notes": "早安",
                            "author": "ArtistC",
                            "sourceUrl": "https://x.com/c/status/3",
                        },
                    )
                    self.assertEqual(res3["promptMode"], "image-only")
                    self.assertIn("纯图风格参考", res3["entries"][0]["tags"])

            store = json.loads((root / "image-inspirations.json").read_text(encoding="utf-8"))
            self.assertEqual(len(store["items"]), 3)


if __name__ == "__main__":
    unittest.main()

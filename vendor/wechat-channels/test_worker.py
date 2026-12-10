import asyncio
import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, call, patch

import worker


class BrowserSelectionTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.system = root / "account" / "chrome-profile"
        # Exercise a noncanonical path even on hosts without macOS /var aliases.
        parent = root / "resources"
        parent.mkdir()
        self.bundle = parent / ".." / "channels-browser"
        executable = "chrome.exe" if sys.platform == "win32" else "Chromium.app/Contents/MacOS/Chromium"
        self.binary = self.bundle / executable
        self.binary.parent.mkdir(parents=True)
        self.binary.write_bytes(b"test binary")
        self.manifest = {
            "executable": executable, "version": "157.0.8.78",
            "sha256": hashlib.sha256(self.binary.read_bytes()).hexdigest(),
        }
        self.write_manifest()
        resources = patch.object(worker, "bundled_resources", return_value=self.bundle)
        resources.start()
        self.addCleanup(resources.stop)
        self.launch = AsyncMock(side_effect=self.create_context)
        self.driver = SimpleNamespace(chromium=SimpleNamespace(launch_persistent_context=self.launch))

    def write_manifest(self):
        (self.bundle / "browser.json").write_text(json.dumps(self.manifest), encoding="utf-8")

    def create_context(self, profile, **_):
        Path(profile).mkdir(parents=True, exist_ok=True)
        return SimpleNamespace(close=AsyncMock())

    async def test_every_job_uses_bundled_browser_without_touching_the_legacy_profile(self):
        self.system.mkdir(parents=True)
        old_state = self.system / "Local State"
        old_state.write_text("original session", encoding="utf-8")
        dedicated = self.system.with_name("chromium-profile")
        for directory, headless in ((self.system, False), (dedicated, True)):
            self.launch.reset_mock()
            await worker.launch_chrome(self.driver, directory, headless=headless)
            self.launch.assert_awaited_once_with(
                str(dedicated), executable_path=str(self.binary.resolve()), headless=headless,
                no_viewport=True, chromium_sandbox=True)
            self.assertEqual((dedicated / ".ai-laike-browser-version").read_text(), self.manifest["version"])
            self.assertEqual(old_state.read_text(), "original session")

    async def test_busy_account_and_missing_component_never_use_a_system_browser(self):
        for reason, code in [
            ("<process did exit: exitCode=21, signal=null>", "PROFILE_BUSY"),
            ("Failed to create ProcessSingleton", "PROFILE_BUSY"),
            ("DevToolsActivePort file not found", "BROWSER_START_FAILED"),
            ("access denied", "BROWSER_START_FAILED"),
        ]:
            with self.subTest(reason=reason):
                self.launch.reset_mock()
                self.launch.side_effect = worker.BrowserError(reason)
                with self.assertRaises(worker.JobError) as raised:
                    await worker.launch_chrome(self.driver, self.system, headless=False)
                self.assertEqual(raised.exception.code, code)
                self.assertEqual(self.launch.await_count, 1)
                self.assertTrue(self.binary.samefile(self.launch.await_args.kwargs["executable_path"]))
        self.binary.unlink()
        self.launch.reset_mock()
        with self.assertRaises(worker.JobError) as raised:
            await worker.launch_chrome(self.driver, self.system, headless=False)
        self.assertEqual(raised.exception.code, "BROWSER_COMPONENT_UNAVAILABLE")
        self.launch.assert_not_awaited()

    async def test_dedicated_profile_rejects_downgrade_without_switching_browser(self):
        profile = worker.chromium_profile(self.system)
        profile.mkdir(parents=True)
        (profile / "Local State").touch()
        for stamp in (".ai-laike-browser-version", "Last Version"):
            with self.subTest(stamp=stamp):
                file = profile / stamp
                file.write_text("158.0.0.1", encoding="utf-8")
                with self.assertRaises(worker.JobError) as raised:
                    await worker.launch_chrome(self.driver, self.system, headless=True)
                self.assertEqual(raised.exception.code, "BROWSER_PROFILE_NEWER")
                self.launch.assert_not_awaited()
                file.unlink()
        (profile / ".ai-laike-browser-version").write_text("156.0.0.1", encoding="utf-8")
        await worker.launch_chrome(self.driver, self.system, headless=True)
        self.assertEqual((profile / ".ai-laike-browser-version").read_text(), self.manifest["version"])

    def test_unusable_browser_component_never_selects_another_executable(self):
        for key, value in (("sha256", "invalid"), ("executable", "../chrome.exe"), ("version", "invalid")):
            with self.subTest(key=key), patch.dict(self.manifest, {key: value}):
                self.write_manifest()
                with self.assertRaises(worker.JobError) as raised:
                    worker.bundled_binary()
                self.assertEqual(raised.exception.code, "BROWSER_COMPONENT_UNAVAILABLE")
        (self.bundle / "browser.json").unlink()
        with self.assertRaises(worker.JobError) as raised:
            worker.bundled_binary()
        self.assertEqual(raised.exception.code, "BROWSER_COMPONENT_UNAVAILABLE")


class PublishCopyTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.video = worker.ChromeVideo("首行", "file.mp4", [], 0, "unused")
        self.video.wait_for_realtime_verification = AsyncMock()
        self.video._dismiss_switch_account_dialog = AsyncMock()
        self.page = Mock()
        self.page.keyboard = AsyncMock()
        self.page.locator.return_value.click = AsyncMock()
        self.page.wait_for_timeout = AsyncMock()

    async def test_description_precedes_native_topics(self):
        self.video.desc = " 补充正文 "
        self.video.tags = ["#话题1", "", None, "话题2"]
        await self.video.prepare_video_for_publish(self.page)
        self.assertEqual(self.page.keyboard.mock_calls, [
            call.type("首行"), call.press("Enter"), call.type(" 补充正文 "), call.press("Enter"),
            call.type("#话题1"), call.press("Space"), call.type("#话题2"), call.press("Space"),
        ])

    async def test_topics_follow_title_when_description_is_blank(self):
        self.video.tags = ["话题1"]
        for desc in ("", "   "):
            with self.subTest(desc=desc):
                self.video.desc = desc
                self.page.keyboard.reset_mock()
                await self.video.prepare_video_for_publish(self.page)
                self.assertEqual(self.page.keyboard.mock_calls, [
                    call.type("首行"), call.press("Enter"), call.type("#话题1"), call.press("Space"),
                ])

    async def test_description_ends_without_newline_when_no_valid_topics(self):
        self.video.desc = "补充正文"
        for tags in ([], ["#", "", None]):
            with self.subTest(tags=tags):
                self.video.tags = tags
                self.page.keyboard.reset_mock()
                await self.video.prepare_video_for_publish(self.page)
                self.assertEqual(self.page.keyboard.mock_calls, [
                    call.type("首行"), call.press("Enter"), call.type("补充正文"),
                ])

    async def test_obstructed_editor_is_retried_before_typing(self):
        self.page.locator.return_value.click.side_effect = [worker.BrowserTimeout("遮挡"), None]
        self.page.attach_mock(self.video.wait_for_realtime_verification, "verify")
        self.page.attach_mock(self.video._dismiss_switch_account_dialog, "dismiss")
        await self.video.prepare_video_for_publish(self.page)
        self.assertEqual(self.page.mock_calls, [
            call.verify(self.page), call.locator("div.input-editor"), call.locator().click(timeout=5000),
            call.dismiss(self.page), call.wait_for_timeout(500), call.locator().click(timeout=5000),
            call.keyboard.type("首行"),
        ])


class WorkerTests(unittest.IsolatedAsyncioTestCase):
    async def test_window_is_reported_before_a_failed_or_stalled_navigation(self):
        for error, code in ((worker.BrowserError("unreachable"), "LOGIN_PAGE_UNAVAILABLE"),
                            (worker.BrowserTimeout("late"), "PAGE_TIMEOUT")):
            with self.subTest(code=code), patch.object(worker, "emit") as emitted:
                async def navigate(*args, **kwargs):
                    emitted.assert_called_once_with("opened")
                    raise error
                page = SimpleNamespace(goto=navigate, is_closed=lambda: False)
                with self.assertRaises(worker.JobError) as failure:
                    await worker.perform_action(SimpleNamespace(pages=[page]), {"action": "login"}, asyncio.Queue())
                self.assertEqual(failure.exception.code, code)


    def test_account_intervention_errors(self):
        worker.current_platform = "channels"
        for error, code, expected_snippet in [
            (RuntimeError("视频号 cookie 已失效（被跳转到登录页），请重新扫码登录后再发布"), "LOGIN_REQUIRED", "视频号登录状态已失效"),
            (RuntimeError("cookie文件已失效"), "LOGIN_REQUIRED", "视频号登录状态已失效"),
            (TimeoutError("等待视频号管理员实名验证超时"), "VERIFICATION_REQUIRED", "等待视频号管理员实名验证超时"),
            (TimeoutError("上传超时超过 3600 秒"), "VIDEO_UPLOAD_TIMEOUT", "视频号视频上传超时"),
            (RuntimeError("视频上传连续失败 3 次"), "VIDEO_UPLOAD_FAILED", "视频号视频上传失败"),
        ]:
            with patch.object(worker, "emit") as emit:
                worker.report_error(error)
                emit.assert_called_once()
                args, kwargs = emit.call_args
                self.assertEqual(args, ("error",))
                self.assertEqual(kwargs["code"], code)
                self.assertIn(expected_snippet, kwargs["message"])
        worker.current_platform = "douyin"
        with patch.object(worker, "emit") as emit:
            worker.report_error(Exception("unexpected internal error"))
            emit.assert_called_once_with("error", code="EXECUTION_FAILED", message="无法完成抖音浏览器操作，请稍后重试")
        worker.current_platform = "channels"

    def test_publishing_requires_verified_matching_finder(self):
        result = {"status": "logged_in", "id": "fixture"}
        worker.require_account(result, "fixture")
        for value, code in [
            (result, "ACCOUNT_MISMATCH"),
            ({"status": "logged_out"}, "LOGIN_REQUIRED"),
            ({"status": "unknown"}, "EXECUTION_FAILED"),
        ]:
            with self.assertRaises(worker.JobError) as raised:
                worker.require_account(value, "different")
            self.assertEqual(raised.exception.code, code)
            self.assertEqual(raised.exception.stage, "preflight")

    async def test_submit_requires_host_acknowledgment(self):
        uploader = worker.ChromeVideo("示例", "file.mp4", [], 0, "unused")
        uploader.account_probe = "()=>({})"
        uploader.expected_account = "fixture"
        uploader.commands = asyncio.Queue()
        for value in [False, True]:
            uploader.commands.put_nowait({"ok": value})
        page = object()
        with patch.object(worker, "read_account", AsyncMock(return_value={"status": "logged_in", "id": "fixture"})), patch.object(worker, "emit") as emit, patch.object(worker.TencentVideo, "submit_publish", new_callable=AsyncMock) as submit:
            with self.assertRaises(RuntimeError):
                await uploader.submit_publish(page)
            submit.assert_not_awaited()
            await uploader.submit_publish(page)
            submit.assert_awaited_once_with(page)
            emit.assert_called_with("beforeSubmit")

    async def test_no_submission_after_user_switches_chrome_account(self):
        uploader = worker.ChromeVideo("示例", "file.mp4", [], 0, "unused")
        uploader.expected_account, uploader.account_probe = "fixture", "()=>({})"
        with patch.object(worker, "read_account", AsyncMock(return_value={"status": "logged_in", "id": "other"})), patch.object(worker, "emit") as emit:
            with self.assertRaises(worker.JobError) as failure:
                await uploader.submit_publish(object())
            self.assertEqual(failure.exception.stage, "beforeSubmit")
            emit.assert_not_called()

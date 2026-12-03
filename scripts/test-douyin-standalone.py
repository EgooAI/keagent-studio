"""Exercise the actual standalone publisher against isolated local platform responses."""
import os
import asyncio
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "vendor/wechat-channels"))
from playwright.async_api import async_playwright
import douyin_publish as dy
import worker

FORM = """
<input type=file accept=video/mp4><input placeholder="填写作品标题">
<div class="zone-container" contenteditable="true"></div><span>重新上传</span>
<div class="cover-box"><img><button onclick="document.querySelector('.dy-creator-content-modal').hidden=false">编辑封面</button></div>
<div hidden class="dy-creator-content-modal"><button>设置竖封面</button>
<input type=file class="semi-upload-hidden-input" onchange="window.cover=this.files[0].name">
<button onclick="this.parentElement.remove()">完成</button></div>
<label><input type="radio" name="mode" checked>立即发布</label>
<label class="radio_schedule"><input id="scheduled" type="radio" name="mode">定时发布</label>
<input id="date" class="semi-input" placeholder="日期和时间">
<label><input id="label" type=checkbox>内容由AI生成</label>
<button onclick="send()">发布</button>
<script>
function send() {
 const body={item:{common:{timing:scheduled.checked?Date.parse(date.value.replace(' ','T')+'+08:00')/1000:0}},
 cover:window.cover, title:document.querySelector('[placeholder*=作品标题]').value,
 caption:document.querySelector('[contenteditable]').innerText, ai:document.querySelector('#label').checked};
 fetch('/web/api/media/aweme/create_v2/',{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'}});
}
</script>
"""


class StandaloneTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.pw = await async_playwright().start()
        self.addAsyncCleanup(self.pw.stop)
        self.ctx = await worker.launch_chrome(self.pw, Path(self.temp.name) / "chrome-profile", headless=True)
        self.addAsyncCleanup(self.ctx.close)
        self.posts = []
        self.mode = "normal"
        self.steps = []

        async def mock_platform(route):
            url = route.request.url
            if url == dy.CREATE:
                self.posts.append(route.request.post_data_json)
                if self.mode == "sms_receipt" and len(self.posts) == 1:
                    return await route.fulfill(json={"status_code":1,"status_msg":"请完成短信验证"})
                if self.mode == "lost":
                    return await route.fulfill(status=502, body="connection lost")
                if self.mode == "reject":
                    return await route.fulfill(json={"status_code": 1})
                return await route.fulfill(json={"status_code": 0, "item_id": 7987654321098765432})
            if url.endswith("/aweme/v1/creator/user/info/"):
                return await route.fulfill(json={"status_code":0, "user_profile":{"unique_id":"test-id","nick_name":"fixture"}})
            if url.startswith(dy.HOME + "/"):
                html = FORM if url.endswith("/upload") else "<body>创作者中心</body>"
                if self.mode == "sms_login" and not url.endswith("/upload"):
                    html += '<dialog open>请完成短信验证</dialog><script>setTimeout(()=>document.querySelector("dialog").remove(),1200)</script>'
                if self.mode == "sms_receipt" and url.endswith("/upload"):
                    html = html.replace("onclick=\"send()\"", "onclick=\"window.clicks=(window.clicks||0)+1;send()\"")
                    html = html.replace("headers:{'Content-Type':'application/json'}});", """headers:{'Content-Type':'application/json'}})
                    .then(r=>r.json()).then(r=>{
                        if(!r.status_code) return;
                        const otp=document.createElement('input'); otp.autocomplete='one-time-code';
                        document.body.append(otp); setTimeout(()=>{otp.remove();send()},1200);
                    });""")
                if self.mode == "mention_wrapper" and url.endswith("/upload"):
                    html = html.replace('<input placeholder="填写作品标题">',
                        '<div class="publish-mention-wrapper-example"><input placeholder="填写作品标题">')
                    html = html.replace('<span>重新上传</span>', '</div><span>重新上传</span>')
                if url.endswith("/upload") and self.mode in ("tour", "blocked"):
                    overlay = "shepherd-element" if self.mode == "tour" else "blocking-dialog"
                    html = html.replace('onclick="this.parentElement.remove()"',
                        f'''onclick="this.parentElement.remove();const layer=document.createElement('div');
                        layer.className='{overlay}';layer.style='position:fixed;inset:0;z-index:99';document.body.append(layer)"''')
                if self.mode == "wrong_time":
                    html = html.replace("timing:scheduled.checked", "timing:false")
                if self.mode == "retained_schedule":
                    html = html.replace('id="scheduled"', 'id="scheduled" checked').replace('id="date"', 'id="date" value="2030-01-01 10:00"')
                if self.mode == "unexpected_timing":
                    html = html.replace(':0}},', ':1893463200}},')
                if self.mode in ("missing_caption", "missing_topic"):
                    value = "" if self.mode == "missing_caption" else "客厅采光"
                    html = html.replace("this.parentElement.remove()", f"document.querySelector('[contenteditable]').textContent='{value}';this.parentElement.remove()")
                return await route.fulfill(content_type="text/html; charset=utf-8", body=html)
            await route.abort()

        await self.ctx.route("**/*", mock_platform)
        self.events = []
        self.commands = asyncio.Queue()

    async def run_publish(self, **fields):
        video = Path(self.temp.name) / "test.mp4"
        cover = Path(self.temp.name) / "cover.jpg"
        video.touch()
        cover.touch()
        job = {"action":"publish", "interactive":self.mode == "sms_receipt",
               "expectedAccountId":"test-id", "videoPath":str(video),
               "coverPath":str(cover), "input":{"title":"客厅", "description":"客厅采光", "hashtags":["房源"], **fields}}
        def emit(event, **fields):
            self.events.append(event)
            if event == "step":
                self.steps.append(fields["step"])
            if event == "beforeSubmit" and self.mode != "ack_timeout":
                self.commands.put_nowait({"ok":True})
        return await dy.perform(self.ctx,job,self.commands,emit)

    async def test_immediate(self):
        result = await self.run_publish()
        self.assertEqual(result["externalId"], "7987654321098765432")
        self.assertEqual(len(self.posts), 1)
        body = self.posts[0]
        self.assertFalse(body["ai"])
        self.assertEqual(body["cover"], "cover.jpg")
        self.assertEqual(body["title"], "客厅")
        self.assertIn("#房源", body["caption"])
        self.assertEqual(self.events.count("beforeSubmit"), 1)

    async def test_schedule(self):
        timestamp = 1893488400
        await self.run_publish(scheduledAt=timestamp)
        self.assertEqual([b["item"]["common"]["timing"] for b in self.posts], [timestamp])

    async def test_lost_receipt(self):
        self.mode = "lost"
        with self.assertRaises((ValueError, dy.DouyinError)):
            await self.run_publish()
        self.assertEqual(len(self.posts), 1)
        self.assertEqual(self.events.count("beforeSubmit"), 1)

    async def test_platform_rejection(self):
        self.mode = "reject"
        with self.assertRaisesRegex(dy.DouyinError, "PLATFORM_REJECTED"):
            await self.run_publish()
        self.assertEqual(len(self.posts), 1)

    async def test_wrong_schedule_blocked_before_network(self):
        self.mode = "wrong_time"
        with self.assertRaisesRegex(dy.DouyinError, "SCHEDULE_TIME_MISMATCH"):
            await self.run_publish(scheduledAt=1893488400)
        self.assertFalse(self.posts)

    async def test_wrong_account(self):
        with self.assertRaisesRegex(dy.DouyinError, "ACCOUNT_MISMATCH"):
            await dy.perform(self.ctx, {"action":"check","expectedAccountId":"other"}, self.commands, lambda *a,**kw: None)
        self.assertEqual(self.posts, [])

    async def test_tour_above_publish_button(self):
        self.mode = "tour"
        await self.run_publish()
        self.assertEqual(len(self.posts), 1)

    async def test_blocked_button_stops_before_submission(self):
        self.mode = "blocked"
        with self.assertRaisesRegex(dy.DouyinError, "PUBLISH_BUTTON_BLOCKED"):
            await self.run_publish()
        self.assertNotIn("beforeSubmit", self.events)
        self.assertEqual(self.posts, [])

    async def test_immediate_resets_stale_schedule(self):
        self.mode = "retained_schedule"
        await self.run_publish()
        self.assertEqual([p["item"]["common"]["timing"] for p in self.posts], [0])

    async def test_immediate_blocks_unexpected_wire_timing(self):
        self.mode = "unexpected_timing"
        with self.assertRaisesRegex(dy.DouyinError, "SCHEDULE_TIME_MISMATCH"):
            await self.run_publish()
        self.assertFalse(self.posts)

    async def assert_missing_text_stops_before_ack(self, mode):
        self.mode = mode
        with self.assertRaisesRegex(dy.DouyinError, "PUBLISH_TEXT_MISMATCH"):
            await self.run_publish()
        self.assertNotIn("beforeSubmit", self.events)
        self.assertFalse(self.posts)

    async def test_missing_caption(self):
        await self.assert_missing_text_stops_before_ack("missing_caption")

    async def test_missing_topic(self):
        await self.assert_missing_text_stops_before_ack("missing_topic")

    async def test_hint_cleanup_preserves_title_and_caption_container(self):
        self.mode = "mention_wrapper"
        title, description = "房源108 1室1厅 127㎡", "这套一室一厅，127平，卧室带衣帽间。"
        await self.run_publish(title=title, description=description, hashtags=[])
        self.assertEqual(len(self.posts), 1)
        self.assertEqual(self.posts[0]["title"], title)
        self.assertEqual(self.posts[0]["caption"].strip(), description)

    async def test_visible_verification_inputs(self):
        page = self.ctx.pages[0]
        await page.goto(dy.HOME)
        for inputs in ('<input placeholder="请输入验证码">', '<input autocomplete="one-time-code">',
                       '<input hidden placeholder="短信验证码"><input placeholder="短信验证码">'):
            with self.subTest(inputs=inputs):
                await page.set_content(inputs)
                self.assertEqual((await dy.account_state(page))["status"], "verification_required")
                with self.assertRaisesRegex(dy.DouyinError, "VERIFICATION_REQUIRED"):
                    await asyncio.wait_for(dy.wait_for_challenge(page), 2)
        await page.set_content('<input hidden placeholder="短信验证码">')
        self.assertEqual((await dy.account_state(page))["status"], "logged_in")

    async def test_platform_sms_after_explicit_rejection_without_second_click(self):
        self.mode = "sms_receipt"
        result = await self.run_publish()
        self.assertEqual(result["externalId"], "7987654321098765432")
        self.assertEqual(await self.ctx.pages[0].evaluate("window.clicks"), 1)
        self.assertEqual(self.events.count("beforeSubmit"), 1)
        self.assertEqual(self.events.count("verificationWait"), 1)
        self.assertEqual(len(self.posts), 2)  # First rejected, platform resumes after SMS.

    async def test_login_waits_for_sms(self):
        self.mode = "sms_login"
        result = await dy.perform(self.ctx, {"action":"login", "expectedAccountId":"test-id"}, self.commands,
                                  lambda event, **fields: self.events.append(event))
        self.assertEqual(result["status"], "logged_in")
        self.assertIn("verificationWait", self.events)
        self.assertIn("verificationCleared", self.events)

    async def test_each_challenge_pauses_inflight_action(self):
        page = self.ctx.pages[0]
        await page.set_content('<iframe hidden srcdoc="<input autocomplete=one-time-code>"></iframe>'
                               '<button disabled onclick="window.clicks=(window.clicks||0)+1">下一步</button>')
        events = []
        gate = dy.VerificationWait(page, lambda event, **fields: events.append((event, fields)), 300)
        async def work():
            for _ in range(2):
                await page.evaluate("""() => {
                    const frame=document.querySelector("iframe"), button=document.querySelector("button");
                    button.disabled=true;
                    setTimeout(()=>{frame.hidden=false},100);
                    setTimeout(()=>{frame.hidden=true; button.disabled=false},1800);
                }""")
                await dy.ui(page.get_by_role("button").click, timeout=1400)
        await gate.supervise(work)
        self.assertEqual(await page.evaluate("window.clicks"), 2)
        self.assertEqual([event for event, _ in events], ["verificationWait", "verificationCleared"] * 2)
        self.assertGreater(events[2][1]["expiresAt"], events[0][1]["expiresAt"])

    async def test_tour_above_portrait_cover(self):
        page = self.ctx.pages[0]
        cover = Path(self.temp.name) / "cover.jpg"
        cover.touch()
        form = dy.DouyinForm()
        form.thumbnail_portrait_path = str(cover)
        await page.set_content("""
        <div class="coverControl-test">竖封面3:4<div class="cover-box" style="height:40px" onclick="editor.hidden=false"></div></div>
        <div class="shepherd-element" style="position:fixed;inset:0;z-index:9"></div>
        <div id="editor" hidden class="coverSelect-test"><span>上传封面</span>
        <span onclick="file.click()">点击上传</span><input id="file" type="file" hidden>
        <button onclick="editor.hidden=true;message.hidden=false">完成</button></div>
        <span id="message" hidden>封面上传成功</span>
        """)
        await dy.set_portrait_cover(page, form)
        self.assertEqual(await page.locator("#file").evaluate("el => el.files[0].name"), cover.name)

    async def test_ack_timeout_does_not_click(self):
        self.mode = "ack_timeout"
        with patch.object(dy, "ACK_TIMEOUT_SECONDS", 0.1):
            with self.assertRaisesRegex(dy.DouyinError, "DESKTOP_ACK_TIMEOUT"):
                await self.run_publish()
        self.assertEqual(self.steps[-1], "wait_desktop_ack")
        self.assertFalse(self.posts)

    async def test_click_timeout_after_desktop_ack(self):
        page = self.ctx.pages[0]
        await page.goto(dy.HOME)
        await page.set_content(FORM)
        await page.get_by_placeholder("填写作品标题").fill("客厅")
        await page.locator("[contenteditable]").fill("描述 #房源")
        async def block_after_trial():
            await page.evaluate("document.body.insertAdjacentHTML('beforeend','<div style=\"position:fixed;inset:0;z-index:9\"></div>')")
            return {"ok": True}
        with patch.object(self.commands, "get", block_after_trial), patch.object(dy, "CLICK_TIMEOUT_MS", 300):
            job = {"expectedAccountId":"test-id", "input":{"title":"客厅","description":"描述","hashtags":["房源"]}}
            with self.assertRaisesRegex(dy.DouyinError, "PUBLISH_CLICK_TIMEOUT"):
                await dy.submit_once(page, job, self.commands, lambda event, **fields: self.steps.append(fields.get("step", event)))
        self.assertEqual(self.steps[-3:], ["wait_desktop_ack", "beforeSubmit", "click_publish_button"])
        self.assertFalse(self.posts)


async def run_fixture_worker():
    from urllib.parse import urlsplit
    launch = worker.launch_chrome
    log = Path(os.environ["DOUYIN_FIXTURE_LOG"])
    async def isolated_browser(playwright, directory, *, headless):
        action = os.environ["DOUYIN_FIXTURE_ACTION"]
        if action == "publish":
            assert not headless, "Douyin publishing requires a visible browser"
        if action == "check":
            assert headless, "Background account checks should not open a window"
        ctx = await launch(playwright, directory, headless=headless)
        async def respond(route):
            path = urlsplit(route.request.url).path
            with log.open("a", encoding="utf-8") as sink:
                sink.write(path + "\n")
            if path == "/aweme/v1/creator/user/info/":
                return await route.fulfill(json={"status_code":0, "user_profile":{"unique_id":"controlled-public-id","nick_name":"集成测试抖音账号"}})
            if path == "/web/api/media/aweme/create_v2/":
                Path(os.environ["DOUYIN_FIXTURE_PAYLOAD"]).write_text(route.request.post_data, encoding="utf-8")
                return await route.fulfill(json={"status_code":0,"item_id":7612345678901234567})
            html = Path(os.environ["DOUYIN_FIXTURE_FORM"]).read_text(encoding="utf-8") if path.endswith("/upload") else "<body>创作者中心</body>"
            return await route.fulfill(content_type="text/html; charset=utf-8",body=html)
        await ctx.route("**/*", respond)
        return ctx
    worker.launch_chrome = isolated_browser
    if os.environ.get("DOUYIN_TEST_VERIFICATION"):
        dy.READY_TIMEOUT_MS = 3000
        if not os.environ["DOUYIN_TEST_VERIFICATION"].endswith("_resolved"):
            dy.VERIFICATION_TIMEOUT_SECONDS = 3
        else:
            import douyin_verification
            from time import time

            # Capture the same real clock sample used to calculate the worker's deadline.
            def verification_time():
                now = time()
                log.with_suffix(".verification-clock").write_text(str(round(now * 1000)), encoding="ascii")
                return now

            douyin_verification.time = verification_time
    sys.argv = [sys.argv[0]]
    try:
        await worker.main()
    except Exception as error:
        import traceback
        log.with_suffix(".error.log").write_text(traceback.format_exc(), encoding="utf-8")
        worker.report_error(error)
        raise SystemExit(1)


if __name__ == "__main__":
    if sys.argv[1:] == ["--worker"]:
        asyncio.run(run_fixture_worker())
    else:
        unittest.main(verbosity=2)

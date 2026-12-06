"""Douyin publishing in the account's standalone browser."""
import asyncio
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

from playwright.async_api import Error as BrowserError, TimeoutError as BrowserTimeout, expect

from douyin_verification import (CHALLENGE, DouyinError, VerificationWait, active_time, checkpoint,
                                 current_wait, has_challenge, ui, wait_active)
from uploader.douyin_form import DouyinForm


HOME = "https://creator.douyin.com"
MANAGE = HOME + "/creator-micro/content/manage"
CREATE = HOME + "/web/api/media/aweme/create_v2/"
TITLE = 'input[placeholder*="填写作品标题"]:visible'
CAPTION = 'div.zone-container[contenteditable=true]:visible, [contenteditable=true][data-placeholder="添加作品简介"]:visible'
ACK_TIMEOUT_SECONDS = 30
CLICK_TIMEOUT_MS = 30000
READY_TIMEOUT_MS = 90000
VERIFICATION_TIMEOUT_SECONDS = 300


def identity_from_response(body):
    if not isinstance(body, dict) or str(body.get("status_code")) != "0":
        return None
    for key, field in (("douyin_user_verify_info", "douyin_unique_id"), ("user_profile", "unique_id")):
        info = body.get(key)
        if isinstance(info, dict) and info.get(field):
            return {"status": "logged_in", "id": str(info[field]), "nickname": info.get("nick_name")}
    return None


async def creator_home_identity(context):
    """Use the creator homepage's own response when the standalone identity read is inconclusive."""
    probe = await context.new_page()
    try:
        async with probe.expect_response(
            lambda response: response.ok and response.url.split("?")[0] == HOME + "/aweme/v1/creator/user/info/",
            timeout=8000,
        ) as result:
            await ui(probe.goto, HOME + "/", wait_until="domcontentloaded", timeout=10000)
        return identity_from_response(await (await result.value).json())
    except (BrowserError, ValueError):
        return None
    finally:
        await probe.close()


async def account_state(page):
    if page.is_closed():
        raise DouyinError("LOGIN_CLOSED")
    location = urlsplit(page.url)
    if location.hostname in ("sso.douyin.com", "login.douyin.com") or location.path.startswith(("/login", "/passport")):
        return {"status": "logged_out"}
    if location.scheme != "https" or location.netloc != "creator.douyin.com":
        return {"status": "unknown"}
    if await has_challenge(page):
        return {"status": "verification_required"}
    # Read only public identity fields from the creator account's own session.
    return await page.evaluate("""async () => {
      try {
        const r = await fetch('/aweme/v1/creator/user/info/', {
          cache: 'no-store', signal: AbortSignal.timeout(5000)
        });
        if (r.status === 401) return {status:'logged_out'};
        const b = await r.json();
        const info = b.douyin_user_verify_info ?? b.user_profile;
        const id = b.douyin_user_verify_info?.douyin_unique_id || b.user_profile?.unique_id;
        if (r.ok && Number(b.status_code) === 0 && id)
          return {status:'logged_in', id:String(id), nickname:info?.nick_name};
        if ([8,2190008].includes(Number(b.status_code)) || /登录/.test(b.status_msg || ''))
          return {status:'logged_out'};
      } catch {}
      if (document.body?.innerText.match(/扫码登录|手机号登录|登录抖音/)) return {status:'logged_out'};
      return {status:'unknown'};
    }""")


async def check_account(page, expected, *, interactive=False, observed=None):
    deadline = active_time() + (300 if interactive else 10)
    while True:
        await checkpoint()
        try:
            account = await account_state(page)
        except BrowserError:
            if page.is_closed():
                raise DouyinError("LOGIN_CLOSED")
            account = {"status": "unknown"}
        if account["status"] == "unknown" and observed and observed.done():
            account = observed.result()
        if account["status"] == "logged_in":
            if expected and account["id"] != expected:
                raise DouyinError("ACCOUNT_MISMATCH")
            return account
        if (not interactive and account["status"] != "unknown") or active_time() >= deadline:
            if account["status"] == "unknown":
                observed = await creator_home_identity(page.context)
                if observed:
                    if expected and observed["id"] != expected:
                        raise DouyinError("ACCOUNT_MISMATCH")
                    return observed
            return account
        await asyncio.sleep(1)


def require_login(account):
    if account["status"] == "unknown":
        raise DouyinError("ACCOUNT_IDENTITY_UNAVAILABLE")
    if account["status"] != "logged_in":
        code = "VERIFICATION_REQUIRED" if account["status"] == "verification_required" else "LOGIN_REQUIRED"
        raise DouyinError(code, "preflight")


def parse_receipt(payload):
    if not isinstance(payload, dict):
        raise DouyinError("RECEIPT_UNCONFIRMED")
    code = str(payload.get("status_code", ""))
    if re.fullmatch(r"-?\d+", code) and int(code) != 0:
        raise DouyinError("PLATFORM_REJECTED")
    identity = str(payload.get("item_id") or payload.get("aweme_id") or "")
    if code != "0" or not re.fullmatch(r"[0-9]{5,30}", identity):
        raise DouyinError("RECEIPT_UNCONFIRMED")
    return identity


async def dismiss_form_hints(page):
    await checkpoint()
    # The creator's publish-mention-wrapper contains both the title and the caption.
    # Dismiss suggestions through the focused editor, preserving its form and state.
    if (await page.locator(CAPTION).evaluate_all("(editors) => editors.some(el => el.contains(document.activeElement))")
            and not await page.locator(CHALLENGE).first.is_visible()):
        await page.keyboard.press("Escape")
    await page.locator('.shepherd-element, .shepherd-modal-overlay-container').evaluate_all(
        "(nodes) => nodes.forEach(node => node.remove())"
    )


async def choose_file(page, button, filename):
    async def select():
        async with page.expect_file_chooser(timeout=0) as chooser:
            await ui(button.click)
        await ui((await chooser.value).set_files, filename)
    await wait_active(select, 30)


async def set_portrait_cover(page, form):
    await dismiss_form_hints(page)
    card = page.locator('div[class*="coverControl-"]').filter(has_text=re.compile(r"竖封面\s*3:4")).first
    if not await card.is_visible():
        return await form.set_thumbnail(page)
    preview = card.locator('div[class^="cover-"]:not([class^="cover-tip-"])').first
    previous = await preview.locator("img").first.get_attribute("src") if await preview.locator("img").count() else None
    await ui(preview.click)
    direct = page.locator('[class*="upload-tips-"]').filter(has_text="上传封面").first
    crop = page.locator('[class*="coverSelect-"]').first
    modal = page.locator("div.dy-creator-content-modal").first
    await ui(expect(direct.or_(crop).or_(modal).filter(visible=True).first).to_be_visible)
    if await direct.is_visible():
        upload = page.locator('[class*="upload-tips-"] + [class*="upload-"] input.semi-upload-hidden-input[type=file]').first
        await ui(upload.set_input_files, form.thumbnail_portrait_path)
        await ui(expect(page.locator('[class*="bg-"][style*="background-image"]').first).to_be_visible)
        await ui(page.get_by_role("button", name="完成", exact=True).last.click)
    elif await crop.is_visible():
        await ui(crop.get_by_text("上传封面", exact=True).click)
        await choose_file(page, crop.get_by_text("点击上传", exact=False).first, form.thumbnail_portrait_path)
        await ui(crop.get_by_role("button", name="完成", exact=True).click)
    else:
        form.cover_editor_open = True
        return await form.set_thumbnail(page)

    skip = page.get_by_role("button", name="暂不设置", exact=True)
    error = page.get_by_text(re.compile("封面(上传)?失败|不支持的图片格式|分辨率过低")).first
    success = page.get_by_text("封面上传成功", exact=True)
    skipped = False
    deadline = active_time() + 30
    while active_time() < deadline:
        await checkpoint()
        if await error.is_visible():
            raise DouyinError("COVER_UPLOAD_FAILED")
        if not skipped and await skip.is_visible():
            await ui(skip.click)
            skipped = True
        cover_saved = await success.is_visible() and not await crop.is_visible()
        image = preview.locator("img").first
        if cover_saved or (await image.count() and await image.evaluate("(img, prev) => img.complete && img.naturalWidth > 0 && img.currentSrc && img.getAttribute('src') !== prev", previous)):
            # This editor can leave its closing animation mounted after applying the cover.
            closing = page.locator('[role="dialog"][class*="modal-content-animate-hide"]').filter(has=page.locator('[class*="upload-tips-"], [class*="coverSelect-"]'))
            if await closing.count():
                await closing.evaluate("""el => {
                  const layer = el.closest('[class*="modal-wrap"]');
                  const masks = [...(layer?.querySelectorAll('[class*="modal-mask-animate-hide"]') || []),
                    ...(layer?.parentElement?.querySelectorAll(':scope > [class*="modal-mask-animate-hide"]') || [])];
                  for (const node of [el, ...masks]) {
                    node.inert = true;
                    for (const animation of node.getAnimations())
                      if (animation.playbackRate && Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
                  }
                  if (layer && [...layer.querySelectorAll('[role="dialog"]')].every(d => d === el)) layer.inert = true;
                }""")
                return
            if not await direct.is_visible() and not await crop.is_visible():
                return
        await asyncio.sleep(0.15)
    raise DouyinError("COVER_UPLOAD_FAILED")


async def fill_form(page, job, emit, step_state=None):
    def mark(step):
        if step_state is not None:
            step_state["step"] = step
        emit("step", step=step)

    data = job["input"]
    form = DouyinForm()
    form.thumbnail_portrait_path = job["coverPath"]
    form.thumbnail_landscape_path = None
    if not all(Path(job[key]).is_file() for key in ("videoPath", "coverPath")):
        raise DouyinError("MEDIA_UNAVAILABLE")
    mark("upload_video")
    await ui(page.goto, HOME + "/creator-micro/content/upload", wait_until="domcontentloaded")
    video_input = page.locator('input[type=file][accept*="video"],input.upload-btn-input').first
    upload_button = page.get_by_role("button", name="上传视频", exact=True)
    await ui(video_input.or_(upload_button).first.wait_for, state="attached")
    if await video_input.count():
        await ui(video_input.set_input_files, job["videoPath"])
    else:
        await choose_file(page, upload_button, job["videoPath"])
    uploaded = page.get_by_text("重新上传", exact=True).first
    failed = page.get_by_text("上传失败", exact=False).first
    await ui(expect(uploaded.or_(failed).filter(visible=True).first).to_be_visible, timeout=180000)
    if await failed.is_visible():
        raise DouyinError("VIDEO_UPLOAD_FAILED")
    emit("progress", value=45)
    mark("fill_publish_form")
    tags = [tag.lstrip("#") for tag in data["hashtags"]]
    title = page.locator('input[placeholder*="填写作品标题"]').first
    await ui(title.wait_for, state="visible")
    if await page.locator('div.zone-container[contenteditable=true]').count():
        await form.fill_title_and_description(page, data["title"], data["description"], tags)
    else:
        await ui(title.fill, data["title"])
        caption = page.locator('[contenteditable=true][data-placeholder="添加作品简介"]')
        await ui(caption.click)
        await ui(caption.press, "ControlOrMeta+a")
        await checkpoint()
        await caption.focus()
        await page.keyboard.insert_text(" ".join(filter(None, [data["description"], *("#" + tag for tag in tags)])))
    await ui(expect(title).to_have_value, data["title"])
    emit("progress", value=55)
    mark("upload_cover")
    try:
        await set_portrait_cover(page, form)
    except (RuntimeError, BrowserError) as error:
        if page.is_closed():
            raise DouyinError("LOGIN_CLOSED") from error
        if isinstance(error, BrowserTimeout):
            raise DouyinError("PAGE_TIMEOUT") from error
        raise DouyinError("COVER_UPLOAD_FAILED") from error
    scheduled = data.get("scheduledAt")
    if scheduled is None:
        schedule_option = page.get_by_role("radio", name="定时发布", exact=True)
        if await schedule_option.count() and await schedule_option.is_checked():
            immediate = page.get_by_role("radio", name="立即发布", exact=True)
            if not await immediate.count():
                raise DouyinError("SCHEDULE_TIME_MISMATCH")
            await ui(immediate.check)
    else:
        mark("set_scheduled_time")
        when = datetime.fromtimestamp(scheduled, timezone(timedelta(hours=8)))
        if await page.locator('[class^="radio"]').filter(has_text="定时发布").count():
            await form.set_schedule_time_douyin(page, when)
        else:
            await ui(page.get_by_label("定时发布", exact=True).check)
            date_input = page.get_by_placeholder("日期和时间")
            await ui(date_input.fill, when.strftime("%Y-%m-%d %H:%M"))
            await ui(date_input.press, "Enter")
        try:
            await ui(expect(page.get_by_placeholder("日期和时间")).to_have_value, when.strftime("%Y-%m-%d %H:%M"))
        except AssertionError as error:
            raise DouyinError("SCHEDULE_TIME_MISMATCH") from error
    emit("progress", value=80)
    mark("wait_publish_ready")
    try:
        await ui(expect(page.get_by_role("button", name="发布", exact=True)).to_be_enabled, timeout=READY_TIMEOUT_MS)
    except AssertionError as error:
        if await has_challenge(page):
            raise DouyinError("VERIFICATION_REQUIRED", "preflight") from error
        raise


async def wait_for_challenge(page, stage="preflight"):
    await page.locator(CHALLENGE).first.wait_for(state="visible", timeout=0)
    raise DouyinError("VERIFICATION_REQUIRED", stage)


async def prepare(page, job, emit, visible):
    step_state = {"step": "upload_video"}
    timeout_code = lambda: "VIDEO_UPLOAD_TIMEOUT" if step_state["step"] == "upload_video" else "FORM_FILL_TIMEOUT"
    if visible:
        try:
            return await wait_active(lambda: fill_form(page, job, emit, step_state), 360)
        except asyncio.TimeoutError as error:
            raise DouyinError(timeout_code()) from error
    tasks = {asyncio.create_task(fill_form(page, job, emit, step_state)), asyncio.create_task(wait_for_challenge(page))}
    try:
        done, _ = await asyncio.wait(tasks, timeout=360, return_when=asyncio.FIRST_COMPLETED)
        if not done:
            raise DouyinError(timeout_code())
        for task in done:
            task.result()
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def verify_form(page, data):
    await checkpoint()
    title = page.locator(TITLE).first
    caption = page.locator(CAPTION).first
    if not await title.count() or not await caption.count() or await title.input_value() != data["title"]:
        raise DouyinError("PUBLISH_TEXT_MISMATCH")
    tags = ["#" + tag.lstrip("#") for tag in data["hashtags"]]
    expected = " ".join(filter(None, [data["description"].strip(), *tags]))
    # Some editor layouts omit visual line breaks when rendering the submitted text.
    def words(value):
        return value.replace("\u200b", "").split()

    actual = words(await caption.inner_text())
    if actual not in (words(expected), words(expected.replace("\r", "").replace("\n", ""))):
        raise DouyinError("PUBLISH_TEXT_MISMATCH")

    scheduled = data.get("scheduledAt")
    schedule_option = page.get_by_role("radio", name="定时发布", exact=True)
    if scheduled is None:
        if await schedule_option.count() and await schedule_option.is_checked():
            raise DouyinError("SCHEDULE_TIME_MISMATCH")
    else:
        expected_date = datetime.fromtimestamp(scheduled, timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M")
        field = page.get_by_placeholder("日期和时间")
        if (not await field.is_visible() or await field.input_value() != expected_date
                or (await schedule_option.count() and not await schedule_option.is_checked())):
            raise DouyinError("SCHEDULE_TIME_MISMATCH")


async def submit_once(page, job, commands, emit):
    require_login(await check_account(page, job["expectedAccountId"], interactive=job.get("interactive", False)))
    publish = page.get_by_role("button", name="发布", exact=True)
    await ui(expect(publish).to_be_enabled, timeout=90000)
    await dismiss_form_hints(page)
    try:
        await ui(publish.click, trial=True, timeout=10000)
    except BrowserTimeout as error:
        if await has_challenge(page):
            raise DouyinError("VERIFICATION_REQUIRED", "preflight") from error
        raise DouyinError("PUBLISH_BUTTON_BLOCKED", "preflight") from error
    emit("step", step="verify_publish_form")
    await verify_form(page, job["input"])
    loop = asyncio.get_running_loop()
    receipt = loop.create_future()
    submitted = False
    click_authorized = False
    gate = current_wait.get()
    challenge_at_request = None

    async def guard(route):
        nonlocal submitted, challenge_at_request
        if route.request.method != "POST":
            return await route.fallback()
        if not click_authorized or submitted or receipt.done():
            return await route.abort()
        if gate and challenge_at_request is not None and gate.challenge_count <= challenge_at_request:
            return await route.abort()
        if gate:
            challenge_at_request = gate.challenge_count
        submitted = True
        try:
            scheduled = job["input"].get("scheduledAt")
            common = (route.request.post_data_json or {}).get("item", {}).get("common", {})
            timing = common.get("timing")
            if scheduled is None:
                if timing is not None and str(timing) not in ("", "0"):
                    raise DouyinError("SCHEDULE_TIME_MISMATCH")
            elif str(timing) != str(scheduled):
                raise DouyinError("SCHEDULE_TIME_MISMATCH")
            await route.fallback()
        except Exception as error:
            if not receipt.done():
                receipt.set_exception(error)
            try:
                await route.abort()
            except BrowserError:
                pass

    async def received(response):
        nonlocal submitted
        if (not submitted or response.url.split("?")[0] != CREATE
                or response.request.method != "POST" or receipt.done()):
            return
        try:
            payload = await response.json()
            if (gate and isinstance(payload, dict)
                    and re.fullmatch(r"-?[1-9]\d*", str(payload.get("status_code", "")))
                    and not (payload.get("item_id") or payload.get("aweme_id"))
                    and re.search(r"请.{0,12}(?:完成|进行|输入).{0,12}(?:短信验证|手机验证|验证码)|需要.{0,8}(?:短信验证|手机验证)",
                                  str(payload.get("status_msg") or ""))):
                # The platform explicitly declined this request. Its own SMS
                # dialog may submit again after confirmation, without a second click.
                submitted = False
                return
            identity = parse_receipt(payload)
            if not receipt.done():
                receipt.set_result(identity)
        except Exception as error:
            if not receipt.done():
                receipt.set_exception(error)

    pattern = re.compile("^" + re.escape(CREATE) + r"(?:\?.*)?$")
    await page.route(pattern, guard)
    page.on("response", received)
    challenge = None
    try:
        emit("step", step="wait_desktop_ack")
        emit("beforeSubmit")
        try:
            command = await wait_active(commands.get, ACK_TIMEOUT_SECONDS)
        except asyncio.TimeoutError as error:
            raise DouyinError("DESKTOP_ACK_TIMEOUT") from error
        if command.get("ok") is not True:
            raise DouyinError("SUBMISSION_CANCELLED")
        emit("step", step="click_publish_button")
        # Account for edits or a page re-render during the desktop acknowledgement.
        await verify_form(page, job["input"])
        await checkpoint()
        if current_wait.get():
            current_wait.get().stage = "submitted"
        click_authorized = True
        try:
            await ui(publish.click, timeout=CLICK_TIMEOUT_MS, no_wait_after=True, wait_after=False)
        except BrowserTimeout as error:
            raise DouyinError("PUBLISH_CLICK_TIMEOUT") from error
        emit("step", step="verify_publish_receipt")
        if current_wait.get():
            try:
                return await wait_active(lambda: receipt, 60, wait_before=False, wait_after=False)
            except asyncio.TimeoutError as error:
                raise DouyinError("RECEIPT_UNCONFIRMED") from error
        challenge = asyncio.create_task(wait_for_challenge(page, "submitted"))
        done, _ = await asyncio.wait({receipt, challenge}, timeout=60, return_when=asyncio.FIRST_COMPLETED)
        if receipt in done:
            return receipt.result()
        if challenge in done:
            challenge.result()
        raise DouyinError("RECEIPT_UNCONFIRMED")
    finally:
        if challenge:
            challenge.cancel()
            await asyncio.gather(challenge, return_exceptions=True)
        if not receipt.done():
            receipt.cancel()
        page.remove_listener("response", received)
        await page.unroute(pattern, guard)
        if receipt.done() and not receipt.cancelled():
            receipt.exception()


async def perform(context, job, commands, emit):
    action = job["action"]
    visible = job.get("interactive", False) or action in ("login", "manage")
    page = context.pages[0] if context.pages else await context.new_page()
    async def work():
        return await perform_on_page(context, page, job, commands, emit, visible)
    if visible and action in ("publish", "login"):
        return await VerificationWait(page, emit, VERIFICATION_TIMEOUT_SECONDS).supervise(work)
    return await work()


async def perform_on_page(context, page, job, commands, emit, visible):
    action = job["action"]
    observed = asyncio.get_running_loop().create_future()

    async def on_identity(response):
        if observed.done() or not response.ok or response.url.split("?")[0] != HOME + "/aweme/v1/creator/user/info/":
            return
        try:
            account = identity_from_response(await response.json())
            if account and not observed.done():
                observed.set_result(account)
        except (ValueError, BrowserError):
            pass

    page.on("response", on_identity)
    if action in ("login", "manage"):
        emit("opened")
    try:
        await ui(page.goto, HOME + "/", wait_until="domcontentloaded", wait_after=False)
    except BrowserError as error:
        if page.is_closed():
            raise DouyinError("LOGIN_CLOSED") from error
        raise DouyinError("PAGE_TIMEOUT" if isinstance(error, BrowserTimeout) else "LOGIN_PAGE_UNAVAILABLE") from error
    if visible and action == "publish":
        emit("opened")
    if action == "publish" and job["input"].get("scheduledAt"):
        session = await context.new_cdp_session(page)
        await session.send("Emulation.setTimezoneOverride", {"timezoneId": "Asia/Shanghai"})
    if action == "publish":
        emit("step", step="check_login")
    try:
        account = await check_account(page, job.get("expectedAccountId"), interactive=visible, observed=observed)
    finally:
        page.remove_listener("response", on_identity)
        if not observed.done():
            observed.cancel()
    if action == "check":
        return {"event": "account", **account}
    require_login(account)
    if action == "login":
        return {"event": "account", **account}
    if action == "manage":
        target = job.get("workUrl") or MANAGE
        if target != MANAGE and not re.fullmatch(r"https://www\.douyin\.com/video/[0-9]{5,30}", target):
            raise DouyinError("INVALID_INPUT")
        await ui(page.goto, target, wait_until="domcontentloaded")
        await page.wait_for_event("close", timeout=0)
        return {"event": "closed"}
    if not job.get("expectedAccountId"):
        raise DouyinError("ACCOUNT_NOT_SAVED")
    await prepare(page, job, emit, visible)
    identity = await submit_once(page, job, commands, emit)
    return {"event": "accepted", "externalId": identity}


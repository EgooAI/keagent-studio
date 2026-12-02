"""Pause the publisher's action budgets while a person completes verification."""
import asyncio
from contextvars import ContextVar
from time import monotonic, time

from playwright.async_api import Error as BrowserError, TimeoutError as BrowserTimeout

CHALLENGE = ('input[placeholder*="验证码"]:visible, input[autocomplete="one-time-code"]:visible, '
             '[role="dialog"]:visible:has(button:visible:has-text("获取验证码")), '
             ':is(dialog, [role="dialog"], [aria-modal="true"]):visible:text-matches("短信验证|发送验证码|接收验证码"), '
             '[class*="captcha"]:visible, [class*="verify"] iframe:visible')
current_wait = ContextVar("douyin_verification_wait", default=None)


class DouyinError(Exception):
    def __init__(self, code, stage=None):
        super().__init__(code)
        self.code = code
        self.stage = stage


async def has_challenge(page):
    for frame in page.frames:
        if not await frame.locator(CHALLENGE).first.is_visible():
            continue
        if frame == page.main_frame:
            return True
        element = await frame.frame_element()
        try:
            if await element.is_visible():
                return True
        finally:
            await element.dispose()
    return False


class VerificationWait:
    def __init__(self, page, emit, seconds):
        self.page = page
        self.emit = emit
        self.seconds = seconds
        self.started = None
        self.paused_seconds = 0
        self.lock = asyncio.Lock()
        self.stage = "preflight"
        self.finished = asyncio.Event()
        self.challenge_count = 0

    def active_time(self):
        return (self.started if self.started is not None else monotonic()) - self.paused_seconds

    async def sample(self):
        async with self.lock:
            if self.page.is_closed():
                raise DouyinError("LOGIN_CLOSED", self.stage)
            now = monotonic()
            if self.started is not None and now - self.started >= self.seconds:
                raise DouyinError("VERIFICATION_REQUIRED", self.stage)
            try:
                # A verification page can also open in a popup in this dedicated context.
                visible = False
                for page in self.page.context.pages:
                    if await has_challenge(page):
                        visible = True
                        break
            except BrowserError:
                # A navigating frame isn't evidence that a visible challenge was resolved.
                return
            now = monotonic()
            if visible and self.started is None:
                self.started = now
                self.challenge_count += 1
                self.emit("verificationWait", expiresAt=round((time() + self.seconds) * 1000))
            elif not visible and self.started is not None:
                self.clear()

    def clear(self):
        if self.started is not None:
            self.paused_seconds += monotonic() - self.started
            self.started = None
            self.emit("verificationCleared")

    async def watch(self):
        while True:
            await self.sample()
            await asyncio.sleep(0.2)

    async def until_clear(self):
        await self.sample()
        while self.started is not None:
            await asyncio.sleep(0.2)
            await self.sample()

    async def supervise(self, work):
        challenge = self.page.locator(CHALLENGE).first
        async def hold_action():
            # The supervisor owns the terminal error. Keep an in-flight browser
            # action blocked until it has been cancelled on timeout.
            try:
                await self.until_clear()
            except DouyinError:
                await self.finished.wait()
        await self.page.add_locator_handler(challenge, hold_action, no_wait_after=True)
        token = current_wait.set(self)
        monitor = asyncio.create_task(self.watch())
        task = asyncio.create_task(work())
        try:
            done, _ = await asyncio.wait({monitor, task}, return_when=asyncio.FIRST_COMPLETED)
            if monitor in done:
                monitor.result()
            return task.result()
        finally:
            monitor.cancel()
            task.cancel()
            await asyncio.gather(monitor, task, return_exceptions=True)
            self.finished.set()
            self.clear()
            current_wait.reset(token)
            if not self.page.is_closed():
                await self.page.remove_locator_handler(challenge)


async def checkpoint():
    gate = current_wait.get()
    if gate:
        await gate.until_clear()


def active_time():
    gate = current_wait.get()
    return gate.active_time() if gate else monotonic()


async def wait_active(operation, seconds, *, wait_before=True, wait_after=True):
    """Start the operation once. Never replay a click or upload after verification."""
    gate = current_wait.get()
    if not gate:
        return await asyncio.wait_for(operation(), seconds)
    if wait_before:
        await gate.until_clear()
    deadline = gate.active_time() + seconds
    task = asyncio.ensure_future(operation())
    try:
        while not task.done():
            remaining = deadline - gate.active_time()
            if remaining <= 0:
                await gate.until_clear()
                if not task.done() and gate.active_time() >= deadline:
                    raise asyncio.TimeoutError()
            await asyncio.wait({task}, timeout=max(0.01, min(remaining, 0.25)))
        if wait_after:
            await gate.until_clear()
        return task.result()
    finally:
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def ui(method, *args, timeout=30000, wait_after=True, **kwargs):
    if not current_wait.get():
        return await method(*args, timeout=timeout, **kwargs)
    try:
        return await wait_active(lambda: method(*args, timeout=0, **kwargs), timeout / 1000,
                                 wait_after=wait_after)
    except asyncio.TimeoutError as error:
        raise BrowserTimeout("Timed out waiting for the publishing page") from error

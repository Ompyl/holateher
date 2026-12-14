"""One background poller per app.

- Random intervals (never a fixed rhythm): IDLE while nobody watches, LIVE while a live viewer sends heartbeats.
- When the first viewer arrives and the data is older than LIVE[0], the next poll comes within FIRST seconds.
- Errors back off exponentially (BACKOFF[0] .. BACKOFF[1]).
- Never run a second poller against the same upstream (e.g. a local test server while the Pi service runs):
  test with a replay / demo source instead.
"""
import random
import threading
import time
import traceback

from . import log


class Poller:
    def __init__(self, fetch, idle=(300, 720), live=(60, 120), first=(3, 12), viewer_timeout=150,
                 backoff=(180, 1800), last_poll=0, name="upstream"):
        """fetch() does one poll (download + store) and returns a short text for the log."""
        self.fetch = fetch
        self.idle, self.live_rng, self.first = idle, live, first
        self.viewer_timeout, self.backoff, self.name = viewer_timeout, backoff, name
        self.wake = threading.Event()
        self.lock = threading.Lock()
        self.viewers = {}
        self.last_poll = last_poll or 0
        self.next_poll = time.time() + random.uniform(*first)  # after a restart: one poll soon
        self.last_error = None
        self.errors = 0
        self.polls = 0
        self.last_info = None

    def live(self, now=None):
        now = now or time.time()
        with self.lock:
            for c in [c for c, t in self.viewers.items() if now - t > self.viewer_timeout]:
                del self.viewers[c]
            return len(self.viewers)

    def heartbeat(self, client):
        now = time.time()
        was_live = self.live(now)
        with self.lock:
            self.viewers[client[:40]] = now
            if not was_live:
                soon = max(now + random.uniform(*self.first), self.last_poll + self.live_rng[0])
                if soon < self.next_poll:
                    self.next_poll = soon
                    self.wake.set()

    def run(self):
        while True:
            wait = self.next_poll - time.time()
            if wait > 0:
                self.wake.wait(min(wait, 30))
                self.wake.clear()
                continue
            try:
                info = self.fetch()
                self.last_poll = int(time.time())
                self.polls += 1
                self.last_info = info
                self.errors, self.last_error = 0, None
                self.next_poll = time.time() + random.uniform(*(self.live_rng if self.live() else self.idle))
                log(f"poll ok: {info}, {self.live()} live viewer(s), next in {self.next_poll - time.time():.0f} s")
            except Exception as e:
                self.errors += 1
                self.last_error = f"{time.strftime('%H:%M')} {e}"
                delay = min(self.backoff[0] * 2 ** (self.errors - 1), self.backoff[1])
                self.next_poll = time.time() + delay * random.uniform(0.8, 1.2)
                log(f"poll failed ({self.errors}x): {e}; retry in {self.next_poll - time.time():.0f} s")
                if not isinstance(e, (OSError, ValueError)):
                    traceback.print_exc()

    def start(self):
        threading.Thread(target=self.run, daemon=True, name="poller").start()
        return self

    def status(self):
        return {"lastPoll": self.last_poll, "nextPoll": int(self.next_poll), "liveViewers": self.live(),
                "lastError": self.last_error, "errors": self.errors, "polls": self.polls, "lastInfo": self.last_info}

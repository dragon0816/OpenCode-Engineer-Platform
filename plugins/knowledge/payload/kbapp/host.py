"""Calls to core, counted against the job's bounds (design §6.3).

A worker job may run at most 600 s and make at most 512 calls to core (``progress.emit`` counts). The app counts its
own calls and time and ends a job at a file boundary (or an OCR page boundary) when it nears either bound, writing
what it has to out/files/ for the next job. No new limit is added: these are the existing bounds.
"""

import time

MAX_CALLS = 512
MAX_SECONDS = 600


class HostError(Exception):
    """A core call failed with a safe error code (``repo-changed``, ``context-too-long``, …)."""

    def __init__(self, code):
        self.code = str(code)
        super().__init__(self.code)


class Budget:
    """Counts calls and time. ``near`` is true when one more unit of work might cross a bound.

    ``reserve_calls`` and ``reserve_seconds`` keep room for the job's closing calls (writing its output, applying a
    commit) after the last unit of work.
    """

    def __init__(self, max_calls=MAX_CALLS, max_seconds=MAX_SECONDS, reserve_calls=8, reserve_seconds=90,
                 clock=time.monotonic):
        self.max_calls = max_calls
        self.max_seconds = max_seconds
        self.reserve_calls = reserve_calls
        self.reserve_seconds = reserve_seconds
        self.clock = clock
        self.started = clock()
        self.calls = 0

    def elapsed(self):
        return self.clock() - self.started

    def near(self, calls=1, seconds=0):
        return (self.calls + calls + self.reserve_calls > self.max_calls or
                self.elapsed() + seconds + self.reserve_seconds > self.max_seconds)


class Host:
    """Wraps ``oep_app.call``; every call is counted. Tests pass a fake ``call``."""

    def __init__(self, call=None, budget=None):
        if call is None:
            call = _broker_call()
        self._call = call
        self.budget = budget or Budget()
        self.percent = 0

    def call(self, method, **params):
        if self.budget.calls + 1 > self.budget.max_calls:
            raise HostError("call-budget")
        self.budget.calls += 1
        return self._call(method, **params)

    def progress(self, percent):
        """Report progress; skipped when it would eat into the reserved calls.

        Core takes a whole percent from 0 to 99 that never goes down within a job (``runtime-input`` otherwise; 100
        is the job's end, which core reports itself). Phases of one job each count from 0, so only a higher value is
        sent; progress never fails a run.
        """
        value = max(0, min(99, int(percent)))
        if value <= self.percent or self.budget.near():
            return
        self.percent = value
        try:
            self.call("progress.emit", percent=value)
        except HostError:
            pass


def _broker_call():
    import oep_app  # provided by the worker bootstrap

    def call(method, **params):
        try:
            return oep_app.call(method, **params)
        except oep_app.BrokerError as error:
            raise HostError(str(error)) from None

    return call

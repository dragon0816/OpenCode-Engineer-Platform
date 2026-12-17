"""Host.progress follows core's progress.emit rule: a whole percent, 0..99, never lower within a job."""

import unittest

import support  # noqa: F401
from kbapp.host import Host, HostError


class ProgressTests(unittest.TestCase):
    def test_progress_is_clamped_and_never_goes_down(self):
        sent = []

        def call(method, **params):
            percent = params["percent"]
            if percent > 99 or (sent and percent < sent[-1]):
                raise HostError("runtime-input")
            sent.append(percent)
            return None

        host = Host(call)
        for percent in (10, 50, 100, 20, 60, 99.7, 120):
            host.progress(percent)
        self.assertEqual(sent, [10, 50, 99])

    def test_a_refused_progress_never_fails_the_job(self):
        def call(method, **params):
            raise HostError("runtime-input")

        Host(call).progress(40)


if __name__ == "__main__":
    unittest.main()

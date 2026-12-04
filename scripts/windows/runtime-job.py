"""Supervises OpenCode, or one MCP connection test, in a Windows Job.

Started by the launcher (apps/launcher/src/job-object.ts) for every start of the runtime. It starts the Node worker
next to this file inside a Job, checks that the worker and the program the worker started are both members, publishes
the milestones the launcher waits for as files in the control folder, and ends the whole Job when the worker ends, the
launcher ends or a connection test is stopped.

This replaces runtime-job.ps1, which loaded OEP's own compiled Job code or compiled it with Add-Type. Company antivirus
quarantines the first and flags the second, so the same steps now run on the Python OEP carries (see oep_job.py).
Exit codes: 0, 1 for a failure, 23 when another OEP runtime of this account holds the runtime lock.
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oep_job as native  # noqa: E402


def write_record(control, name, values):
    """Publishes a milestone as a whole: written beside its place and then renamed, so a reader never sees half of it."""
    temporary = os.path.join(control, name + '.tmp')
    with open(temporary, 'w', encoding='utf-8', newline='') as file:
        file.write(json.dumps(values, separators=(',', ':')))
    os.rename(temporary, os.path.join(control, name + '.json'))


def supervise():
    environment = os.environ
    environment.pop('__PYVENV_LAUNCHER__', None)
    control = environment['OEP_JOB_CONTROL']
    node = environment['OEP_JOB_NODE']
    owner = native.open_owner(int(environment['OEP_JOB_OWNER']))
    scope = environment.get('OEP_JOB_TEST_SCOPE')
    if scope and not (len(scope) == 32 and all(c in '0123456789abcdef' for c in scope)):
        raise ValueError('Invalid test job scope')
    sid = native.current_user_sid()
    mutex = native.take_mutex('Global\\OEP.Runtime.Test.%s.%s' % (sid, scope) if scope else 'Global\\OEP.Runtime.' + sid)
    if not mutex:
        return 23
    job = None
    try:
        probe = environment.get('OEP_JOB_MCP_PROBE')
        connection_test = probe == '1'
        if not probe:
            write_record(control, 'supervisor', {'pid': os.getpid()})
        job = native.Job()
        worker, worker_id = job.start(node, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'runtime-worker.mjs'),
                                      os.getcwd())
        if not probe:
            write_record(control, 'worker', {'pid': worker_id})
        child_record = os.path.join(control, 'child.json')
        stop_file = os.path.join(control, 'stop')
        started = time.monotonic()
        startup_limit = 30 if connection_test else 12
        while not os.path.exists(child_record):
            if (native.has_exited(owner) or native.WaitForSingleObject(worker, 50) == native.WAIT_OBJECT_0 or
                    (probe and time.monotonic() - started >= startup_limit)):
                raise RuntimeError('OpenCode process did not start.')
        with open(child_record, 'r', encoding='utf-8-sig') as file:
            child_id = json.load(file)['pid']
        members = job.members()
        if child_id not in members or worker_id not in members:
            raise RuntimeError('OpenCode Job membership failed.')
        write_record(control, 'job', {'pid': child_id, 'members': len(members), 'memberPIDs': members,
                                      'supervisorPID': os.getpid()})
        # The connection test only needs its published result. End its dedicated job even if a server holds pipes open.
        while (native.WaitForSingleObject(worker, 100) != native.WAIT_OBJECT_0 and
               not (connection_test and os.path.exists(stop_file))):
            if native.has_exited(owner):
                raise RuntimeError('OEP launcher exited.')
        clean_test = connection_test and os.path.exists(stop_file)
        code = None
        if native.has_exited(worker):
            value = native.DWORD(0)
            if native.GetExitCodeProcess(worker, native.ctypes.byref(value)):
                code = value.value
        total, orphans = job.terminate_and_wait(20000 if connection_test else 3000)
        job.close()
        job = None
        write_record(control, 'stopped', {'members': total, 'orphans': orphans})
        return 1 if (not clean_test and code != 0) or orphans else 0
    finally:
        # Closing the Job ends whatever is still in it.
        if job:
            job.close()
        native.release_mutex(mutex)


def main():
    try:
        return supervise()
    except BaseException as error:
        # One line for the launcher's startup report. It names the step, never a path or a value from the environment.
        message = str(error) if isinstance(error, RuntimeError) else type(error).__name__
        try:
            sys.stderr.write('OEP runtime job failed: ' + message + '\n')
        except Exception:
            pass
        return 1


if __name__ == '__main__':
    native.leave(main())

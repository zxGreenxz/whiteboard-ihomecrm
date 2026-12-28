"""Run the isolated health suite. Never contact a live account."""
from pathlib import Path
import sys
import unittest

BASE=Path(__file__).resolve().parent
sys.path.insert(0,str(BASE))
sys.path.insert(1,str(BASE/"tests"))


def offline(event,args):
    if event in ("socket.bind","socket.connect") and args[1][0]=="127.0.0.1" and sys._getframe(1).f_code.co_name in ("socketpair","_fallback_socketpair"):
        return
    if event in ("socket.connect","socket.getaddrinfo","socket.gethostbyname","socket.bind",
                 "subprocess.Popen","os.system","os.startfile"):
        raise RuntimeError("offline_only")


if __name__=="__main__":
    sys.addaudithook(offline)
    suite=unittest.TestSuite()
    if len(sys.argv)>1:
        suite.addTests(unittest.defaultTestLoader.loadTestsFromNames(sys.argv[1:]))
    else:
        suite.addTests(unittest.defaultTestLoader.discover(str(BASE/"tests")))
    if not suite.countTestCases():
        raise SystemExit("empty_suite")
    result=unittest.TextTestRunner().run(suite)
    raise SystemExit(int(not result.wasSuccessful() or bool(result.skipped)))

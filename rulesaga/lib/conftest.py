import os

# test workers run unversioned, which only the stages sbx, dev and tst allow
os.environ["STAGE"] = "tst"

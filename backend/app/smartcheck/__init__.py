"""Smart Check: one-click checks of the common flows every app has.

Pipeline: scan the codebase -> prepare an isolated test toolchain -> have the
LLM write tests per area -> run them -> let the LLM separate broken tests from
real app problems -> report.  Everything lives in this package so it can be
read, tested and changed without touching the legacy ``main.py``.
"""

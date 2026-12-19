# Testing

The engine is tested through the workspace's checks, which render pages with scripts and compare them. From the
`YurbaBrowser` folder next to this one:

```bash
tools/scripts/check.sh --build    # build the test programs, then run every automatic check
tools/scripts/check.sh --full     # add the web-platform-tests subset and the render regression
```

Run the full check after changing V8 or the DOM files. The compatibility tools in `YurbaBrowser/tools/compat` diff the
API surface and evaluation results against headless Chrome.

The engine has helpers for tests:

- `expose_test_hooks()` adds a global `__yhTest` with trusted event dispatch (for WPT's testdriver);
- `freeze_time()`, `advance_time(ms)` and `run_until_idle(max_ms, ...)` run a page in virtual time while the network
  runs in real time, so render tests are deterministic;
- `eval(code)` and `devtools_call(method, params)` run code and DevTools protocol calls from the host;
- `memory_used()`, `memory_committed()`, `memory_report()` and `stats()` report memory and counters.
  `collect_garbage()` collects all the garbage at once, for a steady reading.

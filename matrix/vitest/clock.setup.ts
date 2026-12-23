// The cell clock of a matrix run for Vitest: `Date` only, and it ticks.
//
// matrix/run.sh sets P01_CLOCK_OFFSET_MS, the difference between the cell clock and the real
// clock. This setup file runs before every test file and replaces `globalThis.Date` with a
// proxy: `Date.now()`, `new Date()` and `Date()` read real time + offset; every other use
// (`new Date(2026, 0, 1)`, `Date.parse`, `Date.UTC`) reaches the real `Date`. Timers are not
// touched, so `setTimeout` and friends keep running.
//
// Why not `vi.useFakeTimers({ toFake: ['Date'] })`: Vitest's fake clock is one slot per file.
// A test that calls `vi.useFakeTimers()` itself replaces it with a clock that starts at the
// REAL time, and `vi.useRealTimers()` in its `afterEach` removes the cell clock for the rest
// of the file (FakeTimers.useFakeTimers / useRealTimers in vitest's dist). The date-only mock
// (`vi.setSystemTime`) also does not tick. Under this proxy a test's own fake timers start at
// the cell time and give the cell clock back when they are uninstalled.
//
// Not controlled: `performance.now()`, and `Intl.DateTimeFormat().format()` without an
// argument (it reads the engine's clock, not `Date`).
const offsetMs = Number(process.env.P01_CLOCK_OFFSET_MS ?? "0");
const marker = Symbol.for("p01.cell-clock");

if (offsetMs !== 0 && !Reflect.has(globalThis.Date, marker)) {
  const RealDate = globalThis.Date;
  const cellNow = (): number => RealDate.now() + offsetMs;

  const cellDate: DateConstructor = new Proxy(RealDate, {
    // `new Date()` with no argument is «now»; a subclass (`class X extends Date`) keeps its prototype.
    construct(target, args: unknown[], newTarget) {
      const realArgs = args.length === 0 ? [cellNow()] : args;
      return Reflect.construct(target, realArgs, newTarget === cellDate ? target : newTarget);
    },
    // `Date()` without `new` returns the current time as a string.
    apply() {
      return new RealDate(cellNow()).toString();
    },
    get(target, key, receiver) {
      if (key === "now") return cellNow;
      return Reflect.get(target, key, receiver);
    },
    has(target, key) {
      return key === marker || Reflect.has(target, key);
    },
  });
  globalThis.Date = cellDate;
}

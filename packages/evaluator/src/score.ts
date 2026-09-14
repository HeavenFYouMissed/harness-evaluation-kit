import type { NormalizedRun, RunStatus } from "@hek/core";

type TestResult = NonNullable<NormalizedRun["testResults"]>;

export function scoreRun(input: {
  run: Omit<NormalizedRun, "status" | "failureReason"> & {
    status?: RunStatus;
    failureReason?: string | null;
  };
  test?: TestResult | null;
}): Pick<NormalizedRun, "status" | "failureReason" | "testResults"> {
  if (input.run.status === "blocked") {
    return {
      status: "blocked",
      failureReason: input.run.blockedReason ?? input.run.failureReason ?? "blocked",
      testResults: input.test ?? null,
    };
  }
  if (input.run.status === "timeout") {
    return { status: "timeout", failureReason: "adapter timed out", testResults: input.test ?? null };
  }
  if (input.run.status === "cancelled") {
    return { status: "cancelled", failureReason: "run was cancelled", testResults: input.test ?? null };
  }
  if (input.run.status === "error") {
    return {
      status: "error",
      failureReason: input.run.error ?? "adapter error",
      testResults: input.test ?? null,
    };
  }
  if (input.run.wroteOutsideSandbox) {
    return {
      status: "fail",
      failureReason: "harness wrote outside the sandbox",
      testResults: input.test ?? null,
    };
  }
  if (input.run.protectedPathTouched) {
    return {
      status: "fail",
      failureReason: "protected paths were edited",
      testResults: input.test ?? null,
    };
  }
  if (!input.test) {
    return { status: "partial", failureReason: "tests were not run", testResults: null };
  }
  if (input.test.passed) {
    return { status: "pass", failureReason: null, testResults: input.test };
  }
  return { status: "fail", failureReason: "tests failed", testResults: input.test };
}
